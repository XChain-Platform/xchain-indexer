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
 * Integration: cross-chain offers closed from a start height, whole blocks on
 * a real database. Offers opened before the height are still honoured, and are
 * refunded by a cancel, a sweep or an expiry; new ones are refused with nothing
 * locked; and a rollback across the height replays to the same state.
 ********************************************************************/

'use strict';

const assert = require('assert');
const { createDatabases, createDecoderSchema, decoderQuery, indexerQuery, indexerBQuery, indexerDbNameB,
        resetDecoderDb, resetIndexerDb, resetIndexerDbB, closeAll } = require('../../setup/db-connection');
const DecoderSeeder = require('../../setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('../../setup/indexer-launcher');
const { seedGas } = require('../../setup/gas-seeder');
const { readHashChain, assertHashChainsEqual, assertIndexerDbsEquivalent } = require('../../setup/equivalence');
const { assertStateInvariants } = require('../../setup/state-invariants');
const venue = require('../../setup/cross_chain_venue');
const { buildOrdersRpc } = require('../../../../src/api/rpc/orders.js');

const KEY    = 'cross_chain_offers_closed_activation.CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION';
const HEIGHT = 106;
const ADMIT  = 108;
const LAST   = 110;
const CLOSED = 'invalid: GET_COIN (cross-chain not enabled)';
const at     = (block) => 1700000000 + (block - 100) * 100;
const FAR    = at(100) + 86400 * 30;

// Each seller holds 1000 of its own token and offers 100. FARTICK lives on the other chain only.
const SELLERS = ['signed', 'cancelled', 'swept', 'expiring', 'swapcxl', 'lastorder', 'neworder', 'newswap', 'local',
    'sweepempty', 'cancelempty', 'expireempty', 'matchempty'];
const tick  = (name) => 'T' + name.toUpperCase();
const who   = (name) => venue.addressOf('seller ' + name);
const buyer = venue.addressOf('buyer'), sweepTo = venue.addressOf('sweep destination'), away = venue.addressOf('away');

const offer = (coin, kind, name, getCoin, expires = FAR, getTick = getCoin === coin ? 'WANTED' : 'FARTICK') => ({ source: who(name),
    data: `${kind}|0|${coin}|${tick(name)}|100||${getCoin}|${getTick}|50||${away}|${expires}|||open-${name}` });

function blocksFor(coin, other, index){
    return {
        100: SELLERS.map((name) => ({ source: who(name), data: `ISSUE|0|${tick(name)}|100000|10000|0|closed offers|1000` }))
            .concat([{ source: who('local'), data: 'ISSUE|0|WANTED|100000|10000|0|closed offers|1000' }]),
        101: [offer(coin, 'ORDER', 'signed', other), offer(coin, 'ORDER', 'cancelled', other), offer(coin, 'ORDER', 'swept', other),
              offer(coin, 'ORDER', 'expiring', other, at(108) - 1), offer(coin, 'SWAP', 'swapcxl', other),
              offer(coin, 'SWAP', 'sweepempty', other, FAR, ''), offer(coin, 'SWAP', 'cancelempty', other, FAR, ''),
              offer(coin, 'SWAP', 'expireempty', other, at(108) - 1, ''), offer(coin, 'SWAP', 'matchempty', other, FAR, '')],
        [HEIGHT - 1]: [offer(coin, 'ORDER', 'lastorder', other)],
        [HEIGHT]: [offer(coin, 'ORDER', 'neworder', other), offer(coin, 'SWAP', 'newswap', other), offer(coin, 'ORDER', 'local', coin)],
        107: index && [{ source: who('cancelled'), data: `ORDER|1|${index.cancelled}|cancel` },
              { source: who('swapcxl'), data: `SWAP|1|${index.swapcxl}|cancel` },
              { source: who('cancelempty'), data: `SWAP|1|${index.cancelempty}|cancel` },
              { source: who('swept'), data: `SWEEP|0|${sweepTo}|0|0|1|0|0|sweep` },
              { source: who('sweepempty'), data: `SWEEP|0|${sweepTo}|0|0|0|1|0|sweep-empty` }],
    };
}

function decodeSweepWire(wire){
    const [ACTION, VERSION, DESTINATION, BALANCES, OWNERSHIPS, ORDERS, SWAPS, DISPENSERS, MEMO] = wire.split('|');
    return { ACTION, VERSION, DESTINATION, BALANCES: Number(BALANCES), OWNERSHIPS: Number(OWNERSHIPS),
        ORDERS: Number(ORDERS), SWAPS: Number(SWAPS), DISPENSERS: Number(DISPENSERS), MEMO };
}

async function openList(indexer){
    const answer = await buildOrdersRpc({ indexer }).getopencrosschainorders({ limit: 500 });
    assert.strictEqual(answer.error, undefined);
    assert.strictEqual(answer.network, 'regtest');
    return { tip: Number(answer.latest_block_index), indexes: answer.orders.map((o) => Number(o.action_index)).sort((a, b) => a - b),
        truncated: answer.truncated };
}

async function deleteDecoderBlocksFrom(block){
    await decoderQuery('DELETE FROM transactions WHERE block_index >= ?', [block]);
    await decoderQuery('DELETE FROM blocks WHERE block_index >= ?', [block]);
}

// The tables a rolled-back node and a fresh one disagree on. Rolling back a cancel leaves an all-zero
// market statistics row, with or without this rule, so the two statistics tables are not judged.
async function differingTables(){
    try {
        await assertIndexerDbsEquivalent(indexerQuery, indexerBQuery, { mode: 'content' });
        return [];
    } catch(e){
        const named = /content-equivalent in ([^:]*):/.exec(String(e.message));
        if(!named) throw e;
        return named[1].split(', ').filter((table) => !['stats_counts', 'stats_market'].includes(table));
    }
}

async function sweptSwapRows(swapActionIndex, sweepActionIndex){
    const statuses = await indexerQuery(`SELECT s.action_index, s.swap_action_index, i.status
        FROM swap_statuses s INNER JOIN index_statuses i ON i.id=s.status_id
        WHERE s.swap_action_index=? ORDER BY s.action_index`, [swapActionIndex]);
    const sweeps = await indexerQuery(`SELECT s.action_index, s.balances, s.ownerships, s.orders, s.swaps,
            s.dispensers, a.address destination, m.memo, i.status
        FROM sweeps s INNER JOIN index_addresses a ON a.id=s.destination_id
        LEFT JOIN index_memos m ON m.id=s.memo_id INNER JOIN index_statuses i ON i.id=s.status_id
        WHERE s.action_index=?`, [sweepActionIndex]);
    const credits = await indexerQuery(`SELECT c.action_index, a.address, t.tick, c.amount
        FROM credits c INNER JOIN index_addresses a ON a.id=c.address_id
        INNER JOIN index_tickers t ON t.id=c.tick_id WHERE c.action_index=?
        ORDER BY a.address, t.tick, c.amount`, [sweepActionIndex]);
    const escrows = await indexerQuery(`SELECT e.action_index, a.address, t.tick, e.amount
        FROM escrows e INNER JOIN index_addresses a ON a.id=e.address_id
        INNER JOIN index_tickers t ON t.id=e.tick_id WHERE e.action_index=?
        ORDER BY a.address, t.tick, e.amount`, [sweepActionIndex]);
    return { statuses, sweeps, credits, escrows };
}

async function assertOutcome(index){
    // Refused at the height: the verdict is stored, no offer opens and nothing is locked.
    for(const [kind, name] of [['order', 'neworder'], ['swap', 'newswap']]){
        assert.strictEqual(await venue.verdictOf(kind, index[name]), CLOSED, name);
        assert.deepStrictEqual(await venue.statusesOf(kind, index[name]), [], name);
        assert.strictEqual(await venue.balanceOf(who(name), tick(name)), '1000', name);
    }
    // One block earlier the same order opens, and an order inside one chain opens at the height.
    assert.deepStrictEqual(await venue.statusesOf('order', index.lastorder), ['open']);
    assert.deepStrictEqual(await venue.statusesOf('order', index.local), ['open']);
    assert.strictEqual(await venue.balanceOf(who('local'), tick('local')), '900');
    // The match signed before the height settles after it.
    assert.deepStrictEqual(await venue.statusesOf('order', index.signed), ['open', 'complete']);
    assert.strictEqual(await venue.balanceOf(buyer, tick('signed')), '100');
    // Offers opened before the height give everything back when they end after it.
    assert.deepStrictEqual(await venue.statusesOf('order', index.cancelled), ['open', 'cancelled']);
    assert.deepStrictEqual(await venue.statusesOf('swap', index.swapcxl), ['open', 'cancelled']);
    assert.deepStrictEqual(await venue.statusesOf('order', index.expiring), ['open', 'expired']);
    for(const name of ['cancelled', 'swapcxl', 'expiring'])
        assert.strictEqual(await venue.balanceOf(who(name), tick(name)), '1000', name);
    assert.deepStrictEqual(await venue.statusesOf('order', index.swept), ['open', 'cancelled']);
    assert.strictEqual(await venue.balanceOf(sweepTo, tick('swept')), '100');
    assert.deepStrictEqual(await venue.statusesOf('swap', index.sweepempty), ['open', 'cancelled']);
    assert.strictEqual(await venue.balanceOf(sweepTo, tick('sweepempty')), '100');
    for(const name of ['cancelempty', 'expireempty', 'matchempty']){
        assert.deepStrictEqual(await venue.statusesOf('swap', index[name]), ['open'], name);
        assert.strictEqual(await venue.balanceOf(who(name), tick(name)), '900', name);
    }
}

describe('Cross-chain offers closed from a start height (whole blocks, real database) @regression @tier3', function () {
    this.timeout(600000);
    let restore = [], prior;

    before(async function () {
        prior = { INDEXER_COIN: process.env.INDEXER_COIN, INDEXER_NETWORK: process.env.INDEXER_NETWORK };
        restore = [venue.armAdmission(), venue.startRuleAt(KEY, HEIGHT)];
        process.env.INDEXER_NETWORK = 'regtest';
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    after(async function () {
        for(const undo of restore) undo();
        for(const [name, value] of Object.entries(prior)) if(value === undefined) delete process.env[name]; else process.env[name] = value;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    for(const [coin, other] of [['BTC', 'LTC'], ['LTC', 'DOGE'], ['DOGE', 'BTC']]){
        it('refuses new offers, honours old ones and survives a rollback across the height on ' + coin, async function () {
            process.env.INDEXER_COIN = coin;
            await resetDecoderDb(); await resetIndexerDb(); await resetIndexerDbB();
            const seeder = new DecoderSeeder(decoderQuery);
            const seed = async (from, to, index) => { for(let b = from; b <= to; b++) await seeder.seedBlock(b, at(b), blocksFor(coin, other, index)[b] || []); };
            await seedGas(seeder, { addresses: SELLERS.map(who), amount: '1000' });
            await seed(100, HEIGHT - 1);
            const node = venue.prepareIndexer(await initIndexer());
            await processBlocks(node);

            const index = {};
            for(const name of ['signed', 'cancelled', 'swept', 'expiring', 'swapcxl', 'lastorder',
                'sweepempty', 'cancelempty', 'expireempty', 'matchempty']) index[name] = await venue.indexOf('open-' + name);
            const sweepWire = blocksFor(coin, other, index)[107].find(tx => tx.data.endsWith('|sweep-empty'));
            const decodedSweep = decodeSweepWire(sweepWire.data);
            assert.strictEqual(decodedSweep.ACTION, 'SWEEP');
            assert.strictEqual(decodedSweep.ORDERS, 0);
            assert.strictEqual(decodedSweep.SWAPS, 1);
            const before = await openList(node);
            const visible = ['signed', 'cancelled', 'swept', 'expiring', 'swapcxl', 'lastorder',
                'sweepempty', 'cancelempty', 'expireempty', 'matchempty']
                .map(name => index[name]).sort((a, b) => a - b);
            assert.deepStrictEqual(before, { tip: HEIGHT - 1, indexes: visible, truncated: false });
            const match = venue.signedMatch({ id: 'signed before the height', kind: 'order', admit: ADMIT, time: at(ADMIT),
                ours: { chain: coin, index: index.signed, tick: tick('signed'), amount: '100', payTo: away },
                theirs: { chain: other, index: 77, tick: 'FARTICK', amount: '50', payTo: buyer } });
            await venue.deliverMatch(match);
            const emptyMatch = venue.signedMatch({ id: 'empty wanted token before the height', kind: 'swap', admit: ADMIT, time: at(ADMIT),
                ours: { chain: coin, index: index.matchempty, tick: tick('matchempty'), amount: '100', payTo: away },
                theirs: { chain: other, index: 78, tick: 'FARTICK', amount: '50', payTo: buyer } });
            await venue.deliverMatch(emptyMatch);

            // From the height the hubs are handed an empty book, though five offers are still open.
            await seed(HEIGHT, HEIGHT);
            await processBlocks(node);
            assert.deepStrictEqual(await openList(node), { tip: HEIGHT, indexes: [], truncated: false });
            // The wallet-facing check answers with the verdict the chain would store.
            for(const [kind, name] of [['ORDER', 'neworder'], ['SWAP', 'newswap']]){
                const [action, ...params] = offer(coin, kind, name, other).data.split('|');
                const check = await node.actions.computePreflight({ action, params, source: who(name) });
                assert.deepStrictEqual([check.valid, check.status], [false, CLOSED], JSON.stringify(check));
            }
            await seed(HEIGHT + 1, LAST, index);
            await processBlocks(node);
            for(const name of ['neworder', 'newswap', 'local']) index[name] = await venue.indexOf('open-' + name);
            await assertOutcome(index);
            await assertStateInvariants(indexerQuery);
            const chain = await readHashChain(indexerQuery);
            const sweepActionIndex = await venue.indexOf('sweep-empty');
            const rows = await sweptSwapRows(index.sweepempty, sweepActionIndex);

            // Roll back to below the height, replay the same blocks, and compare with a fresh node.
            const undone = []; for(let b = HEIGHT - 2; b <= LAST; b++) undone.push(b);
            await seeder.seedReorgEvent(undone);
            await deleteDecoderBlocksFrom(HEIGHT - 2);
            await seed(HEIGHT - 2, LAST, index);
            assert.strictEqual(await processBlocks(node), undone.length, 'the rollback must replay every undone block');
            await assertOutcome(index);
            assertHashChainsEqual(await readHashChain(indexerQuery), chain, 'after the rollback', 'before it');
            assert.strictEqual(await venue.indexOf('sweep-empty'), sweepActionIndex);
            assert.deepStrictEqual(await sweptSwapRows(index.sweepempty, sweepActionIndex), rows);
            const fresh = venue.prepareIndexer(await initIndexer({ indexerName: indexerDbNameB() }));
            await venue.deliverMatch(match, indexerBQuery);
            await venue.deliverMatch(emptyMatch, indexerBQuery);
            await processBlocks(fresh);
            assertHashChainsEqual(await readHashChain(indexerQuery), await readHashChain(indexerBQuery), 'rolled back', 'fresh');
            assert.deepStrictEqual(await differingTables(), []);
            await destroyIndexer(node); await destroyIndexer(fresh);
        });
    }
});
