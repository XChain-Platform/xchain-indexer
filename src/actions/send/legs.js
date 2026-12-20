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
 * XChain Platform Action - SEND: legs
 *
 * Reads the SEND wire parameters into legs and consolidates them by
 * DESTINATION and TICK.
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry');
const { tickOwnKeyActive } = require('./tick_own_key.js');
const ADDRESS_IDENTITY_POLICY_KEY = 'address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION';
// The message V8 gave when the leg loop destructured the total inherited from Object.prototype.
const INHERITED_TOTAL_ERROR = 'object is not iterable (cannot read property Symbol(Symbol.iterator))';

// Installed onto Send.prototype by index.js; each method runs with `this` bound to the
// handler, exactly as the class method it was.
module.exports = {

    // Validate the FORMAT and read the wire parameters into legs of [TICK, AMOUNT, DESTINATION,
    // MEMO]. Returns { error, sends }; an unknown VERSION still yields one leg, so the action
    // leaves a record in sends.
    readSendLegs(params, data, error){
        /*****************************************************************
         * DEBUGGING - Force params
         ****************************************************************/
        // Example payloads by FORMAT version:
        // params = String(str).split('|');
        // data['FORMAT'] = this.util.getFormatVersion(params[0]);

        // Validate that format is known
        let format = data['FORMAT'];
        if(!error && (format===null || this.formats[format] === undefined ))
            error = 'invalid: VERSION (unknown)';

        // Array of sends [TICK, AMOUNT, DESTINATION, MEMO]
        let sends = [];

        // Extract memo
        let memo = null;
        let last = params.length - 1;
        for(let idx in params)
            if(idx==last && ((format==0 && idx==4) || (format==1 && idx%2==0) || (format==2 && idx%3==1)))
                memo = params[idx];

        // If we encountered an invalid version error add it to the sends list so we create a record of it in sends
        if(error)
            sends.push([params[0], params[1], memo]);

        this.pushSendLegs(sends, params, format, memo);
        return { error, sends };
    },

    // Append one leg per wire group, by FORMAT: 0 a single send, 1 a brief multi-send of one
    // TICK, 2 a full multi-send, 3 a full multi-send carrying a MEMO per leg
    pushSendLegs(sends, params, format, memo){
        let lastIdx = params.length - 1;
        for(let idx in params){
            // Force index to integer value (for-in yields string keys)
            idx = parseInt(idx);

            // Single Send
            if(format==0 && idx==0)
                sends.push([params[1], params[2], params[3], memo]);

            // Multi-Send (Brief)
            if(format==1 && idx>1 && idx%2==1)
                sends.push([params[1], params[idx-1], params[idx], memo]);

            // Multi-Send (Full)
            if(format==2 && idx>0 && idx%3==1 && idx < lastIdx)
                sends.push([params[idx], params[(idx+1)], params[idx+2], memo]);

            // Multi-Send (Full) with Multiple Memos
            if(format==3 && idx>0 && idx%4==1 && idx < lastIdx)
                sends.push([params[idx], params[idx+1], params[idx+2], params[idx+3]]);
        }
    },

    // Consolidate sends by DESTINATION and TICK.
    //
    // A leg whose RAW amount fails its tick's format is held OUT of the merge, on its own key,
    // so it reaches the per-leg format check below instead of being summed into a total that
    // passes. bcadd formats to the tick's DECIMALS, so two 0.5 legs of a 0-decimals token
    // merged to '1' and settled while either leg alone was rejected.
    //
    // BOTH key shapes are prefixed ('k' merge key, 'i' held-out leg), so a
    // DESTINATION chosen to spell a held-out leg's key cannot collide with one. Prefixing every
    // key uniformly leaves insertion order (and so the emitted record order) unchanged.
    consolidateSendLegs(sends, ticks, data){
        // Preserve the action-wide totals before literal TICK spellings are consolidated.
        // Below the activation boundary, avoid even introducing the new arithmetic.
        let totalTickIdRule = gateRegistry.activeAt('send_gated_total_tick_id_activation.SEND_GATED_TOTAL_TICK_ID_ACTIVATION', this.config['NETWORK'], null, null, data['BLOCK_TIME']);
        this._addressIdentityPolicy = gateRegistry.activeAt(
            ADDRESS_IDENTITY_POLICY_KEY, this.config['NETWORK'], this.config['COIN'],
            data['BLOCK_INDEX'], null);
        this._gatedActionTotals = totalTickIdRule
            ? this.gatedTotalsByTickId(sends, ticks, data, this._addressIdentityPolicy)
            : null;

        let keys = {};
        for(let idx in sends){
            let [tick, amount, destination, memo] = sends[idx];
            let key = destination + '|' + tick;
            key = (!this.util.bcparses(amount) ||
                   (ticks[tick] && !this.util.isValidAmountMergeFormat(ticks[tick]['DECIMALS'], amount, data['BLOCK_TIME'])))
                ? 'i|' + idx
                : 'k|' + key;
            // An unknown TICK maps to false in `ticks`; it merges at 0 decimals, as an unlooked-up
            // one does, and validation then refuses the leg. Passing false through would make
            // bcadd's precision NaN, which throws and halts the block.
            if(!this.util.isNull(keys[key]))
                amount = this.util.bcadd(amount, keys[key][1], ticks[tick] ? ticks[tick]['DECIMALS'] : null);
            keys[key] = [tick, amount, destination, memo];
        }

        // Update sends using consolidated info
        sends = [];
        for(let key in keys)
            sends.push(keys[key]);
        return sends;
    },

    // Total resolved ticks by recipient without changing the legs or prefetched token map.
    // Both levels are null-prototype, so a DESTINATION spelled __proto__ is an own key and
    // never writes Object.prototype. Below the TICK own-key activation an emitted SEND to it
    // raises the TypeError the inherited write led to, which the emission catch commits.
    gatedTotalsByTickId(sends, ticks, data, casefoldDestination=false){
        let totals = Object.create(null);
        if(!Array.isArray(sends))
            return totals;

        for(const [tick, amount, destination] of sends){
            let tokenInfo = ticks && ticks[tick];
            if(!tokenInfo || tokenInfo['TICK_ID'] === null || tokenInfo['TICK_ID'] === undefined)
                continue;
            if(!this.util.isValidAmountMergeFormat(tokenInfo['DECIMALS'], amount, data && data['BLOCK_TIME']))
                continue;

            let tickId = tokenInfo['TICK_ID'];
            let destinationKey = casefoldDestination ? String(destination).toLowerCase() : destination;
            if(destinationKey === '__proto__' && data && data['IS_EMISSION'] &&
               !tickOwnKeyActive(this.config, data['BLOCK_INDEX']))
                throw new TypeError(INHERITED_TOTAL_ERROR);
            if(!totals[destinationKey])
                totals[destinationKey] = Object.create(null);
            let prior = totals[destinationKey][tickId] || 0;
            totals[destinationKey][tickId] = this.util.bcadd(prior, amount, tokenInfo['DECIMALS']);
        }
        return totals;
    }
};
