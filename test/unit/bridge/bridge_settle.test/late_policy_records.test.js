// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const { BLOCK, ROW, server, book, cover } = require('./helpers/late_policy_records.js');

describe('bridge settlement: late native policy records @regression @tier1', function () {
    it('books identical bytes at the due block when one mirror delivers late', async function () {
        const timely = server(), late = server();
        timely.local.rows = [{ ...ROW }];
        cover(timely, BLOCK + 1);
        assert.strictEqual(await book(timely, BLOCK), true);
        assert.strictEqual(await book(late, BLOCK), false);
        assert.deepStrictEqual(late.local.actions, []);
        late.local.rows = [{ ...ROW }];
        cover(late, BLOCK + 1);
        assert.strictEqual(await book(late, BLOCK), true);
        await book(timely, BLOCK + 1);
        await book(late, BLOCK + 1);
        assert.strictEqual(JSON.stringify(late.local), JSON.stringify(timely.local));
        assert.strictEqual(late.local.records[0][3], BLOCK);
    });

    it('keeps every on-time booked action and refusal byte-identical', async function () {
        const baseline = server(), guarded = server();
        for (let offset = 0; offset < 4; offset++) {
            const row = { ...ROW, snapshot_id: String(offset).repeat(64), admit_block_btc: BLOCK + offset };
            baseline.local.rows.push(row);
            guarded.local.rows.push({ ...row });
            cover(guarded, BLOCK + offset);
            await book(baseline, BLOCK + offset, false);
            assert.strictEqual(await book(guarded, BLOCK + offset), true);
            assert.strictEqual(JSON.stringify(guarded.local), JSON.stringify(baseline.local));
        }
    });

    it('releases the pending waiter when late rows and certified heights arrive', async function () {
        const node = server();
        const waiting = node.sync.waitForPolicySync(1000, 1000, BLOCK);
        assert.strictEqual(node.sync._policyWaiters.length, 1);
        node.local.rows = [{ ...ROW }];
        cover(node, BLOCK);
        await waiting;
        assert.strictEqual(node.sync._policyWaiters.length, 0);
        assert.strictEqual(await book(node, BLOCK), true);
        assert.strictEqual(node.local.records[0][3], BLOCK);
    });
});

describe('bridge settlement: policy coverage recovery @regression @tier1', function () {
    it('releases a rowless table as heights rise without inventing a record', async function () {
        const node = server();
        assert.strictEqual(await book(node, BLOCK), false);
        for (let offset = 0; offset < 4; offset++) {
            cover(node, BLOCK + offset);
            assert.strictEqual(await book(node, BLOCK + offset), true);
        }
        assert.deepStrictEqual(node.local, { rows: [], actions: [], records: [] });
    });

    it('closes on a lowered height mark and reopens only after coverage returns', async function () {
        const node = server();
        cover(node, BLOCK);
        assert.strictEqual(node.sync.policySyncSatisfied(1000, BLOCK), true);
        cover(node, BLOCK - 1);
        assert.strictEqual(await book(node, BLOCK), false);
        cover(node, BLOCK);
        assert.strictEqual(await book(node, BLOCK), true);
    });

    it('restarts in a wait without booking the block or trusting the prior drain', async function () {
        const before = server();
        assert.strictEqual(await book(before, BLOCK), false);
        const after = server(before.local);
        after.sync._bootstrapDrained = false;
        after.local.rows = [{ ...ROW }];
        cover(after, BLOCK);
        assert.strictEqual(await book(after, BLOCK), false);
        after.sync._bootstrapDrained = true;
        assert.strictEqual(await book(after, BLOCK), true);
        assert.strictEqual(after.local.records.length, 1);
        assert.strictEqual(after.local.records[0][3], BLOCK);
    });

    it('books several records due together in the same deterministic order', async function () {
        const baseline = server(), late = server();
        const rows = [3, 1, 2].map(seq => ({ ...ROW, policy_seq: seq,
            snapshot_id: String(seq).repeat(64) }));
        baseline.local.rows = rows;
        await book(baseline, BLOCK, false);
        assert.strictEqual(await book(late, BLOCK), false);
        late.local.rows = rows.slice().reverse();
        cover(late, BLOCK);
        assert.strictEqual(await book(late, BLOCK), true);
        assert.strictEqual(late.local.records.length, 3);
        assert.ok(late.local.records.every(row => row[3] === BLOCK));
        assert.strictEqual(JSON.stringify(late.local.actions), JSON.stringify(baseline.local.actions));
        assert.strictEqual(JSON.stringify(late.local.records), JSON.stringify(baseline.local.records));
    });
});
