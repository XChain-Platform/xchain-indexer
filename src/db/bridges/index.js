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
 * XChain Indexer - Database mixin: bridges
 * 
 * The queries over the bridges table family in src/sql/. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const { fitsUtf8mb3 } = require('../utf8mb3.js');

const SEPARATE_MIRROR_SCAN_PAGE_SIZE = 500;

module.exports = {

    // Pending XBRIDGE locks (v0/v3) and burns (v1/v4) for the federation relay
    // (getpendingbridgetransfers RPC, base spec section 12). One row per VALID,
    // not-yet-finalized source leg mined on THIS chain; the hub confirmation-gates on
    // (block_index, latest_block_index) and dedupes against its own bridge_transfers
    // table, exactly as getPendingCrossChainCallRequests leaves both to the hub side.
    // A refused action keeps its xbridges row (status carries the verdict) but is never
    // signed, so only 'valid' rows are read here.
    //
    // "Not yet finalized" is decided against this indexer's MIRRORED bridge_transfers
    // copy: a leg whose transfer the federation already signed (a mirror row with
    // src_chain = this coin and src_action_index = the leg, in any status but
    // 'retracted') has left flight and is excluded. Without the exclusion the read fed
    // every leg the chain had ever carried, so the hub's in_flight term summed the whole
    // bridge history (getbridgeinvariant read a permanent deficit on a healthy bridge)
    // and, once the chain had carried `limit` finalized legs, the ascending LIMIT never
    // reached a new lock at all: the bridge would have silently stopped on that chain.
    // A RETRACTED transfer (its source leg reorged) must NOT exclude the leg, or a lock
    // re-mined at the same action_index could never be re-signed.
    //
    // The mirror may be a SEPARATE connection (mirrorDb, a node following a remote hub
    // database), so the exclusion cannot always be one join. Same connection: NOT EXISTS
    // inside the statement, so the LIMIT counts only rows still in flight. Separate
    // mirror: local legs are walked in fixed-size keyset pages and checked against the
    // mirror until `limit` in-flight rows are collected. A later retraction is therefore
    // visible even when the same source leg is also held as finalized. Both
    // paths return the same rows, order and LIMIT semantics. The mirror is read through
    // doQueryStrict: doQuery collapses a query error into [], which here would read as
    // "nothing finalized" and quietly feed the whole history again.
    async getPendingBridgeTransfers(limit){
        let coin   = this.config['COIN'];
        let mirror = this.mirrorDb();
        if(mirror === this){
            return await this.doQuery(
                this.pendingBridgeTransfersSql(
                    `AND NOT EXISTS (
                    SELECT 1 FROM bridge_transfers bt
                    WHERE bt.src_chain=? AND bt.src_action_index=x.action_index AND bt.status<>'retracted')`),
                [coin, limit]);
        }
        let cap    = Number(limit);
        let out    = [];
        let cursor = -1;   // keyset: every page reads x.action_index > cursor
        while(out.length < cap){
            let page = await this.doQuery(this.pendingBridgeTransfersSql('AND x.action_index > ?'),
                [cursor, SEPARATE_MIRROR_SCAN_PAGE_SIZE]);
            if(page.length === 0) break;
            let ids  = page.map(r => r.action_index);
            let held = await mirror.doQueryStrict(
                `SELECT src_action_index FROM bridge_transfers
                 WHERE src_chain=? AND status<>'retracted' AND src_action_index IN (${ids.map(() => '?').join(',')})`,
                [coin].concat(ids));
            // Compared as strings: the two handles may hand BIGINT columns back as number
            // or as bigint depending on their own driver options.
            let heldSet = new Set(held.map(r => String(r.src_action_index)));
            for(let row of page){
                if(heldSet.has(String(row.action_index))) continue;
                out.push(row);
                if(out.length >= cap) break;
            }
            if(page.length < SEPARATE_MIRROR_SCAN_PAGE_SIZE) break;
            cursor = page[page.length - 1].action_index;
        }
        return out;
    },

    // Single bridge_transfers mirror row by transfer_id: the targeted re-verification a
    // hub follower runs before co-signing a leader's proposed row (field-for-field,
    // against its OWN view of the mirror), the getcrosschaincall precedent. Read through
    // the mirror handle: on a node whose hub copy lives in a separate database the
    // ledger connection holds no bridge_transfers rows at all.
    async getBridgeTransferById(transfer_id){
        let rows = await this.mirrorDb().doQueryStrict(
            `SELECT
                transfer_id, snapshot_block, network, src_chain, src_action_index, src_address,
                dest_chain, dest_address, tick, decimals, amount, effective_time, finalizing_view,
                status, push_generation, btc_chain_id
             FROM
                bridge_transfers
             WHERE
                transfer_id=?
             LIMIT 1`,
            [transfer_id]);
        return (rows.length > 0) ? rows[0] : null;
    },

    // Applied XPOLICY snapshot metadata for a tick on THIS chain (getappliedpolicy RPC,
    // token-bridge-policy spec section 6, D25): the highest policy_seq this chain has
    // already MATERIALIZED. bridge_settlements is local while policy_snapshots may live
    // on a separate mirror connection, so the read first collects the locally applied ids
    // for this native tick and then resolves their signed metadata through mirrorDb(). No
    // row means no snapshot has applied here yet, which is not an error: a bridged copy can
    // exist before its first snapshot lands (the in-leg barrier gates on it, the read does
    // not).
    async getAppliedPolicySnapshot(origin, tick, blockIndex){
        // Reject text these utf8mb3 columns cannot contain before binding it.
        if(!fitsUtf8mb3(String(tick)) || !fitsUtf8mb3(String(origin))) return null;
        let blockClause = (blockIndex === undefined) ? '' : ' AND bs.block_index <= ?';
        let localArgs = [String(tick)];
        if(blockIndex !== undefined) localArgs.push(blockIndex);
        let applied = await this.doQuery(
            `SELECT bs.transfer_id
             FROM bridge_settlements bs
             WHERE bs.kind='policy' AND bs.tick=?${blockClause}`,
            localArgs);
        if(applied.length === 0) return null;

        // Strict: this read gates bridge in-legs, and a swallowed hub fault would defer them
        // on this node alone.
        let ids  = applied.map(row => row.transfer_id);
        let rows = await this.mirrorDb().doQueryStrict(
            `SELECT policy_seq, origin_block, policy_hash
             FROM policy_snapshots
             WHERE network = ? AND origin_chain = ? AND tick = ?
               AND snapshot_id IN (${ids.map(() => '?').join(',')})
             ORDER BY policy_seq DESC
             LIMIT 1`,
            [this.config['NETWORK'], String(origin), String(tick)].concat(ids));
        return (rows.length > 0) ? rows[0] : null;
    },

};
