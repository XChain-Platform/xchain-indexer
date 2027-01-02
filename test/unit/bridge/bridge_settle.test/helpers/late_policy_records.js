// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const createPass = require('../../../../../src/consensus/bridge_settle/pass.js');
const createPolicy = require('../../../../../src/consensus/bridge_settle/policy.js');
const createCanonicals = require('../../../../../src/consensus/bridge_settle/canonicals.js');
const admission = require('../../../../../src/consensus/gates/mirror_admission_gate.js');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { consumerTargetHeight } = require('../../../../../src/consensus/gates/mirror_admission_margin_gate.js');

const BLOCK = 1000000;
const ROW = {
    snapshot_id: 'c'.repeat(64), snapshot_block: 1, origin_chain: 'BTC',
    tick: 'TOKEN', policy_seq: 1, network: 'mainnet', status: 'finalized',
    effective_time: 1000, admit_block_btc: BLOCK
};

// Keep settlement state across a simulated client restart without opening a DB.
function server(local = { rows: [], actions: [], records: [] }) {
    const db = {
        mirrorDb: () => ({
            getFinalizedPolicySnapshots: async (network, bind) => local.rows.filter(row =>
                row.network === network && (row.admit_block_btc == null
                    ? row.effective_time <= bind.args[0] : row.admit_block_btc <= bind.args[1])),
            getFinalizedBridgeTransfersForChain: async () => []
        }),
        getRecordedPolicySettlementIds: async () => [],
        getRecordedPolicyRefusalIds: async () => local.records.map(row => ({ transfer_id: row[1] })),
        createActionIndex: async data => { local.actions.push(data); return 100 + local.actions.length; },
        recordBridgeSettlement: async (...args) => local.records.push(args)
    };
    const pass = createPass({
        canonicals: createCanonicals({ ah: admission }), transfer: {},
        policy: createPolicy({ canonicals: {}, quorum: {}, refusalLog: {} })
    });
    const sync = new HubDbSync({ doQuery: async () => [] },
        { coin: 'BTC', network: 'mainnet', hubUrl: 'enabled' });
    sync.policyBootstrapped = true;
    sync._bootstrapDrained = true;
    sync.heightWatermarks = { policy_snapshots: { BTC: 0 } };
    const ctx = { coin: 'BTC', network: 'mainnet', indexerDb: db };
    return { local, sync, pass, ctx };
}

async function book(node, height, covered = true) {
    node.ctx.blockIndex = height;
    node.ctx.blockTime = 1000 + height - BLOCK;
    if (covered && !node.sync.policySyncSatisfied(node.ctx.blockTime, height)) return false;
    await node.pass.processBridgeSettlePass(node.ctx);
    return true;
}

function cover(node, height) {
    node.sync.noteHeights({ policy_snapshots: {
        BTC: consumerTargetHeight('policy_snapshots', 'BTC', 'mainnet', height)
    } });
}

module.exports = { BLOCK, ROW, server, book, cover };
