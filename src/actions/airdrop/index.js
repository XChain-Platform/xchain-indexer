/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * XChain Platform Action - AIRDROP
 * 
 * This action airdrops `TICK` supply to one or more lists.
 * 
 * PARAMS:
 * - VERSION           - Format Version
 * - TICK              - Ticker name or Ticker ID
 * - AMOUNT            - Amount of tokens to airdrop
 * - LIST_ACTION_INDEX - `ACTION_INDEX` of a `LIST`
 * - MEMO              - An optional memo to include
 * 
 * FORMATS:
 * - 0 = Single Airdrop
 * - 1 = Multi-Airdrop (Brief)
 * - 2 = Multi-Airdrop (Full)
 * - 3 = Multi-Airdrop (Full) with Multiple Memos
 * 
 ********************************************************************/

// The handler's phases, grouped by concern and installed onto Airdrop.prototype below:
// legs.js reads the wire into legs, validate.js judges a leg, its LIST and its SOURCE,
// recipients.js expands and filters who receives it, fees.js prices the fee and validates
// its payment, controller_guard.js runs the bound guard, settle.js stages, commits, records
// and closes
const legsPart            = require('./legs.js');
const validatePart        = require('./validate.js');
const recipientsPart      = require('./recipients.js');
const feesPart            = require('./fees.js');
const controllerGuardPart = require('./controller_guard.js');
const settlePart          = require('./settle.js');
const gateRegistry        = require('../../consensus/gate_registry');

const AIRDROP_LEG_CAP_GATE = 'airdrop_leg_cap_activation.AIRDROP_LEG_CAP_ACTIVATION';
const AIRDROP_MAX_LEGS = gateRegistry.get('airdrop_leg_cap_activation.AIRDROP_MAX_LEGS');

class Airdrop {

    // Handle constructing a class instance
    constructor(action){
        // Setup short aliases
        this.actions   = action;
        this.config    = action.config;
        this.decoderDb = action.decoderDb;
        this.indexerDb = action.indexerDb;
        this.util      = action.util;
        this.mapper    = action.mapper;

        this.formats = {};
        this.formats[0] = 'VERSION|TICK|AMOUNT|LIST_ACTION_INDEX|MEMO';
        this.formats[1] = 'VERSION|LIST_ACTION_INDEX|TICK|AMOUNT|TICK|AMOUNT|MEMO';
        this.formats[2] = 'VERSION|TICK|AMOUNT|LIST_ACTION_INDEX|TICK|AMOUNT|LIST_ACTION_INDEX|MEMO';
        this.formats[3] = 'VERSION|TICK|AMOUNT|LIST_ACTION_INDEX|MEMO|TICK|AMOUNT|LIST_ACTION_INDEX|MEMO';

        // 1=Tick list, 2=Address list.
        this.listTypes = [1,2];
    }

    // Handle parsing the AIRDROP transaction
    async parse(params, data, error){
        /*****************************************************************
         * DEBUGGING - Force params
         ****************************************************************/
        // params = String(str).split('|');
        // data['FORMAT'] = this.util.getFormatVersion(params[0]);

        // Validate that format is known
        let format = data['FORMAT'];
        if(!error && (format===null || this.formats[format] === undefined ))
            error = 'invalid: VERSION (unknown)';

        // One leg per wire group, and the token info of every TICK they name (airdrop/legs.js)
        let airdrops = this.readAirdropLegs(params, format);
        let capLegs = gateRegistry.activeAt(AIRDROP_LEG_CAP_GATE, this.config['NETWORK'],
            this.config['COIN'], Number(data['BLOCK_INDEX']), null);
        if(capLegs && airdrops.length > AIRDROP_MAX_LEGS){
            if(!error) error = 'invalid: AIRDROP (too many legs)';
            // Record one refused leg through the normal settlement path. Do not expand or
            // fetch every leg from an over-limit wire.
            airdrops = airdrops.slice(0, 1);
        }
        let ticks    = await this.fetchAirdropTicks(airdrops, data);

        // Get source address balances and preferences
        let balances    = await this.indexerDb.getAddressBalances(data['SOURCE'], null, data['BLOCK_INDEX'], data['ACTION_INDEX']);
        let preferences = await this.indexerDb.getAddressPreferences(data['SOURCE'], data['BLOCK_INDEX'], data['ACTION_INDEX']);

        // Load gas token info once before the loop: a controller-bound TICK's guard bills SOURCE
        // metered gas in GAS, reserved against `balances` so a denied/cheap guard can't drive GAS negative.
        let gasTick = this.config['GAS'];
        let gasInfo = await this.indexerDb.getTokenInfo(gasTick, data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });

        // Create the fees object
        let fees = await this.util.createFeesObject(this.indexerDb, data, preferences);
        let nativeFeeTally = this.createAirdropNativeFeeTally(data);

        // Store original error value
        // Array of credits and debits
        // Charge every TICK LIST leg one unit per listed tick from the AIRDROP_MAX_LEGS allowance
        // under the cap, so the whole action runs at most that many holder lookups
        let ctx = { ticks, balances, gasTick, gasInfo, fees, nativeFeeTally,
            origError: error, credits: [], debits: [],
            lookupBudget: capLegs ? { left: AIRDROP_MAX_LEGS } : null };

        // Above the touched-key gate, judge and expand every leg first (airdrop/recipients.js)
        airdrops = await this.capAirdropRecipients(airdrops, data, ctx);

        // Loop through airdrops and process each
        for(let idx in airdrops){
            // Parse in the airdrop information
            let info = airdrops[idx];
            data = await this.processAirdropLeg(idx, info, data, ctx);
        }

        // Ledger, balances, supply and mappings (airdrop/settle.js)
        await this.finishAirdrop(data, ctx);
    }

    // Judge and settle one airdrop leg. Every leg validates against the action's original error.
    // `data` is returned for the caller's leg loop and is the same object it passed in: it carries
    // this leg's TICK/AMOUNT/DEBIT/STATUS, which the next leg overwrites and finishAirdrop reads.
    async processAirdropLeg(idx, info, data, ctx){
        let error = ctx.origError; // each leg validates independently against the original error state

        // Reset error to the original value

        // Point `airdrop` at the transaction data object itself, not a copy: the helpers below
        // read either name, so the leg's fields must land on the one shared object
        let airdrop = data;

        // Update transaction data object with airdrop values
        airdrop['TICK']              = info[0];
        airdrop['AMOUNT']            = info[1];
        airdrop['LIST_ACTION_INDEX'] = info[2];
        airdrop['MEMO']              = info[3];

        // Get information on token
        let tokenInfo = ctx.ticks[airdrop['TICK']];

        // Normalize NUMBER fields in place: non-string numerics become bignumbers, wire strings stay
        // strings (the bc* math helpers parse them). It returns the same object, so `airdrop` and
        // `data` stay one object.
        if(!error)
            data = this.util.setNumberFormats(data);

        // TICK, FORMAT, general and LIST validations (airdrop/validate.js), then who the LIST
        // reaches (airdrop/recipients.js); above the touched-key gate both come from the pre-pass
        let { leg, recipients } = await this.judgeAirdropLeg(idx, airdrop, tokenInfo, data, error, ctx);
        error = leg.error;

        // The SOURCE checks (airdrop/validate.js)
        error = await this.validateAirdropSource(airdrop, tokenInfo, ctx, error);

        // Update recipients list to only do airdrops to addresses which allow it
        recipients = await this.approveAirdropRecipients(recipients, tokenInfo, data);

        // Where the representability gate is off, the legacy format rule passes text such as
        // '1.+5' that bcmul cannot parse; refuse it here, after every earlier verdict, so only
        // a leg that would halt the block changes
        if(!error && !this.util.bcparses(airdrop['AMOUNT']))
            error = 'invalid: AMOUNT (format)';

        // Determine total DEBIT
        airdrop['DEBIT'] = (!error) ? this.util.bcmul(recipients.size, airdrop['AMOUNT'], tokenInfo['DECIMALS']) : 0;

        // Price the per-tx FEE (airdrop/fees.js), then stage the DEBIT (airdrop/settle.js)
        await this.priceAirdropLeg(recipients, ctx.fees, data, ctx.nativeFeeTally);
        let staged = this.stageAirdropLeg(airdrop, tokenInfo, ctx, error);

        // Controller guard on the aggregate outbound move (airdrop/controller_guard.js)
        let guard = await this.runAirdropGuard(idx, airdrop, tokenInfo, data, ctx, staged.legBalances, staged.error);
        error = guard.error;

        // Fee payment (airdrop/fees.js), then the fee debit and the commit (airdrop/settle.js)
        error = await this.validateAirdropFeePayment(data, ctx.fees, guard.legBalances, error);
        this.commitAirdropLeg(ctx.fees, guard.legBalances, ctx, error);

        // Final status, the AIRDROP record and the staged ledger rows (airdrop/settle.js)
        await this.settleAirdropLeg(airdrop, data, ctx, error, recipients, guard.guardFee);
        return data;
    }
}

// Install the phase methods from airdrop/ NON-ENUMERABLE, the shape the class body they came
// from produced: parse() reaches them as this.<method>, suites can stub them through
// Airdrop.prototype, and for-in over a handler stays empty. Same install as dispenser_close/index.js
// and db/index.js use.
for(const part of [legsPart, validatePart, recipientsPart, feesPart, controllerGuardPart, settlePart]){
    const descriptors = Object.getOwnPropertyDescriptors(part);
    for(const key of Reflect.ownKeys(descriptors)) descriptors[key].enumerable = false;
    Object.defineProperties(Airdrop.prototype, descriptors);
}

module.exports = Airdrop;
