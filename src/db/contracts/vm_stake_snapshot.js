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
 * XChain Indexer - Database mixin part: contracts / vm_stake_snapshot
 *
 * The serializable per-contract stake snapshot the VM reads through getStake,
 * getTotalStaked and getStakers.
 * Merged into the contracts mixin by db/contracts/index.js, which db/index.js installs
 * onto Database.prototype, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const { stakeSnapshotStrings } = require('./stake_snapshot_strings.js');
const { tickOwnKeyActive } = require('../../actions/send/tick_own_key.js');

module.exports = {

    // Count every contract_stakes row the snapshot will load before the full
    // row values, decimal lookups and aggregation are allowed to run.
    async getContractStakeRowCountForVM(targetContractIndex, blockIndex, slashWindowActive){
        let valid_id = await this.getStatusId('valid');
        if(valid_id === null) return 0;
        let rows = await this.doQuery(
            `SELECT COUNT(*) AS row_count
             FROM contract_stakes cs
             WHERE cs.target_contract_index=? AND cs.status_id=?
               AND cs.activation_block <= ?
               AND (cs.deactivation_block IS NULL OR cs.deactivation_block > ?)`,
            [Number(targetContractIndex), valid_id, blockIndex, blockIndex]);
        let count = countResult(rows);
        if(slashWindowActive === true){
            rows = await this.doQuery(
                `SELECT COUNT(*) AS row_count
                 FROM contract_stakes cs
                     JOIN contract_unstakes cu ON (cu.action_index = cs.action_index)
                 WHERE cs.target_contract_index=? AND cs.status_id=?
                   AND cs.activation_block > ? AND cs.deactivation_block IS NULL`,
                [Number(targetContractIndex), valid_id, blockIndex]);
            count += countResult(rows);
        }
        if(!Number.isSafeInteger(count))
            throw new Error('contract stake snapshot row count exceeds the safe integer range');
        return count;
    },

    // Snapshot the contract's stake state at blockIndex into an in-memory accessor
    // returned to the VM execution context. Methods on the returned object are
    // synchronous since they query the pre-loaded snapshot only.
    //
    // The snapshot is scoped to THIS contract (targetContractIndex) - a contract
    // calling xchain.contract.* cannot see other contracts' stakes through this
    // accessor (implicit slash authorization). The 1000-staker cap on getStakers
    // is NOT a SQL LIMIT: the query below is deliberately unbounded, and the cap is
    // the arr.slice(0, 1000) in snapshotShape.serialize, taken after per-(pubkey, tick)
    // aggregation and the total-order sort. A LIMIT here would cut raw rows before
    // both, so getStakers() membership would follow engine row order and fork nodes.
    //
    // SIGNING-KEY ROTATIONS (#4366). This reads contract_stakes.signing_pubkey_id and nothing
    // else - deliberately, and it must stay that way. A DELEGATE v1 rotation reaches the
    // snapshot because materializeContractDelegations rewrites the stake row itself at the
    // delegation's activation block (CONTRACT_DELEGATION_MATERIALIZE), so the pubkey a contract
    // sees in getStakers is by construction the same one slashContractStake can debit. Joining
    // contract_delegations in HERE instead would hand the contract a key the SLASH path cannot
    // find, and the emitted punishment would silently no-op at the zero-slashed guard in
    // processSlashEmission (actions/execute/slash_emission.js).
    async getContractStakeDataForVM(targetContractIndex, blockIndex, slashWindowActive, decimalStringsActive){
        let valid_id = await this.getStatusId('valid');
        let stakes = [];
        if(valid_id !== null){
            let query = `SELECT cs.action_index, cs.signing_pubkey_id, ip.pubkey AS pubkey, cs.tick_id, t.tick AS tick, cs.amount,
                                cs.activation_block, cs.deactivation_block
                         FROM contract_stakes cs
                             LEFT JOIN index_pubkeys ip ON (ip.id = cs.signing_pubkey_id)
                             LEFT JOIN index_tickers t  ON (t.id  = cs.tick_id)
                         WHERE cs.target_contract_index=? AND cs.status_id=?
                           AND cs.activation_block <= ?
                           AND (cs.deactivation_block IS NULL OR cs.deactivation_block > ?)`;
            stakes = await this.doQuery(query, [Number(targetContractIndex), valid_id, blockIndex, blockIndex]);
            if(slashWindowActive === true)
                stakes = await slashWindow.capInWindowRows(this, stakes, Number(targetContractIndex), valid_id, blockIndex);
        }
        // Aggregate (pubkey, tick) → amount; also build per-tick stakers map for getStakers/getTotalStaked.
        let perPubkeyTick = new Map();      // key: pubkey + '|' + tick → string amount
        let perTickStakers = new Map();     // key: tick → Map(pubkey → string amount)
        let util = this.util;
        // Contract stakes accept any tick up to MAX_TOKEN_DECIMALS (18), so aggregate each at its
        // own token precision. A flat 8-dp bcadd truncates the amounts the VM observes through
        // getStake/getTotalStaked/getStakers for >8-dp tokens (and would then drive a wrong slash);
        // XCHAIN(8) is unaffected. Per-tick decimals are precomputed here because the aggregation
        // below is synchronous (item 5303).
        let tickDecimals = new Map();       // tick string → decimals
        for(let row of stakes){
            let tk = String(row.tick || '');
            if(tk && !tickDecimals.has(tk))
                tickDecimals.set(tk, await this.getTokenDecimalPrecision(row.tick_id));
        }
        for(let row of stakes){
            let pubkey = String(row.pubkey || '').toLowerCase();
            let tick   = String(row.tick || '');
            if(!pubkey || !tick) continue;
            let dec = tickDecimals.has(tick) ? tickDecimals.get(tick) : 8;
            let key = pubkey + '|' + tick;
            perPubkeyTick.set(key, util.bcadd((perPubkeyTick.get(key) || '0'), row.amount, dec));
            if(!perTickStakers.has(tick)) perTickStakers.set(tick, new Map());
            let m = perTickStakers.get(tick);
            m.set(pubkey, util.bcadd((m.get(pubkey) || '0'), row.amount, dec));
        }
        // Return a SERIALIZABLE snapshot (plain data), not closures: the VM runs
        // in a forked worker and the read-only data must cross the IPC boundary.
        // xchain-vm/src/readonly-accessors.js rebuilds the sync getStake/
        // getTotalStaked/getStakers accessors from this shape inside the worker.
        let ownKeyed = tickOwnKeyActive(this.config, blockIndex);
        let snapshot = snapshotShape.serialize(util, perPubkeyTick, perTickStakers, tickDecimals, ownKeyed);
        return decimalStringsActive === true ? stakeSnapshotStrings(util, snapshot) : snapshot;
    },

};

function countResult(rows){
    let count = Number(rows && rows[0] && rows[0].row_count);
    if(!Number.isSafeInteger(count) || count < 0)
        throw new Error('contract stake snapshot COUNT returned an invalid row count');
    return count;
}

// Slash-window flag day. A row carrying a deactivation_block
// is mid-UNSTAKE: its stake sits in contract_unstakes, which is where SLASH debits it, while
// the contract_stakes row keeps its full amount until the block-end sweep. Once armed, the
// snapshot counts a (pubkey, tick)'s in-window rows only up to what that pair's open
// cooldown rows still hold, so a slash is visible to the contract that issued it.
//
// Each window is capped only by the cooldown row of the UNSTAKE that opened it: that UNSTAKE
// ran at deactivation_block minus the activation delay, so an older cooldown still running
// never props up a newer window. A partial UNSTAKE's residual row shares the UNSTAKE's
// action_index and is counted at its current amount while it waits to activate, so the
// unslashed figure matches the unarmed one and a slash on either part shows.
//
// The callers decide activation with ProtocolChanges.isEnabled('STAKE_SNAPSHOT_SLASH_WINDOW')
// at the block being processed, which reads the decoder DB's time for it. This DB cannot
// answer that: its blocks row for the current height is written only by finalizeBlock.
const slashWindow = {

    async capInWindowRows(db, stakes, targetContractIndex, valid_id, blockIndex){
        if(!stakes.some(inWindow)) return stakes;
        let held = await slashWindow.heldByWindow(db, targetContractIndex, valid_id);
        let groups = new Map();
        for(let r of stakes){
            if(!inWindow(r)) continue;
            let k = windowKey(r.signing_pubkey_id, r.tick_id, r.deactivation_block);
            if(!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
        }
        for(let [k, rows] of groups){
            let budget = held.get(k) || '0';
            rows.sort((a, b) => Number(a.action_index) - Number(b.action_index));
            for(let r of rows){
                let take = db.util.bcgte(budget, r.amount) ? r.amount : budget;
                budget = db.util.bcsub(budget, take, 18);
                r.amount = take;
            }
        }
        return stakes.concat(await slashWindow.pendingResiduals(db, targetContractIndex, valid_id, blockIndex));
    },

    // Sum the open cooldown rows per (pubkey, tick, window end), where the window end is the
    // deactivation_block the UNSTAKE stamped on the rows it swept.
    async heldByWindow(db, targetContractIndex, valid_id){
        let delay = activationDelay(db);
        let pendingId = await db.getStatusId('pending');
        let ids = [valid_id];
        if(pendingId !== null) ids.push(pendingId);
        let cooldownRows = await db.doQuery(
            `SELECT cu.signing_pubkey_id, cu.tick_id, cu.block_index, cu.amount
             FROM contract_unstakes cu
             WHERE cu.target_contract_index=? AND cu.status_id IN (${ids.map(() => '?').join(',')})`,
            [targetContractIndex, ...ids]);
        let held = new Map();
        for(let c of cooldownRows){
            let k = windowKey(c.signing_pubkey_id, c.tick_id, Number(c.block_index) + delay);
            held.set(k, db.util.bcadd(held.get(k) || '0', c.amount, 18));
        }
        return held;
    },

    // Load the residual rows partial UNSTAKEs re-staked that have not activated yet. A fresh
    // STAKE has no contract_unstakes row under its action_index, so it stays hidden.
    async pendingResiduals(db, targetContractIndex, valid_id, blockIndex){
        return db.doQuery(
            `SELECT cs.action_index, cs.signing_pubkey_id, ip.pubkey AS pubkey, cs.tick_id, t.tick AS tick, cs.amount,
                    cs.activation_block, cs.deactivation_block
             FROM contract_stakes cs
                 JOIN contract_unstakes cu ON (cu.action_index = cs.action_index)
                 LEFT JOIN index_pubkeys ip ON (ip.id = cs.signing_pubkey_id)
                 LEFT JOIN index_tickers t  ON (t.id  = cs.tick_id)
             WHERE cs.target_contract_index=? AND cs.status_id=?
               AND cs.activation_block > ? AND cs.deactivation_block IS NULL`,
            [targetContractIndex, valid_id, blockIndex]);
    },

};

// Report whether a stake row is mid-UNSTAKE (its deactivation_block is set).
function inWindow(r){
    return r.deactivation_block !== null && r.deactivation_block !== undefined;
}

// Key one UNSTAKE window: the staker, the token and the block its swept rows deactivate.
function windowKey(pubkeyId, tickId, windowEnd){
    return String(pubkeyId) + '|' + String(tickId) + '|' + String(Number(windowEnd));
}

// Read the activation delay UNSTAKE v1 applied when it stamped deactivation_block; a wrong value would
// mis-pair windows with cooldowns, so a missing one throws instead of defaulting.
function activationDelay(db){
    let staking = db.config['STAKING'];
    let delay = Number((staking && staking['ACTIVATION_DELAY_BLOCKS']) ? staking['ACTIVATION_DELAY_BLOCKS'] : db.config['ACTIVATION_DELAY_BLOCKS']);
    if(!Number.isInteger(delay) || delay < 1)
        throw new Error('getContractStakeDataForVM: ACTIVATION_DELAY_BLOCKS is not a positive integer');
    return delay;
}

// The serialization step of getContractStakeDataForVM, kept off the exported object so
// Database.prototype gains no method. Turns the aggregated maps into plain objects, each
// tick's stakers sorted and capped at 1000. From the TICK own-key activation the per-tick
// tables take every TICK as an own key, so a token named __proto__ keeps its total and stakers.
const snapshotShape = {

    serialize(util, perPubkeyTick, perTickStakers, tickDecimals, ownKeyed = false){
        let stakeByPubkeyTick = {};
        for(let [key, amt] of perPubkeyTick.entries()) stakeByPubkeyTick[key] = amt;

        let totalByTick   = {};
        let stakersByTick = {};
        for(let [tick, stakers] of perTickStakers.entries()){
            let dec = tickDecimals.has(tick) ? tickDecimals.get(tick) : 8;
            let total = '0';
            let arr = [];
            for(let [pk, amt] of stakers.entries()){
                total = util.bcadd(total, amt, dec);
                arr.push({ pubkey: pk, amount: amt });
            }
            // Sort stakers biggest to smallest. Equal amounts fall back to a lexicographic
            // pubkey tiebreak so the order is deterministic across nodes - the source query
            // carries no ORDER BY, so without this, equal-amount stakers would order in
            // engine-arbitrary row order. That matters twice: it sets the iteration order a
            // contract's getStakers() observes, AND it decides which stakers survive the
            // 1000-cap slice below when ties straddle the boundary - either of which would
            // fork getStakers() membership (and any contract branching on it) across
            // validators. pubkey is unique per tick here (aggregated), so this is a total order.
            arr.sort((a, b) => {
                if(util.bcgt(b.amount, a.amount)) return  1;
                if(util.bcgt(a.amount, b.amount)) return -1;
                return a.pubkey < b.pubkey ? -1 : a.pubkey > b.pubkey ? 1 : 0;
            });
            if(ownKeyed){
                Object.defineProperty(totalByTick, tick, { value: total, writable: true, enumerable: true, configurable: true });
                Object.defineProperty(stakersByTick, tick, { value: arr.slice(0, 1000), writable: true, enumerable: true, configurable: true });
                continue;
            }
            totalByTick[tick]   = total;
            stakersByTick[tick] = arr.slice(0, 1000);
        }
        return { stakeByPubkeyTick, totalByTick, stakersByTick };
    },

};
