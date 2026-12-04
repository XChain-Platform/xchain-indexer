// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// An in-memory chain for the ATTEST mirror applier pass. It serves the reads both the prefix
// pass and the lap scan make, with the SQL's own predicates (pending, deadline_block >= B,
// ORDER BY block_index, action_index, keyset, LIMIT), keeps the lap position on per-block
// rows the way createBlock does, runs the deadline sweep after the pass, and snapshots its
// state so a case can roll back to a height and replay.

'use strict';

const crypto = require('crypto');
const { mirrorRow, requestRow, EFFECTIVE_T } = require(
    '../../../actions/attest/attest_response_applier.test/helpers/rows.js');

function hashOf(tag) {
    return crypto.createHash('sha256').update(String(tag)).digest('hex');
}

function byKey(a, b) {
    return (a.block_index - b.block_index) || (a.action_index - b.action_index);
}

class LapWorld {
    // holdInert: whether this node's hub holds the inert rows (a valid row is always held).
    constructor({ holdInert = true, network = 'regtest' } = {}) {
        this.holdInert = holdInert;
        this.network = network;
        this.requests = [];
        this.mirror = new Map();
        this.readyAt = new Map();
        this.valid = new Set();
        this.blocks = new Map();
        this.staged = null;
        this.nextAction = 1;
        this.binds = new Map();
        this.dispatches = [];
        this.lapHistory = [];
    }

    // kind: 'valid' binds once readable, 'inert' has a row that never verifies, 'none' has no row.
    add({ id, block, deadline, kind = 'valid', readyAt = block, relay = false }) {
        let row = requestRow(Object.assign({ request_id: id, version: 0, block_index: block,
            action_index: this.nextAction++, deadline_block: deadline }, relay ? {
            contract_index: null, callback_method: null, callback_params_json: null,
            fee_payer: null, origin_chain: 'DOGE', origin_action_index: this.nextAction } : {}));
        this.requests.push(row);
        if (kind !== 'none') {
            this.mirror.set(id, mirrorRow({ request_id: id, response_hash: hashOf('resp:' + id) }));
            this.readyAt.set(id, readyAt);
        }
        if (kind === 'valid') this.valid.add(id);
        return row;
    }

    pending(blockIndex) {
        return this.requests.filter(r => r.request_status === 'pending' && r.deadline_block >= blockIndex);
    }

    db() {
        const world = this;
        return {
            config: { COIN: 'BTC', NETWORK: world.network },
            async getAttestationMirrorLapCursor(b) {
                let lap = world.blocks.get(b - 1);
                return lap ? JSON.parse(JSON.stringify(lap)) : null;
            },
            stageAttestationMirrorLapCursor(b, lap) { world.staged = { block_index: b, lap }; },
            async countAttestationRequestsAwaitingMirrorResponse(b) { return world.pending(b).length; },
            async getAttestationRequestsAwaitingMirrorResponse(b, limit, after) {
                let rows = world.pending(b).sort(byKey);
                if (after) rows = rows.filter(r => byKey(r, after) > 0);
                return (limit === undefined || limit === null) ? rows : rows.slice(0, Number(limit));
            },
            async getMirroredAttestationResponses(net, ids, t, b) {
                return ids.filter(id => world.mirror.has(id) && world.readyAt.get(id) <= b &&
                                        (world.holdInert || world.valid.has(id)))
                          .map(id => world.mirror.get(id));
            },
        };
    }

    actions() {
        const world = this;
        return {
            async processAction(name, params, data) {
                let id = data['REQUEST_ID'];
                world.dispatches.push({ block: data['BLOCK_INDEX'], id });
                if (!world.valid.has(id)) return;
                data['STATUS'] = 'valid';
                data['MIRROR_REQUEST'].request_status = 'fulfilled';
                world.binds.set(id, data['BLOCK_INDEX']);
            },
        };
    }

    // createBlock's write: the lap staged for THIS block lands on its row, anything else never.
    commit(blockIndex) {
        let staged = this.staged;
        this.staged = null;
        let lap = (staged && staged.block_index === blockIndex) ? staged.lap : null;
        if (lap) this.blocks.set(blockIndex, lap); else this.blocks.delete(blockIndex);
        this.lapHistory.push({ block: blockIndex, lap: lap ? JSON.stringify(lap) : null });
    }

    // The deadline sweep, which runs after the pass in the same block (deadline_block < B).
    sweep(blockIndex) {
        for (let r of this.requests)
            if (r.request_status === 'pending' && r.deadline_block < blockIndex) r.request_status = 'expired';
    }

    async block(util, blockIndex) {
        await util.processAttestationResponses(this.actions(), this.db(), blockIndex, EFFECTIVE_T);
        this.commit(blockIndex);
        this.sweep(blockIndex);
    }

    snapshot() {
        return {
            statuses: this.requests.map(r => r.request_status),
            count: this.requests.length,
            nextAction: this.nextAction,
            blocks: new Map(this.blocks),
            binds: new Map(this.binds),
            dispatches: this.dispatches.length,
            lapHistory: this.lapHistory.length,
        };
    }

    // Roll back to a snapshot: rows admitted after it go, statuses and block rows rewind.
    restore(snap) {
        this.requests.length = snap.count;
        this.requests.forEach((r, i) => { r.request_status = snap.statuses[i]; });
        this.nextAction = snap.nextAction;
        this.blocks = new Map(snap.blocks);
        this.binds = new Map(snap.binds);
        this.dispatches.length = snap.dispatches;
        this.lapHistory.length = snap.lapHistory;
        this.staged = null;
    }

    bindsPerBlock() {
        let counts = new Map();
        for (let b of this.binds.values()) counts.set(b, (counts.get(b) || 0) + 1);
        return counts;
    }
}

module.exports = { LapWorld, hashOf };
