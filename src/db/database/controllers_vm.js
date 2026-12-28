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
 * XChain Indexer - Database class part: controllers and VM support
 *
 * Contract stake key rotation, token and address controller resolution, the VM savepoints
 * and the VM balance snapshot.
 *
 * A part of the Database class body: db/index.js installs it onto Database.prototype,
 * non-enumerable and in the order the class declared it, so call sites stay
 * this.db.<method>().
 *
 ********************************************************************/

// Strict, as the class body these methods came from was.
'use strict';

const gateRegistry = require('../../consensus/gate_registry.js');
const { UNARMED } = require('../../protocol_changes/core.js');
const { tickOwnKeyActive } = require('../../actions/send/tick_own_key.js');
const { vmPlainData } = require('../../consensus/vm_plain_data.js');
const statusActionCache = require('../index_tables/status_action_cache.js');
const ledgerPrecision = require('../../consensus/ledger_amount_precision_gate.js');
const { txEpochStore } = require('../shared.js');

const VM_SUPPLY_BASE_MEMO = Symbol('vmSupplyBaseMemo');

const VM_TOKEN_INFO_LEGACY_WINDOW_KEY =
    'vm_token_info_legacy_window.VM_TOKEN_INFO_LEGACY_WINDOW_END';

// Leave BRIDGED out below an armed legacy-window end so the VM receives the historical bytes.
function legacyTokenInfoAt(network, coin, blockIndex){
    const table = gateRegistry.get(VM_TOKEN_INFO_LEGACY_WINDOW_KEY);
    const coinKey = String(coin) + ':' + String(network);
    const end = Object.prototype.hasOwnProperty.call(table, coinKey) ? table[coinKey] : table[network];
    if(typeof end !== 'number' || !Number.isFinite(end) || end >= UNARMED) return false;
    return !gateRegistry.activeAt(VM_TOKEN_INFO_LEGACY_WINDOW_KEY, network, coin, blockIndex, null);
}

// Store value under a stored TICK symbol. From the TICK own-key activation the key is always an
// own property, so a token named __proto__ keeps its entry; below it the plain assignment stands.
function putSymbol(ownKeyed, table, symbol, value){
    if(ownKeyed)
        Object.defineProperty(table, symbol, { value, writable: true, enumerable: true, configurable: true });
    else
        table[symbol] = value;
}

function ledgerSumPart(table, blockClause, actionClause=''){
    const index = table + '_tick_action_amount';
    return `(SELECT ${ledgerPrecision.exactSumSql('m.amount')}
               FROM ${table} m FORCE INDEX (${index})
               INNER JOIN actions a ON (a.action_index=m.action_index)
              WHERE m.tick_id=? AND ${blockClause}${actionClause}) AS ${table}`;
}

async function ledgerSupplyPart(db, tick_id, blockIndex, actionIndex){
    const current = actionIndex !== undefined;
    const blockClause = current ? 'a.block_index=?' : 'a.block_index<?';
    const actionClause = current ? ' AND m.action_index<?' : '';
    const args = [];
    for(let i = 0; i < 3; i++){
        args.push(tick_id, blockIndex);
        if(current) args.push(actionIndex);
    }
    const rows = await db.doQuery('SELECT ' + [
        ledgerSumPart('credits', blockClause, actionClause),
        ledgerSumPart('debits', blockClause, actionClause),
        ledgerSumPart('escrows', blockClause, actionClause),
    ].join(', '), args);
    const row = rows[0] || {};
    const value = name => db.util.isNull(row[name]) ? 0 : row[name];
    const exact = ledgerPrecision.LEDGER_AMOUNT_PRECISION;
    return db.util.bcadd(db.util.bcsub(value('credits'), value('debits'), exact),
        value('escrows'), exact);
}

function liveBlockSupplyMemo(db, blockIndex){
    const root = db._vmSnapshotMemo;
    const context = txEpochStore.getStore();
    if(!context || context.owner !== db || context.consensus !== true ||
       !(root instanceof Map) || Number(db.blockIndex) !== Number(blockIndex)) return null;
    let memo = root[VM_SUPPLY_BASE_MEMO];
    if(!memo || memo.blockIndex !== String(blockIndex) || memo.epoch !== context.epoch){
        memo = { blockIndex: String(blockIndex), epoch: context.epoch, byTick: new Map() };
        Object.defineProperty(root, VM_SUPPLY_BASE_MEMO, { value: memo, configurable: true });
    }
    return memo.byTick;
}

module.exports = {

    // Contract-visible supply at the pre-action point. The prior-block part stays exact at the
    // 18-decimal ledger scale and is read once per token in a live block. The current-block part
    // is read fresh through actionIndex, so savepoint rollback and same-block writes are visible.
    // Combining both exact parts before the one token-decimal rounding matches getTokenSupply.
    async getTokenSupplyForVm(tick_id, decimals, blockIndex, actionIndex){
        const memo = liveBlockSupplyMemo(this, blockIndex);
        const key = String(tick_id);
        let base = memo ? memo.get(key) : undefined;
        if(base === undefined){
            base = ledgerSupplyPart(this, tick_id, blockIndex);
            if(memo) memo.set(key, base);
        }
        base = await base;
        const current = await ledgerSupplyPart(this, tick_id, blockIndex, actionIndex);
        return this.util.bcadd(base, current, decimals);
    },

    // Rewrite one contract_stakes / contract_unstakes row's signing key and journal the previous
    // value so restoreDelegationRotations in src/rollback/in_place_flips.js and
    // src/db/rollback/stake_restores.js can restore it verbatim, and xchain-sync can carry the
    // mutated surviving row to followers (updatedRows.js). Shared by the rotate and revert passes
    // above. `table` is a fixed literal from this method, never caller input.
    async rotateContractStakeKey(table, stakeRow, delegationActionIndex, newPubkeyId, blockIndex){
        await this.doQuery('UPDATE ' + table + ' SET signing_pubkey_id=? WHERE action_index=?',
            [newPubkeyId, stakeRow.action_index]);
        await this.createContractDelegationRotation(table, delegationActionIndex, stakeRow.action_index,
            stakeRow.signing_pubkey_id, newPubkeyId, blockIndex);
        return {
            target_table:            table,
            stake_action_index:      Number(stakeRow.action_index),
            delegation_action_index: Number(delegationActionIndex),
            prev_signing_pubkey_id:  Number(stakeRow.signing_pubkey_id),
            new_signing_pubkey_id:   Number(newPubkeyId),
            block_index:             Number(blockIndex)
        };
    },

    // Read-time cooldown rule: a `bind` event gates; an `unbind` event gates only while
    // atBlock < cooldown_end_block. Returns the row when it is still gating, else null.
    controllerEventIfGating(row, atBlock){
        if(!row) return null;
        if(Number(row.is_unbind) === 1){
            if(this.util.isNull(row.cooldown_end_block)) return null;
            return (Number(atBlock) < Number(row.cooldown_end_block)) ? row : null;
        }
        return row;
    },

    // Effective (still-gating) controller for one (subject, class), or null.
    async getEffectiveTokenController(tick_id, action_class, atBlock, atActionIndex){
        let row = await this.readLatestControllerEvent('token_controllers', 'tick_id', tick_id, action_class, atBlock, atActionIndex);
        return this.controllerEventIfGating(row, atBlock);
    },

    async getEffectiveAddressController(address_id, action_class, atBlock, atActionIndex){
        let row = await this.readLatestControllerEvent('address_controllers', 'address_id', address_id, action_class, atBlock, atActionIndex);
        return this.controllerEventIfGating(row, atBlock);
    },

    // Guard-resolution: which single controller gates an ACTION of this class. Most-specific-wins -
    // a class-specific binding overrides the catch-all 'all' binding; if none, fall back to 'all'.
    // Exactly one row out → one guard runs → no stacking. Enforcement-ONLY: bind/unbind validation
    // must use the exact getters above (the fallback would falsely report a class as "already bound"
    // when only 'all' is bound, blocking the intended specific-class override).
    async getEffectiveTokenControllerForGuard(tick_id, action_class, atBlock, atActionIndex){
        let row = await this.getEffectiveTokenController(tick_id, action_class, atBlock, atActionIndex);
        if(row) return row;
        if(action_class === 'all') return null;
        return this.getEffectiveTokenController(tick_id, 'all', atBlock, atActionIndex);
    },

    async getEffectiveAddressControllerForGuard(address_id, action_class, atBlock, atActionIndex){
        let row = await this.getEffectiveAddressController(address_id, action_class, atBlock, atActionIndex);
        if(row) return row;
        if(action_class === 'all') return null;
        return this.getEffectiveAddressController(address_id, 'all', atBlock, atActionIndex);
    },

    // Effective controllers for a subject: Map<action_class, contract_index> over the latest gating
    // event per class (read-time cooldown applied). For Phase B enforcement reads.
    async getTokenControllers(tick_id, atBlock, atActionIndex){
        return this.readEffectiveControllerMap('token_controllers', 'tick_id', tick_id, atBlock, atActionIndex);
    },

    async getAddressControllers(address_id, atBlock, atActionIndex){
        return this.readEffectiveControllerMap('address_controllers', 'address_id', address_id, atBlock, atActionIndex);
    },

    /*****************************************************************
     * VM Integration - Savepoints
     ****************************************************************/

    // Create a savepoint within the current transaction
    async createSavepoint(name){
        this.assertTxNotFenced();
        if(!this.transactionConnection)
            throw new Error('createSavepoint requires an active transaction');
        await this.transactionConnection.query('SAVEPOINT ' + name);
        return name;
    },

    // Release a savepoint
    async releaseSavepoint(name){
        this.assertTxNotFenced();
        if(!this.transactionConnection)
            throw new Error('releaseSavepoint requires an active transaction');
        await this.transactionConnection.query('RELEASE SAVEPOINT ' + name);
    },

    // Rollback to a savepoint
    async rollbackToSavepoint(name){
        this.assertTxNotFenced();
        if(!this.transactionConnection)
            throw new Error('rollbackToSavepoint requires an active transaction');
        // An address interned inside the savepoint may have materialized staged recovery
        // rewards; the partial rollback restores those rows while the transaction goes on
        // to commit, so the in-memory countdown must be re-probed.
        if(typeof this.invalidateRecoveryPendingProbe === 'function') this.invalidateRecoveryPendingProbe();
        const invalidate = gateRegistry.activeAt(
            statusActionCache.ACTIVATION_GATE,
            this.config && this.config.NETWORK, this.config && this.config.COIN, this.blockIndex, null);
        try {
            await this.transactionConnection.query('ROLLBACK TO SAVEPOINT ' + name);
        } finally {
            if(invalidate){
                // Rolled-back ids can be reassigned before this transaction ends.
                if(typeof this.clearSmtNameCaches === 'function') this.clearSmtNameCaches();
                if(this._statusActionIdCache) statusActionCache.clearPending(this._statusActionIdCache);
                // Recompute balances from surviving ledger rows after a partial rollback.
                if(this._balanceDelta instanceof Map) this._balanceDelta = null;
                // Extra touched keys remain safe: commitment reads their surviving net.
            }
        }
    },

    // Build the balance + token-info snapshot the VM gateway exposes through
    // xchain.getBalance(address, tick) and xchain.getTokenInfo(tick). Scoped to
    // the explicitly passed addresses (the EXECUTE/DEPLOY SOURCE + the contract's
    // own derived address) - arbitrary-address reads inside a contract resolve to
    // null because they cannot be pre-loaded deterministically.
    //
    // Determinism: every read is bounded by `action_index < ?` (pre-action ledger
    // state - the contract's own mid-execution emissions are not yet persisted, so
    // a contract sees the balance it held going in, identical on every validator).
    // Amounts are mathjs-bignumber strings (no float). Reads run SERIALLY: during
    // block processing these share the single transaction connection, which cannot
    // serve concurrent queries (see updateAddressBalances).
    //
    // Returns the nested, SYMBOL-keyed shapes the gateway consumes:
    //   balances  = { addressString: { tickSymbol: amount } }
    //   tokenInfo = { tickSymbol: { TICK, TICK_ID, DECIMALS, SUPPLY, OWNER, ... } }
    // tokenInfo is plain data: SUPPLY is the JSON form of the bignumber getTokenInfo returns.
    async buildVmBalancesAndTokenInfo(addresses, blockIndex, actionIndex){
        let balances  = {};
        let tokenInfo = {};
        let tickCache = {}; // tick_id -> symbol, reused across addresses (avoids N+1)
        let ownKeyed  = tickOwnKeyActive(this.config, blockIndex);

        for(let address of addresses){
            if(this.util.isNull(address))
                continue;
            // Flat { tick_id: amount } at pre-action state.
            let flat = await this.getAddressBalances(address, null, blockIndex, actionIndex);
            let bySymbol = {};
            for(let tick_id in flat){
                let symbol = tickCache[tick_id];
                if(symbol === undefined){
                    symbol = await this.getTicker(tick_id);
                    tickCache[tick_id] = symbol; // cache null too - avoids re-querying a missing id
                }
                if(this.util.isNull(symbol))
                    continue;
                // getAddressBalances returns mathjs-bignumber OBJECTS (via bcsub/bcnum).
                // The gateway exposes these to contracts that feed them straight into
                // xchain.math (gte/subtract/...), and the value is copied across the
                // isolated-vm boundary - where a bignumber object degrades to a plain
                // object and math throws "[DecimalError] Invalid argument: [object Object]".
                // Stringify to the canonical numeric form (matches getAddressBalances'
                // other consumer in getBalancesForAddress).
                putSymbol(ownKeyed, bySymbol, symbol, String(flat[tick_id]));
                // Load token metadata once per referenced symbol (getTokenInfo
                // returns false when the tick does not exist at this action_index).
                if(ownKeyed ? !Object.hasOwn(tokenInfo, symbol) : tokenInfo[symbol] === undefined){
                    let info = await this.getTokenInfo(
                        symbol, blockIndex, actionIndex, { supply: false });
                    if(info){
                        if(!Object.hasOwn(info, 'SUPPLY')){
                            info['SUPPLY'] = typeof this.getTokenSupplyForVm === 'function'
                                ? await this.getTokenSupplyForVm(
                                    tick_id, info['DECIMALS'], blockIndex, actionIndex)
                                : this.util.bcadd(0, 0, info['DECIMALS']);
                        }
                        putSymbol(ownKeyed, tokenInfo, symbol, info);
                    }
                }
            }
            balances[address] = bySymbol;
        }

        // Copy each object so getTokenInfo callers outside the VM keep the current metadata shape.
        if(legacyTokenInfoAt(this.config['NETWORK'], this.config['COIN'], blockIndex)){
            for(let symbol in tokenInfo){
                let legacy = { ...tokenInfo[symbol] };
                delete legacy.BRIDGED;
                tokenInfo[symbol] = legacy;
            }
        }

        return { balances, tokenInfo: vmPlainData(tokenInfo) };
    },

};
