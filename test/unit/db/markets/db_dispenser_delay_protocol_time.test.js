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
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const dispensers = require('../../../../src/db/dispensers/index.js');
const blockReadsMixin = require('../../../../src/db/database/block_reads.js');
const timeWindowsMixin = require('../../../../src/db/blocks/time_windows.js');
const { exactU64 } = require('../../../../src/db/database/exact_u64.js');

function dbFor(rows, overrides = {}) {
    return Object.assign({
        config: {
            NETWORK: 'regtest',
            COIN: 'BTC',
            DISPENSER_LIST_DELAY: 100,
            DISPENSER_CLOSE_DELAY: 100,
        },
        util: {
            bcgt: (a, b) => Number(a) > Number(b),
            bcadd: (a, b) => String(Number(a) + Number(b)),
            isNull: value => value === null || value === undefined,
            isNumeric: value => value !== null && value !== '' && !isNaN(Number(value)),
        },
        doQuery: sinon.stub().resolves(rows),
        protocolTimeForStoredBlock: sinon.stub().callsFake(async index => index === 7 ? 500 : null),
        protocolTimesForStoredBlocks: sinon.stub().callsFake(async indexes => new Map(
            indexes.filter(index => Number(index) === 7).map(index => [Number(index), 500]))),
    }, overrides);
}

async function legacyEditResult(db, rows, blockTime, useProtocolTime) {
    const edit = { expiration: false, allow_list: false, block_list: false };
    for (const row of rows) {
        if (!db.util.isNull(row.expiration) && db.util.isNumeric(row.expiration))
            edit.expiration = exactU64(row.expiration);
        let delayStart = row.block_time;
        if (useProtocolTime) {
            const resolved = await db.protocolTimeForStoredBlock(row.block_index);
            delayStart = db.util.isNull(resolved) ? false : resolved;
        }
        const active = delayStart !== false && db.util.bcgt(
            blockTime, db.util.bcadd(delayStart, db.config.DISPENSER_LIST_DELAY, 0));
        if (!active) continue;
        if (!db.util.isNull(row.allow_list) && db.util.isNumeric(row.allow_list))
            edit.allow_list = exactU64(row.allow_list);
        if (!db.util.isNull(row.block_list) && db.util.isNumeric(row.block_list))
            edit.block_list = exactU64(row.block_list);
    }
    return edit;
}

describe('dispenser delay protocol-time gate @regression @tier1', function () {

    afterEach(() => sinon.restore());

    it('uses the edit block protocol time for a gated list delay', async function () {
        const db = dbFor([{ expiration: null, allow_list: 5, block_list: null,
            block_time: 1000, block_index: 7 }]);

        const edit = await dispensers.getDispenserEdits.call(db, 1, 700, 20);

        assert.strictEqual(edit.allow_list, 5);
        sinon.assert.calledOnceWithExactly(
            db.protocolTimesForStoredBlocks, [7], { strict: true });
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
        assert.match(db.doQuery.firstCall.args[0], /b1\.block_index/);
    });

    it('keeps the raw edit timestamp when no current block context exists', async function () {
        const db = dbFor([{ expiration: null, allow_list: 5, block_list: null,
            block_time: 1000, block_index: 7 }]);

        const edit = await dispensers.getDispenserEdits.call(db, 1, 700);

        assert.strictEqual(edit.allow_list, false);
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
        sinon.assert.notCalled(db.protocolTimesForStoredBlocks);

        const nullStampDb = dbFor([{ expiration: null, allow_list: 9, block_list: null,
            block_time: null, block_index: 8 }]);
        const nullStampEdit = await dispensers.getDispenserEdits.call(nullStampDb, 1, 700);

        assert.strictEqual(nullStampEdit.allow_list, 9);
        sinon.assert.notCalled(nullStampDb.protocolTimeForStoredBlock);
        sinon.assert.notCalled(nullStampDb.protocolTimesForStoredBlocks);
    });

    it('uses the database processing height when the caller omits the current height', async function () {
        const db = dbFor([{ expiration: null, allow_list: 5, block_list: null,
            block_time: 1000, block_index: 7 }], { blockIndex: 20 });

        const edit = await dispensers.getDispenserEdits.call(db, 1, 700);

        assert.strictEqual(edit.allow_list, 5);
        sinon.assert.calledOnceWithExactly(
            db.protocolTimesForStoredBlocks, [7], { strict: true });
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
    });

    it('uses the cancellation block protocol time for a gated close delay', async function () {
        const db = dbFor([{ action_index: 9, block_time: 1000, block_index: 7 }]);

        const cancels = await dispensers.findCancelledDispensers.call(db, 700, 20);

        assert.deepStrictEqual(cancels, [9]);
        sinon.assert.calledOnceWithExactly(db.protocolTimeForStoredBlock, 7);
        assert.match(db.doQuery.firstCall.args[0], /b1\.block_index/);
    });

    it('keeps the raw cancellation timestamp when no current block context exists', async function () {
        const db = dbFor([{ action_index: 9, block_time: 1000, block_index: 7 }]);

        assert.deepStrictEqual(await dispensers.findCancelledDispensers.call(db, 700), []);
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
    });

    it('does not mature a list delay when the gated stored block cannot be resolved', async function () {
        const db = dbFor([{ expiration: null, allow_list: 5, block_list: null,
            block_time: 1000, block_index: 8 }]);

        const edit = await dispensers.getDispenserEdits.call(db, 1, 10000, 20);

        assert.strictEqual(edit.allow_list, false);
        sinon.assert.calledOnceWithExactly(
            db.protocolTimesForStoredBlocks, [8], { strict: true });
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
    });

    it('batches historical list edit heights and skips expiration-only rows', async function () {
        const rows = Array.from({ length: 1000 }, (_, index) => ({
            expiration: null, allow_list: index, block_list: null,
            block_time: 1000, block_index: index + 1
        }));
        rows.push({ expiration: null, allow_list: null, block_list: 77,
            block_time: 1000, block_index: 1 });
        rows.push({ expiration: null, allow_list: 123, block_list: null,
            block_time: 1, block_index: 1500 });
        rows.push({ expiration: 55, allow_list: null, block_list: null,
            block_time: 1000, block_index: 2000 });
        const clockQueries = sinon.stub().callsFake(async (query, params) =>
            params.filter((value, index) => index % 3 === 0 && Number(value) !== 1500)
                .map(value => ({ requested_block_index: value,
                    block_index: value, block_time: 500 })));
        const times = sinon.spy(blockReadsMixin.protocolTimesForStoredBlocks);
        const windows = sinon.spy(timeWindowsMixin.getStoredBlockTimeWindows);
        const db = dbFor(rows, { protocolTimesForStoredBlocks: times,
            getStoredBlockTimeWindows: windows, doQueryStrict: clockQueries });
        const legacyDb = dbFor(rows, {
            protocolTimeForStoredBlock: sinon.stub().callsFake(
                async index => Number(index) === 1500 ? null : 500)
        });

        const edit = await dispensers.getDispenserEdits.call(db, 1, 700, 20);
        const legacyEdit = await legacyEditResult(legacyDb, rows, 700, true);

        assert.deepStrictEqual(edit, legacyEdit);
        assert.strictEqual(edit.expiration, 55);
        assert.strictEqual(edit.allow_list, 999);
        assert.strictEqual(edit.block_list, 77);
        sinon.assert.calledOnce(times);
        assert.strictEqual(times.firstCall.args[0].length, 1002);
        assert.deepStrictEqual(times.firstCall.args[1], { strict: true });
        assert.ok(!times.firstCall.args[0].includes(2000));
        assert.strictEqual(clockQueries.callCount, 6);
        assert.deepStrictEqual(clockQueries.getCalls().map(call => call.args[1].length),
            [600, 600, 600, 600, 600, 3]);
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
    });

    it('does not mature a close delay when the gated stored block cannot be resolved', async function () {
        const db = dbFor([{ action_index: 9, block_time: 1000, block_index: 8 }]);

        assert.deepStrictEqual(await dispensers.findCancelledDispensers.call(db, 10000, 20), []);
        sinon.assert.calledOnceWithExactly(db.protocolTimeForStoredBlock, 8);
    });

    it('getDispenserInfo hands its caller\'s height to the list-delay gate', async function () {
        const db = dbFor([{ action_index: 1, give_amount: '1', allow_list: 0, block_list: 0 }], {
            getDispenserEdits: sinon.stub().resolves({ expiration: false, allow_list: false, block_list: false }),
            getDispenserAmountRemaining: sinon.stub().resolves('1'),
        });

        await dispensers.getDispenserInfo.call(db, 'BTC', 1, 700, 20);
        sinon.assert.calledOnceWithExactly(db.getDispenserEdits, 1, 700, 20);

        await dispensers.getDispenserInfo.call(db, 'BTC', 1, 700);
        sinon.assert.calledWithExactly(db.getDispenserEdits.secondCall, 1, 700, undefined);
    });

    it('leaves mainnet on raw timestamps while the height gate is unarmed', async function () {
        const db = dbFor([{ action_index: 9, block_time: 1000, block_index: 7 }]);
        db.config.NETWORK = 'mainnet';

        assert.deepStrictEqual(await dispensers.findCancelledDispensers.call(db, 700, 20), []);
        sinon.assert.notCalled(db.protocolTimeForStoredBlock);
    });
});
