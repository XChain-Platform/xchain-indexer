/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * One-block memo for address balance history.
 *
 * A live consensus read is split at the block boundary. Ledger rows from
 * earlier blocks are retained and adjusted for the few legacy writes that
 * reuse an older action index; rows from the block being parsed are read on
 * every call so a savepoint rollback or an earlier action is immediately visible.
 ********************************************************************/

'use strict';

const ledgerPrecision = require('../../consensus/ledger_amount_precision_gate.js');
const { CANONICAL_LEDGER_AMOUNT_RE } = require('../misc/credit_debit_sum_sql.js');
const { txEpochStore } = require('../shared.js');

const ADDRESS_BALANCE_BASE_MEMO = Symbol('addressBalanceBaseMemo');
const MAX_KEPT_AMOUNTS = 512;
const MAX_SINGLE_ENTRY_AMOUNTS = 65536;

function tickFilter(tickId, args){
    if(tickId === null || tickId === undefined || !/^[0-9]+$/.test(String(tickId)))
        return '';
    args.push(Number(tickId));
    return ' AND m.tick_id=?';
}

function sideQuery(table, scopeKind, scope, tickId, args){
    const sum = ledgerPrecision.exactSumSql('m.amount');
    const bad = "SUM(CASE WHEN m.amount REGEXP '" + CANONICAL_LEDGER_AMOUNT_RE.source + "' THEN 0 ELSE 1 END)";
    if(scopeKind === 'earlier'){
        args.push(scope.addressId, scope.firstActionIndex);
        const tickSql = tickFilter(tickId, args);
        return `SELECT '${table}' AS ledger_side, m.tick_id, ${sum} AS amount, ${bad} AS non_canonical
                  FROM ${table} m
                 WHERE m.address_id=? AND m.action_index<?${tickSql}
                 GROUP BY m.tick_id`;
    }

    args.push(scope.addressId, scope.firstActionIndex);
    const actionSql = scope.actionIndex === null || scope.actionIndex === undefined
        ? '' : ' AND m.action_index<?';
    if(actionSql) args.push(scope.actionIndex);
    const tickSql = tickFilter(tickId, args);
    return `SELECT '${table}' AS ledger_side, m.tick_id, ${sum} AS amount, ${bad} AS non_canonical
              FROM ${table} m
             WHERE m.address_id=? AND m.action_index>=?${actionSql}${tickSql}
             GROUP BY m.tick_id`;
}

function balancePartsFromRows(rows, util){
    const parts = { credits: Object.create(null), debits: Object.create(null) };
    for(const row of rows || []){
        if((row.ledger_side !== 'credits' && row.ledger_side !== 'debits') ||
           row.non_canonical === null || row.non_canonical === undefined ||
           Number(row.non_canonical) !== 0)
            return null;
        parts[row.ledger_side][row.tick_id] = util.bcadd(
            0, row.amount, ledgerPrecision.LEDGER_AMOUNT_PRECISION);
    }
    return parts;
}

async function readParts(db, scope, addressId, tickId, firstActionIndex, actionIndex){
    const args = [];
    const bounds = { addressId, firstActionIndex, actionIndex };
    const query = sideQuery('credits', scope, bounds, tickId, args) +
        ' UNION ALL ' +
        sideQuery('debits', scope, bounds, tickId, args);
    return balancePartsFromRows(await db.doQuery(query, args), db.util);
}

function liveMemo(db, blockIndex){
    const root = db._vmSnapshotMemo;
    const context = txEpochStore.getStore();
    if(!context || context.owner !== db || context.consensus !== true ||
       !(root instanceof Map) || Number(db.blockIndex) !== Number(blockIndex) ||
       !Number.isSafeInteger(Number(db._currentBlockFirstActionIndex)) ||
       Number(db._currentBlockFirstActionIndex) < 1) return null;
    let memo = root[ADDRESS_BALANCE_BASE_MEMO];
    if(!memo || memo.blockIndex !== String(blockIndex) || memo.epoch !== context.epoch ||
       memo.firstActionIndex !== String(db._currentBlockFirstActionIndex)){
        memo = {
            blockIndex: String(blockIndex), epoch: context.epoch,
            firstActionIndex: String(db._currentBlockFirstActionIndex),
            entries: new Map(), keptAmounts: 0
        };
        Object.defineProperty(root, ADDRESS_BALANCE_BASE_MEMO, { value: memo, configurable: true });
    }
    return memo;
}

function keptAmountCount(parts){
    return Math.max(1, Object.keys(parts.credits).length + Object.keys(parts.debits).length);
}

async function earlierParts(db, addressId, tickId, blockIndex){
    const memo = liveMemo(db, blockIndex);
    const firstActionIndex = Number(db._currentBlockFirstActionIndex);
    if(!memo) return readParts(db, 'earlier', addressId, tickId, firstActionIndex);

    const key = String(addressId) + '\0' +
        ((tickId === null || tickId === undefined) ? '*' : String(tickId));
    if(memo.entries.has(key)){
        const hit = memo.entries.get(key);
        memo.entries.delete(key);
        memo.entries.set(key, hit);
        return hit.value;
    }

    const wide = Array.from(memo.entries.entries()).find(pair => pair[1].cost > MAX_KEPT_AMOUNTS);
    if(wide){
        const parts = await readParts(db, 'earlier', addressId, tickId, firstActionIndex);
        if(parts === null) return parts;
        const cost = keptAmountCount(parts);
        if(cost > MAX_KEPT_AMOUNTS && cost <= MAX_SINGLE_ENTRY_AMOUNTS){
            for(const [oldKey, oldEntry] of memo.entries) dropEntry(memo, oldKey, oldEntry);
            memo.entries.set(key, { value: parts, cost });
            memo.keptAmounts = cost;
        }
        return parts;
    }

    const pending = readParts(db, 'earlier', addressId, tickId, firstActionIndex);
    const entry = { value: pending, cost: 1 };
    memo.entries.set(key, entry);
    memo.keptAmounts++;
    trimMemo(memo);
    try {
        const parts = await pending;
        if(memo.entries.get(key) !== entry) return parts;
        if(parts === null){
            dropEntry(memo, key, entry);
            return parts;
        }
        const cost = keptAmountCount(parts);
        memo.keptAmounts += cost - entry.cost;
        entry.value = parts;
        entry.cost = cost;
        memo.entries.delete(key);
        memo.entries.set(key, entry);
        trimMemo(memo);
        return parts;
    } catch(error){
        dropEntry(memo, key, entry);
        throw error;
    }
}

function dropEntry(memo, key, entry){
    if(memo.entries.get(key) !== entry) return;
    memo.entries.delete(key);
    memo.keptAmounts = Math.max(0, memo.keptAmounts - entry.cost);
}

function trimMemo(memo){
    const newestPair = Array.from(memo.entries.entries()).pop();
    if(newestPair && newestPair[1].cost > MAX_SINGLE_ENTRY_AMOUNTS){
        dropEntry(memo, newestPair[0], newestPair[1]);
        return;
    }
    if(newestPair && newestPair[1].cost > MAX_KEPT_AMOUNTS){
        for(const [key, entry] of memo.entries){
            if(entry !== newestPair[1]) dropEntry(memo, key, entry);
        }
        return;
    }
    while(memo.keptAmounts > MAX_KEPT_AMOUNTS && memo.entries.size){
        const oldest = memo.entries.entries().next().value;
        dropEntry(memo, oldest[0], oldest[1]);
    }
}

function applyEarlierChange(db, memo, key, entry, table, tickId, change){
    const apply = parts => {
        if(parts === null || memo.entries.get(key) !== entry) return;
        const side = parts[table];
        const tickKey = String(tickId);
        const addsAmount = !Object.prototype.hasOwnProperty.call(side, tickKey);
        if(addsAmount){
            entry.cost++;
            memo.keptAmounts++;
        }
        side[tickKey] = db.util.bcadd(
            side[tickKey] || 0, change, ledgerPrecision.LEDGER_AMOUNT_PRECISION);
        memo.entries.delete(key);
        memo.entries.set(key, entry);
        trimMemo(memo);
    };
    if(entry.value && typeof entry.value.then === 'function') entry.value.then(apply);
    else apply(entry.value);
}

// A few legacy closing passes deliberately write a refund under the original action's
// older action_index. Keep an earlier-block base that is in the memo exact without rescanning
// history. Rows attributed to an action minted in this block are covered by the fresh half.
function noteAddressBalanceLedgerChange(db, table, addressId, tickId, change, actionIndex){
    if(table !== 'credits' && table !== 'debits') return;
    const firstActionIndex = Number(db._currentBlockFirstActionIndex);
    const writtenActionIndex = Number(actionIndex);
    if(!Number.isSafeInteger(firstActionIndex) || !Number.isSafeInteger(writtenActionIndex) ||
       writtenActionIndex >= firstActionIndex) return;
    const memo = liveMemo(db, db.blockIndex);
    if(!memo) return;
    for(const key of [String(addressId) + '\0*', String(addressId) + '\0' + String(tickId)]){
        const entry = memo.entries.get(key);
        if(entry) applyEarlierChange(db, memo, key, entry, table, tickId, change);
    }
}

function mergeParts(util, earlier, current){
    const merged = { credits: Object.create(null), debits: Object.create(null) };
    for(const side of ['credits', 'debits']){
        const ticks = new Set(Object.keys(earlier[side]).concat(Object.keys(current[side])));
        for(const tickId of ticks)
            merged[side][tickId] = util.bcadd(
                earlier[side][tickId] || 0, current[side][tickId] || 0,
                ledgerPrecision.LEDGER_AMOUNT_PRECISION);
    }
    return merged;
}

async function readBlockAddressBalanceParts(db, addressId, tickId, blockIndex, actionIndex){
    const hasBlock = !db.util.isNull(blockIndex) && db.util.isNumeric(blockIndex);
    const hasAction = !db.util.isNull(actionIndex) && db.util.isNumeric(actionIndex);
    // Explicit pre-action reads carry both bounds. An unbounded read inside the
    // live block means the transaction's current ledger, so the open block is its
    // safe split point. A one-bound historical/API shape keeps the legacy path.
    if(!hasBlock && !hasAction){
        blockIndex = db.blockIndex;
        actionIndex = null;
    } else if(!hasBlock || !hasAction){
        return null;
    }
    const memo = liveMemo(db, blockIndex);
    if(db.util.isNull(blockIndex) || !db.util.isNumeric(blockIndex) || memo === null)
        return null;
    const firstActionIndex = Number(memo.firstActionIndex);
    if(hasAction && Number(actionIndex) < firstActionIndex) return null;

    const earlier = await earlierParts(db, addressId, tickId, blockIndex);
    if(earlier === null) return null;
    const current = await readParts(db, 'current', addressId, tickId, firstActionIndex, actionIndex);
    if(current === null) return null;
    return mergeParts(db.util, earlier, current);
}

module.exports = {
    MAX_KEPT_AMOUNTS,
    MAX_SINGLE_ENTRY_AMOUNTS,
    balancePartsFromRows,
    mergeParts,
    noteAddressBalanceLedgerChange,
    readBlockAddressBalanceParts,
};
