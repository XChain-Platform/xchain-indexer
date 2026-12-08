/*********************************************************************
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { DatabaseSync } = require('node:sqlite');
const gates = require('../../../../src/consensus/gate_registry');
const { mirrorUpsertSql } = require('../../../../src/hub/hub_db_sync/row_upserts.js');
const rowApply = require('../../../../src/hub/hub_db_sync/row_apply.js');
const bridge = require('../../../../src/consensus/bridge_settle.js');
const fixture = require('../../../fixtures/bridge_revive_admission.json');
const KEY = 'bridge_revive_admission.BRIDGE_REVIVE_ADMISSION_ACTIVATION';
// A BTC snapshot at or above each armed network's activation height.
const ARMED_SNAPSHOT = { mainnet: 981500, regtest: fixture.row.snapshot_block };

function sqliteSql(sql) {
    return sql.replace(' ON DUPLICATE KEY UPDATE ', ' ON CONFLICT(transfer_id) DO UPDATE SET ')
        .replace(/VALUES\(`?(\w+)`?\)/g, 'excluded.$1')
        .replace(/\bIF\(/g, 'iif(').replace(/\bGREATEST\(/g, 'max(');
}

function mirror(network, extra = {}) {
    const row = { ...fixture.row, ...extra };
    delete row.id;
    delete row.created_at;
    const cols = Object.keys(row);
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE bridge_transfers (' + cols.map(c => '`' + c + '` ' +
        (c === 'transfer_id' ? 'TEXT PRIMARY KEY' :
            (typeof row[c] === 'number' || c.startsWith('admit_block_') ? 'INTEGER' : 'TEXT'))).join(', ') + ')');
    const statements = [];
    const bindings = [];
    const ctx = {
        network,
        refuseForeignChainRow: () => false,
        refuseForeignNetworkRow: async () => false,
        localColumns: async () => new Set(cols),
        cachedColumnType: () => '',
        hubDb: { doQuery: async (sql, args) => {
            statements.push(sql);
            bindings.push(args);
            db.prepare(sqliteSql(sql)).run(...args);
            return { affectedRows: 1 };
        } },
    };
    return {
        db, row, statements, bindings,
        apply: incoming => rowApply.applyRow.call(ctx, 'bridge_transfers', incoming),
        read: () => ({ ...db.prepare('SELECT * FROM bridge_transfers').get() }),
        retract: () => db.exec("UPDATE bridge_transfers SET status = 'retracted'"),
    };
}

async function revive(m, overrides = {}) {
    await m.apply({ ...m.row, push_generation: 488 });
    m.retract();
    await m.apply({ ...m.row, admit_block_doge: fixture.revivedAdmission, ...overrides });
    return m.read();
}

function armTestnet(height = fixture.row.snapshot_block) {
    const activeAt = gates.activeAt;
    sinon.stub(gates, 'activeAt').callsFake((key, ...args) =>
        key === KEY ? args[0] === 'testnet' && args[1] === 'BTC' && args[2] != null && args[2] >= height
            : activeAt(key, ...args));
}

function replayContext() {
    return {
        coin: 'DOGE', network: 'testnet', blockIndex: fixture.revivedAdmission,
        blockTime: fixture.row.effective_time, config: { GAS: 'XCHAIN' },
        util: { isValidAmountFormat: () => true, bcgt: (a, b) => Number(a) > Number(b) },
        indexerDb: {
            isBridgeSettlementRecorded: sinon.stub().resolves(false),
            isBridgeSourceLegSettled: sinon.stub().resolves(false),
            getStakeWeightsByCapability: async () => fixture.validators.map(v => ({ ...v, source: v.pubkey })),
            getValidatorsByCapability: async () => fixture.validators,
        },
    };
}

describe('bridge revive admission mirror @regression @tier1', function () {
    const opened = [];
    function open(network, extra) {
        const m = mirror(network, extra);
        opened.push(m.db);
        return m;
    }
    afterEach(function () {
        sinon.restore();
        for (const db of opened.splice(0)) db.close();
        bridge.resetRefusalMemo();
    });

    for (const network of ['mainnet', 'regtest']) {
        it('stores every incoming admission column on a higher-generation revive on ' + network, async function () {
            const m = open(network, { snapshot_block: ARMED_SNAPSHOT[network],
                admit_block_btc: 100, admit_block_ltc: 200, admit_block_future: 300 });
            const stored = await revive(m, { admit_block_btc: null, admit_block_ltc: 201, admit_block_future: 301 });
            assert.strictEqual(stored.admit_block_doge, fixture.revivedAdmission);
            assert.strictEqual(stored.admit_block_btc, null);
            assert.strictEqual(stored.admit_block_ltc, 201);
            assert.strictEqual(stored.admit_block_future, 301);
            assert.strictEqual(stored.status, 'finalized');
            assert.strictEqual(stored.push_generation, 489);
            assert.match(m.statements[1], /, `push_generation` = GREATEST.*$/);
        });
    }

    it('keeps the complete legacy SQL and stored admission map on unarmed testnet', async function () {
        const m = open('testnet');
        const stored = await revive(m);
        assert.strictEqual(stored.admit_block_doge, fixture.row.admit_block_doge);
        const cols = Object.keys(m.row);
        const gate = "VALUES(`status`) = 'finalized' AND COALESCE(VALUES(`push_generation`), 0) > COALESCE(`push_generation`, 0)";
        const sets = ['validator_signatures', 'finalizing_view', 'effective_time', 'snapshot_block', 'btc_chain_id']
            .map(c => '`' + c + '` = IF(' + gate + ', VALUES(`' + c + '`), `' + c + '`)');
        sets.push("`status` = IF(" + gate + ", 'finalized', `status`)");
        sets.push('`push_generation` = GREATEST(COALESCE(`push_generation`, 0), COALESCE(VALUES(`push_generation`), 0))');
        const legacy = 'INSERT INTO bridge_transfers (' + cols.map(c => '`' + c + '`').join(', ') +
            ') VALUES (' + cols.map(() => '?').join(', ') + ') ON DUPLICATE KEY UPDATE ' + sets.join(', ');
        assert.strictEqual(m.statements[1], legacy);
        assert.deepStrictEqual(m.bindings[1], Object.values({ ...m.row, admit_block_doge: fixture.revivedAdmission }));
        assert.deepStrictEqual(stored, m.row);
    });

    it('preserves the admission map for equal, stale and non-finalized deliveries', async function () {
        const m = open('mainnet', { snapshot_block: ARMED_SNAPSHOT.mainnet });
        const stored = await revive(m);
        assert.strictEqual(stored.admit_block_doge, fixture.revivedAdmission);
        for (const [generation, status] of [[489, 'finalized'], [487, 'finalized'], [490, 'retracted']]) {
            await m.apply({ ...m.row, push_generation: generation, status, admit_block_doge: 1 });
            assert.strictEqual(m.read().admit_block_doge, stored.admit_block_doge);
        }
    });

    it('updates a missed-retraction finalized copy and leaves absent columns untouched', async function () {
        const m = open('regtest');
        await m.apply({ ...m.row, push_generation: 488 });
        const incoming = { ...m.row, admit_block_doge: fixture.revivedAdmission };
        delete incoming.admit_block_btc;
        await m.apply(incoming);
        assert.strictEqual(m.read().admit_block_doge, fixture.revivedAdmission);
        assert.strictEqual(m.read().admit_block_btc, null);
        assert.ok(!m.statements[1].includes('`admit_block_btc`'));
    });

    it('verifies the stored revived row with real quorum on the unrecorded replay path when armed', async function () {
        armTestnet();
        const stored = await revive(open('testnet'));
        const ctx = replayContext();
        let reachedProof = false;
        const proofBoundary = new Error('proof transport reached');
        ctx.fetchProof = async () => { reachedProof = true; throw proofBoundary; };
        await assert.rejects(bridge.applyBridgeTransfer(stored, ctx), error => error === proofBoundary);
        assert.strictEqual(reachedProof, true);
        assert.strictEqual(ctx.indexerDb.isBridgeSettlementRecorded.calledOnce, true);
        const quorum = await bridge.verifyQuorum(bridge.transferCanonical(stored), stored.validator_signatures,
            stored.snapshot_block, stored.network, ctx.indexerDb);
        assert.deepStrictEqual(quorum, { met: true, snapshotAbsent: false, valid: 4, total: 5 });
    });

    it('fails real replay quorum over the stored map while testnet remains unarmed', async function () {
        const stored = await revive(open('testnet'));
        const ctx = replayContext();
        const result = await bridge.applyBridgeTransfer(stored, ctx);
        assert.strictEqual(result.reason, bridge.SETTLE_REASON.QUORUM);
        const quorum = await bridge.verifyQuorum(bridge.transferCanonical(stored), stored.validator_signatures,
            stored.snapshot_block, stored.network, ctx.indexerDb);
        assert.deepStrictEqual(quorum, { met: false, snapshotAbsent: false, valid: 0, total: 5 });
    });

    for (const offset of [-1, 0, 1]) {
        it('reads the BTC snapshot gate at activation offset ' + offset, async function () {
            const activation = fixture.row.snapshot_block;
            armTestnet(activation);
            const m = open('testnet', { snapshot_block: activation + offset });
            const stored = await revive(m);
            assert.strictEqual(stored.admit_block_doge,
                offset < 0 ? fixture.row.admit_block_doge : fixture.revivedAdmission);
            assert.ok(gates.activeAt.calledWithExactly(KEY, 'testnet', 'BTC', activation + offset, null));
        });
    }

    for (const snapshot of [null, undefined]) {
        it('fails closed for a ' + snapshot + ' snapshot on mainnet', async function () {
            const m = open('mainnet');
            const incoming = { ...m.row, snapshot_block: snapshot };
            if (snapshot === undefined) delete incoming.snapshot_block;
            await m.apply({ ...m.row, push_generation: 488 });
            await m.apply({ ...incoming, admit_block_doge: fixture.revivedAdmission });
            assert.strictEqual(m.read().admit_block_doge, fixture.row.admit_block_doge);
        });
    }

    it('fails closed for an unspecified mirror network', function () {
        const cols = ['transfer_id', 'status', 'push_generation', 'admit_block_doge', 'snapshot_block'];
        for (const network of [undefined, null, '', 'TESTNET']) {
            const sql = mirrorUpsertSql('bridge_transfers', cols, '?, ?, ?, ?, ?', network, fixture.row.snapshot_block);
            assert.ok(!sql.split(' ON DUPLICATE KEY UPDATE ')[1].includes('`admit_block_doge`'));
        }
    });
});
