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
 * XChain Indexer - Database mixin part: capability stake proofs
 *
 * Read-only proofs from the BTC capability-stakes subtree committed at an
 * exact block height.
 *
 ********************************************************************/

'use strict';

const M = require('../../consensus/merkle.js');
const stateCommitment = require('../../state_commitment/index.js');
const { subRootsOf } = require('../credits/bridge_reads.js');

const PUBKEY_RE = /^[0-9a-fA-F]{64}$/;
const MAX_PUBKEYS = 256;
// Heights one getCapabilityStakeProofs call may name, and distinct stakes roots it proves.
// A height past the root cap answers DEFERRED, so one call never costs more than
// MAX_PROOF_ROOTS single proofs however the stakes moved inside the range.
const MAX_PROOF_BLOCKS = 32;
const MAX_PROOF_ROOTS = 4;

function badParams(db, capability, blockIndex, pubkeys){
    let caps = db.config['STAKING'] && db.config['STAKING']['CAPABILITIES'];
    return typeof capability !== 'string' || !caps
        || !Object.prototype.hasOwnProperty.call(caps, capability)
        || !Number.isSafeInteger(blockIndex) || blockIndex < 0
        || !Array.isArray(pubkeys) || pubkeys.length > MAX_PUBKEYS
        || pubkeys.some(pubkey => typeof pubkey !== 'string' || !PUBKEY_RE.test(pubkey));
}

function memberLeaf(row){
    return M.toHex(M.stakeMemberLeaf(String(row.source), String(row.weight)));
}

function committedRow(rows, pubkey, leafValue){
    if(leafValue === null) return null;
    for(const row of rows){
        if(String(row.pubkey).toLowerCase() === pubkey && memberLeaf(row) === leafValue)
            return { source: String(row.source), weight: String(row.weight) };
    }
    return undefined;
}

function stakeTotal(rows){
    const sources = new Map();
    for(const row of rows){
        const source = String(row.source);
        if(!sources.has(source)) sources.set(source, String(row.weight));
    }
    return M.sumCanonicalAmounts(Array.from(sources.values()));
}

// Distinct safe heights, at least one and at most MAX_PROOF_BLOCKS, or null.
function proofBlocks(blockIndexes){
    if(!Array.isArray(blockIndexes) || blockIndexes.length < 1 ||
       blockIndexes.length > MAX_PROOF_BLOCKS) return null;
    if(blockIndexes.some(block => !Number.isSafeInteger(block) || block < 0)) return null;
    return new Set(blockIndexes).size === blockIndexes.length ? blockIndexes : null;
}

// The member and total proofs for one stakes root, the members and total sections of
// getCapabilityStakeProof's answer. Every node level is one read for all keys together
// (proveMany). Null when a present leaf has no matching stake row, as there.
async function proveAtRoot(db, capability, height, stakesRoot, pubkeys){
    const rows = await db.getStakeWeightsByCapability(capability, height);
    const smt = new stateCommitment.PersistentSMT(new stateCommitment.DbNodeStore(db));
    const wanted = pubkeys.map(pubkey => pubkey.toLowerCase());
    const keys = wanted.map(pubkey => M.stakeKey(pubkey, capability))
        .concat([M.stakeKey(M.STAKE_TOTAL_PUBKEY, capability)]);
    const proofs = await smt.proveMany(stakesRoot, keys);
    const members = [];
    for(let i = 0; i < wanted.length; i++){
        const committed = committedRow(rows, wanted[i], proofs[i].leaf_value);
        if(committed === undefined) return null;
        members.push({
            pubkey: wanted[i],
            leaf_value: proofs[i].leaf_value,
            siblings: proofs[i].siblings,
            committed
        });
    }
    let total = stakeTotal(rows);
    let totalProof = null;
    const totalLeaf = proofs[wanted.length].leaf_value;
    if(M.canonicalAmount(total) !== M.canonicalAmount('0')){
        if(totalLeaf !== M.toHex(M.stakeTotalLeaf(total))) return null;
        totalProof = { siblings: proofs[wanted.length].siblings };
    } else {
        if(totalLeaf !== null) return null;
        total = null;
    }
    return { members, total, total_proof: totalProof };
}

module.exports = {

    async getCapabilityStakeProof(capability, block_index, pubkeys){
        if(String(this.config['COIN']).toUpperCase() !== 'BTC')
            return { error: 'STAKES_BTC_ONLY' };

        if(block_index === null || block_index === undefined
                || badParams(this, capability, block_index, pubkeys))
            return { error: 'BAD_PARAMS' };
        let height = block_index;

        let rootRows = await this.doQueryStrict(
            `SELECT balances_root, stakes_root, contract_state_root
             FROM state_tree_roots WHERE chain=? AND network=? AND block_index=? LIMIT 1`,
            [this.config['COIN'], this.config['NETWORK'], height]);
        if(!rootRows.length) return { error: 'NO_STATE_TREE' };

        let rootRow = rootRows[0];
        let rows = await this.getStakeWeightsByCapability(capability, height);
        let smt = new stateCommitment.PersistentSMT(new stateCommitment.DbNodeStore(this));
        let members = [];

        for(const requested of pubkeys){
            let pubkey = requested.toLowerCase();
            let proof = await smt.prove(rootRow.stakes_root, M.stakeKey(pubkey, capability));
            let committed = committedRow(rows, pubkey, proof.leaf_value);
            if(committed === undefined) return null;
            members.push({
                pubkey,
                leaf_value: proof.leaf_value,
                siblings: proof.siblings,
                committed
            });
        }

        let total = stakeTotal(rows);
        let totalProof = null;
        let proof = await smt.prove(
            rootRow.stakes_root, M.stakeKey(M.STAKE_TOTAL_PUBKEY, capability));
        if(M.canonicalAmount(total) !== M.canonicalAmount('0')){
            if(proof.leaf_value !== M.toHex(M.stakeTotalLeaf(total))) return null;
            totalProof = { siblings: proof.siblings };
        } else {
            if(proof.leaf_value !== null) return null;
            total = null;
        }

        return {
            chain: this.config['COIN'],
            network: this.config['NETWORK'],
            block_index: height,
            sub_roots: subRootsOf(this, rootRow),
            members,
            total,
            total_proof: totalProof
        };
    },

    // getCapabilityStakeProof for many heights in one call. Heights that share a stakes
    // root share one proof group, so the cost is one roots read plus one group per
    // distinct root, not one proof per height. Each height answers its own sub_roots and
    // the index of its group (null when that root proves nothing), or NO_STATE_TREE, or
    // DEFERRED once MAX_PROOF_ROOTS roots are proven. Joining a height's sub_roots with
    // its group gives getCapabilityStakeProof's answer at that height.
    async getCapabilityStakeProofs(capability, block_indexes, pubkeys){
        if(String(this.config['COIN']).toUpperCase() !== 'BTC')
            return { error: 'STAKES_BTC_ONLY' };
        const heights = proofBlocks(block_indexes);
        if(heights === null || badParams(this, capability, heights[0], pubkeys))
            return { error: 'BAD_PARAMS' };

        const rootRows = await this.doQueryStrict(
            `SELECT block_index, balances_root, stakes_root, contract_state_root
             FROM state_tree_roots WHERE chain=? AND network=? AND block_index IN (` +
             heights.map(() => '?').join(', ') + ')',
            [this.config['COIN'], this.config['NETWORK'], ...heights]);
        const byHeight = new Map(rootRows.map(row => [Number(row.block_index), row]));

        const groups = [];
        const groupOf = new Map();
        const blocks = [];
        for(const height of heights){
            const rootRow = byHeight.get(height);
            if(!rootRow){ blocks.push({ block_index: height, error: 'NO_STATE_TREE' }); continue; }
            let group = groupOf.get(rootRow.stakes_root);
            if(group === undefined){
                if(groups.length >= MAX_PROOF_ROOTS){
                    blocks.push({ block_index: height, error: 'DEFERRED' });
                    continue;
                }
                group = groups.length;
                groups.push(await proveAtRoot(this, capability, height, rootRow.stakes_root, pubkeys));
                groupOf.set(rootRow.stakes_root, group);
            }
            blocks.push({
                block_index: height,
                sub_roots: subRootsOf(this, rootRow),
                group: groups[group] === null ? null : group
            });
        }
        return {
            chain: this.config['COIN'],
            network: this.config['NETWORK'],
            capability,
            groups,
            blocks
        };
    },

};
