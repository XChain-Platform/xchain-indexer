const { getLogger } = require('../observability/index.js');
const { logField } = require('../util/log_field.js');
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
 * XChain Platform Action - DEPOSIT
 *
 * This action transfers tokens from a user to a contract's custody.
 * A controller guard may burn a metered gas fee from the depositor.
 *
 * PARAMS:
 * - VERSION              - Format Version
 * - CONTRACT_ACTION_INDEX - Action index of the deployed contract
 * - TICK                 - Ticker name or Ticker ID
 * - QUANTITY             - Amount of tokens to deposit
 *
 * FORMATS:
 * - 0 = Deposit tokens to contract
 *
 ********************************************************************/

class Deposit {

    // Handle constructing a class instance
    constructor(action){
        // Setup short aliases
        this.actions   = action;
        this.config    = action.config;
        this.decoderDb = action.decoderDb;
        this.indexerDb = action.indexerDb;
        this.util      = action.util;
        this.mapper    = action.mapper;

        // Define list of known FORMATS
        this.formats = {};
        this.formats[0] = 'VERSION|CONTRACT_ACTION_INDEX|TICK|QUANTITY';
    }

    // Handle parsing the DEPOSIT transaction
    async parse(params, data, error){

        // Validate that format is known
        let format = data['FORMAT'];
        if(!error && (format===null || this.formats[format] === undefined ))
            error = 'invalid: VERSION (unknown)';

        // Extract params
        data['CONTRACT_ACTION_INDEX'] = params[1];
        data['TICK']                  = params[2];
        data['AMOUNT']                = params[3];

        // Convert NUMBER fields from string value to number value
        if(!error)
            data = this.util.setNumberFormats(data);

        error = await this.validateContract(data, error);

        let balances;
        ({ error, balances } = await this.validateTokenAndBalance(data, error));

        let guardFee = 0;
        if(!error){
            let guard = await this.util.maybeRunCustodyGuard(this.actions, this.indexerDb, {
                actionType: 'DEPOSIT',
                tick: data['TICK'],
                from: data['SOURCE'],
                to: 'C:' + this.config['CHAIN'] + ':' + data['CONTRACT_ACTION_INDEX'],
                amount: data['AMOUNT'],
                data: data,
                gasBalances: balances,
            });
            if(guard.error)
                error = 'invalid: ' + guard.error;
            else
                guardFee = guard.guardFee;
        }

        // Determine final status
        let status = (error) ? error : 'valid';
        data['STATUS'] = status;

        // Print status message
        getLogger().info("\t DEPOSIT : contract=" + logField(data['CONTRACT_ACTION_INDEX']) + ' : ' + logField(data['TICK']) + ' : ' + this.util.logAmount(data['AMOUNT']) + ' : ' + logField(data['STATUS']));

        await this.settleDeposit(data, status, guardFee);
    }

    /*****************************************************************
     * Contract Validations
     ****************************************************************/
    async validateContract(data, error){

        // Verify CONTRACT_ACTION_INDEX is provided
        if(!error && this.util.isNull(data['CONTRACT_ACTION_INDEX']))
            error = 'invalid: CONTRACT_ACTION_INDEX (required)';

        // Verify CONTRACT_ACTION_INDEX is a canonical integer index. This must reject at
        // parse, not just null at storage: the SQL existence lookup coerces a numeric-ish
        // string onto a real contract id while the derived custody address keeps the raw
        // form, crediting a phantom address the contract can never spend from. `/^\d+$/`
        // rejected '2.0' but NOT leading-zero forms ('02','007'), which coerce to the real
        // contract id in SQL yet derive 'C:CHAIN:02' - a distinct address_id from the
        // contract's canonical 'C:CHAIN:2' custody, silently stranding the deposit. Require
        // a canonical no-leading-zero integer. Same gate the contract-staking family
        // (STAKE/UNSTAKE/DELEGATE v3) uses - apply the same tightening there.
        if(!error && !/^[1-9]\d*$/.test(String(data['CONTRACT_ACTION_INDEX'])))
            error = 'invalid: CONTRACT_ACTION_INDEX (format)';

        // Verify contract exists and is active
        let contractInfo = null;
        if(!error){
            contractInfo = await this.indexerDb.getContract(data['CONTRACT_ACTION_INDEX']);
            if(!contractInfo)
                error = 'invalid: CONTRACT_ACTION_INDEX (unknown)';
        }

        if(!error && contractInfo){
            let contractStatus = await this.indexerDb.getStatusString(contractInfo.status_id);
            if(contractStatus !== 'valid')
                error = 'invalid: contract (not active)';
        }

        return error;
    }

    /*****************************************************************
     * Token Validations
     ****************************************************************/
    async validateTokenAndBalance(data, error){

        // Get information on token
        let tokenInfo = await this.indexerDb.getTokenInfo(data['TICK'], data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });

        // Verify TICK exists
        if(!error && !tokenInfo)
            error = 'invalid: TICK (unknown)';

        // Refuse an AMOUNT that stores as NULL (empty or not numeric): deposits.amount is
        // NOT NULL (settleDeposit stores the refusal with a placeholder)
        if(!error && this.util.storesAsNull(data['AMOUNT']))
            error = 'invalid: AMOUNT (format)';

        // Verify AMOUNT format
        if(!error && !this.util.isNull(data['AMOUNT']) && !this.util.isValidAmountFormat(tokenInfo['DECIMALS'], data['AMOUNT'], data['BLOCK_TIME']))
            error = 'invalid: AMOUNT (format)';

        // Verify AMOUNT is greater than 0
        if(!error && !this.util.bcgt(data['AMOUNT'], 0))
            error = 'invalid: AMOUNT (zero)';

        // Get source address balances
        let balances = await this.indexerDb.getAddressBalances(data['SOURCE'], null, data['BLOCK_INDEX'], data['ACTION_INDEX']);

        // Verify SOURCE has enough balance
        if(!error && !this.util.hasBalance(balances, tokenInfo['TICK_ID'], data['AMOUNT']))
            error = 'invalid: insufficient funds (TICK)';

        // Adjust balances to reduce by deposit amount
        if(!error)
            balances = this.util.debitBalances(balances, tokenInfo['TICK_ID'], data['AMOUNT']);

        // Verify SOURCE is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
            error = 'invalid: SOURCE (sleeping)';

        // Verify TICK is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(null, data['TICK'], data['BLOCK_INDEX']) == false)
            error = 'invalid: TICK (sleeping)';

        return { error, balances };
    }

    // Store the deposit row and move the stake into the contract's derived custody address
    async settleDeposit(data, status, guardFee = 0){

        // Create record in deposits table
        // An AMOUNT that stores as NULL always leaves the action refused (see
        // validateTokenAndBalance); the row keeps that refusal under the placeholder '0',
        // since deposits.amount is NOT NULL and a NULL bind halts the block
        let row = this.util.storesAsNull(data['AMOUNT']) ? Object.assign({}, data, { AMOUNT: '0' }) : data;
        await this.indexerDb.createDeposit(row);

        // Contract derived address
        let contractAddress = 'C:' + this.config['CHAIN'] + ':' + data['CONTRACT_ACTION_INDEX'];

        // Store the SOURCE, contract address, and TICK in addresses list
        this.util.addAddressTicker(data['SOURCE'], data['TICK']);
        if(status === 'valid')
            this.util.addAddressTicker(contractAddress, data['TICK']);

        // Array of credits and debits
        let credits = [],
            debits  = [];

        // Debit from SOURCE, credit to contract derived address
        if(status === 'valid'){
            debits.push([data['TICK'], data['AMOUNT'], data['SOURCE']]);
            credits.push([data['TICK'], data['AMOUNT'], contractAddress]);
            // Burn controller-guard gas from SOURCE without a matching credit or escrow
            if(this.util.bcgt(guardFee, 0)){
                this.util.billGuardGas(debits, this.config['GAS'], guardFee, data['SOURCE'], data);
                this.util.addAddressTicker(data['SOURCE'], this.config['GAS']);
            }
        }

        // Process any transaction ledger changes (credits / debits)
        await this.util.processTransactionLedgerChanges(this.indexerDb, data, credits, debits);

        // Get a list of tickers & addresses
        let tickers   = this.util.getTickersList(),
            addresses = Object.keys(this.util.getAddressesList());

        // Update address balances and token supply
        await this.indexerDb.updateBalances(addresses);
        await this.indexerDb.updateTokens(tickers);

        // Create action mappings
        await this.mapper.createMappings(data);
    }
}

module.exports = Deposit;
