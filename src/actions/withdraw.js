const { getLogger } = require('../observability/index.js');
const { logField } = require('../util/log_field.js');
const { declaresOwnerWithdraw } = require('./deploy/contract_meta.js');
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
 * XChain Platform Action - WITHDRAW
 *
 * This action withdraws tokens from a contract's custody back to the owner.
 * Only the contract owner (deployer) can withdraw, and from the OWNER_WITHDRAW_OPT_IN
 * flag day only from a contract whose meta declares ownerWithdraw: true.
 * A controller guard may burn GAS; otherwise the on-chain transaction cost is sufficient.
 *
 * PARAMS:
 * - VERSION              - Format Version
 * - CONTRACT_ACTION_INDEX - Action index of the deployed contract
 * - TICK                 - Ticker name or Ticker ID
 * - QUANTITY             - Amount of tokens to withdraw
 *
 * FORMATS:
 * - 0 = Withdraw tokens from contract
 *
 ********************************************************************/

class Withdraw {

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

    // Handle parsing the WITHDRAW transaction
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

        // Contract derived address, resolved once for the balance check and the ledger legs
        let contractAddress = 'C:' + this.config['CHAIN'] + ':' + data['CONTRACT_ACTION_INDEX'];

        error = await this.validateContract(data, error);

        error = await this.validateTokenAndBalance(data, contractAddress, error);

        let guardFee = 0;
        if(!error){
            let guard = await this.util.maybeRunCustodyGuard(this.actions, this.indexerDb, {
                actionType: 'WITHDRAW',
                tick: data['TICK'],
                from: contractAddress,
                to: data['SOURCE'],
                amount: data['AMOUNT'],
                data: data,
                gasBalances: null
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
        getLogger().info("\t WITHDRAW : contract=" + logField(data['CONTRACT_ACTION_INDEX']) + ' : ' + logField(data['TICK']) + ' : ' + this.util.logAmount(data['AMOUNT']) + ' : ' + logField(data['STATUS']));

        await this.settleWithdrawal(data, contractAddress, status, guardFee);
    }

    /*****************************************************************
     * Contract Validations
     ****************************************************************/
    async validateContract(data, error){

        // Verify CONTRACT_ACTION_INDEX is provided
        if(!error && this.util.isNull(data['CONTRACT_ACTION_INDEX']))
            error = 'invalid: CONTRACT_ACTION_INDEX (required)';

        // Verify CONTRACT_ACTION_INDEX is a canonical integer index (see deposit.js: a
        // coercible non-canonical form - '2.0' or a leading-zero '02'/'007' - would resolve
        // a real contract but derive a phantom custody address string, and non-numeric junk
        // must not reach the row write). Require a no-leading-zero integer, matching deposit.js.
        if(!error && !/^[1-9]\d*$/.test(String(data['CONTRACT_ACTION_INDEX'])))
            error = 'invalid: CONTRACT_ACTION_INDEX (format)';

        // Verify contract exists
        let contractInfo = null;
        if(!error){
            contractInfo = await this.indexerDb.getContract(data['CONTRACT_ACTION_INDEX']);
            if(!contractInfo)
                error = 'invalid: CONTRACT_ACTION_INDEX (unknown)';
        }

        // Verify caller is contract owner
        if(!error && contractInfo){
            let ownerId = await this.indexerDb.getAddressId(data['SOURCE']);
            if(ownerId === null || Number(ownerId) !== Number(contractInfo.source_id))
                error = 'invalid: SOURCE (not contract owner)';
        }

        // Verify the contract lets its owner withdraw. WITHDRAW moves custody without
        // running contract code, so a contract deployed at/after OWNER_WITHDRAW_OPT_IN
        // must ask for it in its meta; without that its tokens leave only through its
        // own logic. Judged at the contract's DEPLOY block, so older contracts keep the
        // owner's recovery path they were deployed with.
        if(!error && contractInfo && !declaresOwnerWithdraw(contractInfo.meta_json)
            && await this.actions.protocolChanges.isEnabled('OWNER_WITHDRAW_OPT_IN', contractInfo.block_index))
            error = 'invalid: CONTRACT_ACTION_INDEX (owner withdraw not enabled)';

        return error;
    }

    /*****************************************************************
     * Token Validations
     ****************************************************************/
    async validateTokenAndBalance(data, contractAddress, error){

        // Get information on token
        let tokenInfo = await this.indexerDb.getTokenInfo(data['TICK'], data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });

        // Verify TICK exists
        if(!error && !tokenInfo)
            error = 'invalid: TICK (unknown)';

        // Refuse an AMOUNT that stores as NULL (empty or not numeric): withdrawals.amount is
        // NOT NULL (settleWithdrawal stores the refusal with a placeholder)
        if(!error && this.util.storesAsNull(data['AMOUNT']))
            error = 'invalid: AMOUNT (format)';

        // Verify AMOUNT format
        if(!error && !this.util.isNull(data['AMOUNT']) && !this.util.isValidAmountFormat(tokenInfo['DECIMALS'], data['AMOUNT'], data['BLOCK_TIME']))
            error = 'invalid: AMOUNT (format)';

        // Verify AMOUNT is greater than 0
        if(!error && !this.util.bcgt(data['AMOUNT'], 0))
            error = 'invalid: AMOUNT (zero)';

        // Verify contract has sufficient balance at its derived address
        if(!error){
            let contractBalances = await this.indexerDb.getAddressBalances(contractAddress, null, data['BLOCK_INDEX'], data['ACTION_INDEX']);
            if(!this.util.hasBalance(contractBalances, tokenInfo['TICK_ID'], data['AMOUNT']))
                error = 'invalid: insufficient contract balance';
        }

        // Verify SOURCE is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
            error = 'invalid: SOURCE (sleeping)';

        // Verify TICK is not sleeping. Every other token-moving handler (its mirror DEPOSIT,
        // plus SEND/MINT/AIRDROP/CALLBACK/DESTROY/ORDER/SWAP/DISPENSER) blocks movement of a
        // sleeping tick; WITHDRAW was the sole omission, so a frozen token could be pulled out
        // of contract custody while DEPOSIT of the same tick is rejected.
        if(!error && await this.indexerDb.isActionAllowed(null, data['TICK'], data['BLOCK_INDEX']) == false)
            error = 'invalid: TICK (sleeping)';

        return error;
    }

    // Store the withdrawal row and move the balance out of contract custody back to SOURCE
    async settleWithdrawal(data, contractAddress, status, guardFee){

        // Create record in withdrawals table
        // An AMOUNT that stores as NULL always leaves the action refused (see
        // validateTokenAndBalance); the row keeps that refusal under the placeholder '0',
        // since withdrawals.amount is NOT NULL and a NULL bind halts the block
        let row = this.util.storesAsNull(data['AMOUNT']) ? Object.assign({}, data, { AMOUNT: '0' }) : data;
        await this.indexerDb.createWithdrawal(row);

        // Store the SOURCE, contract address, and TICK in addresses list
        this.util.addAddressTicker(data['SOURCE'], data['TICK']);
        if(status === 'valid')
            this.util.addAddressTicker(contractAddress, data['TICK']);

        // Array of credits and debits
        let credits = [],
            debits  = [];

        // Debit from contract derived address, credit to SOURCE
        if(status === 'valid'){
            debits.push([data['TICK'], data['AMOUNT'], contractAddress]);
            credits.push([data['TICK'], data['AMOUNT'], data['SOURCE']]);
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

module.exports = Withdraw;
