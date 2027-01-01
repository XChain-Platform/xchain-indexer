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
 * Integration: new names containing XCHAIN from a start height, whole blocks
 * on a real database. Every path that can create a token row is driven below
 * and at the height, tokens that exist keep working after it, and a rollback
 * across the height replays to the state of a fresh node.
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
const { XCHAIN_NAME_KEY } = require('../../../../src/actions/issue/tick_xchain_name.js');

const HEIGHT  = 105;
const BRIDGED = 106;
const LAST    = 107;
const REFUSED = 'invalid: TICK (reserved)';
const at      = (block) => 1700000000 + (block - 100) * 100;
const b64     = (code) => Buffer.from(code, 'utf8').toString('base64');

const owner = venue.addressOf('name owner'), mover = venue.addressOf('name mover'), heir = venue.addressOf('name heir');

const create = (tick) => `ISSUE|0|${tick}|100000|1000|0|name drill|1000`;
// Format 0 with one later field set: 7 is TRANSFER, 9 is LOCK_MAX_SUPPLY.
const createWith = (tick, field, value) => {
    const fields = ['0', tick].concat(Array(23).fill(''));
    fields[field] = value;
    return 'ISSUE|' + fields.join('|');
};

const META = "meta:{ name:'Issuer', description:'Issues the token it is asked for.', version:'1.0.0' }";
const EMIT = (tick) => `xchain.emit.issue({tick:${tick}, maxSupply:'1000', maxMint:'1000', decimals:'0', mintSupply:'1000', memo:'x'});`;
const MAKER = `module.exports={ ${META}, permissions:['ISSUE'], make:function(x){ ${EMIT('x.getInputParam(0)')} } };`;
const CTOR  = (tick) => `module.exports={ ${META}, permissions:['ISSUE'], initialize:function(){ ${EMIT("'" + tick + "'")} } };`;

const batch = (tick) => `BATCH|0|ISSUE|0|${tick}|1000|100|0;MINT|0|MYTOKEN|50`;

const by = (source, data) => ({ source, data });

function blocksFor(maker, refusedId){
    const make = (tick) => by(owner, `EXECUTE|0|${maker}|make|${tick}`);
    return {
        100: [by(owner, create('XCHAINOLD')), by(owner, create('MYTOKEN')), by(owner, create('MYTOKEN.XCHAIN')),
              by(mover, create('XCHAINMOVE')), by(owner, `DEPLOY|0|${b64(MAKER)}|500000|`)],
        [HEIGHT - 1]: maker && [by(owner, create('XCHAINLAST')), make('XCHAINRUNLOW'),
              by(owner, `DEPLOY|0|${b64(CTOR('XCHAINCTORLOW'))}|500000|init`),
              by(owner, batch('XCHAINBATCHLOW'))],
        [HEIGHT]: maker && [
              by(owner, create('XCHAINNEW')), by(owner, create('myxchaincoin')), by(owner, create('MYTOKEN.XCHAINSUB')), by(owner, 'ISSUE|1|XCHAINEDIT|text|'),
              make('XCHAINRUN'), make('PLAINRUN'),
              by(owner, `DEPLOY|0|${b64(CTOR('XCHAINCTOR'))}|500000|init`), by(owner, `DEPLOY|0|${b64(CTOR('PLAINCTOR'))}|500000|init`),
              by(owner, batch('XCHAINBATCH')), by(owner, batch('PLAINBATCH')),
              by(owner, create('XCHAINOLD.PASS')), by(owner, create('MYTOKEN.XCHAIN.PASS')),
              by(owner, 'ISSUE|1|XCHAINOLD|edited|'), by(owner, createWith('xchainold', 9, '1')),
              by(owner, 'MINT|0|XCHAINOLD|50'), by(owner, `SEND|0|XCHAINOLD|5|${heir}`),
              by(owner, createWith('XCHAINLAST', 7, heir)), by(mover, `SWEEP|0|${heir}|1|1|0|0|0|sweep`)],
        [LAST]: refusedId && [by(owner, create('XCHAINABOVE')), by(owner, create('^' + refusedId)), by(heir, 'ISSUE|1|XCHAINLAST|mine now|'), by(heir, 'ISSUE|1|XCHAINMOVE|swept|')],
    };
}

// The verdicts stored on the ISSUE rows of one decoded transaction, in order.
async function verdicts(data){
    const rows = await indexerQuery(`SELECT s.status FROM issues i INNER JOIN actions a ON a.action_index=i.action_index
        INNER JOIN transactions t ON t.tx_index=a.tx_index INNER JOIN index_statuses s ON s.id=i.status_id
        WHERE t.data=? ORDER BY i.action_index`, [data]);
    return rows.map((row) => String(row.status));
}

// The id a refused name still holds, since its rejected row is recorded with the name.
async function idOf(tick){
    return Number((await indexerQuery('SELECT id FROM index_tickers WHERE tick=?', [tick]))[0].id);
}

async function tokenNames(){
    const rows = await indexerQuery('SELECT it.tick FROM tokens t INNER JOIN index_tickers it ON it.id=t.tick_id');
    return rows.map((row) => String(row.tick)).sort();
}

// Deliver a bridged copy in the settlement passes of one block, where production creates it.
function bridgeCopyAt(node, origin, name){
    const settle = node.runSettlementPasses;
    node.runSettlementPasses = async function(b){
        await settle.call(this, b);
        if(b.blockToParse !== BRIDGED) return;
        const made = await this.genesis.injectBridgedToken({ origin, name, decimals: '0', owner: this.config['ADDRESS']['BRIDGE_' + origin] },
            { blockIndex: b.blockToParse, blockTime: b.blockTime, txHashPrefix: 'BRIDGE-' });
        assert.strictEqual(made.ok, true, String(made.reason));
    };
    return node;
}

async function assertOutcome(other, refusedId){
    assert.deepStrictEqual(await tokenNames(), ['MYTOKEN', 'MYTOKEN.XCHAIN', 'MYTOKEN.XCHAIN.PASS', 'PLAINBATCH',
        'PLAINCTOR', 'PLAINRUN', 'XCHAIN', 'XCHAINBATCHLOW', 'XCHAINCTORLOW', 'XCHAINLAST', 'XCHAINMOVE', 'XCHAINOLD',
        'XCHAINOLD.PASS', 'XCHAINRUNLOW', other, other + '.XCHAINOFFICIAL'].sort());
    for(const tick of ['XCHAINNEW', 'myxchaincoin', 'MYTOKEN.XCHAINSUB', 'XCHAINABOVE'])
        assert.deepStrictEqual(await verdicts(create(tick)), [REFUSED], tick);
    assert.deepStrictEqual(await verdicts('ISSUE|1|XCHAINEDIT|text|'), [REFUSED]);
    assert.deepStrictEqual(await verdicts(batch('XCHAINBATCH')), [REFUSED]);
    for(const data of [create('XCHAINLAST'), create('XCHAINOLD.PASS'), create('MYTOKEN.XCHAIN.PASS'), 'ISSUE|1|XCHAINOLD|edited|',
        createWith('xchainold', 9, '1'), createWith('XCHAINLAST', 7, heir), 'ISSUE|1|XCHAINLAST|mine now|', 'ISSUE|1|XCHAINMOVE|swept|'])
        assert.deepStrictEqual(await verdicts(data), ['valid'], data);
    // A refused name cannot be created through its id either.
    assert.strictEqual(await idOf('XCHAINNEW'), refusedId);
    assert.deepStrictEqual(await verdicts(create('^' + refusedId)), ['invalid: TICK (unknown)']);
    // A token that exists is minted, sent and handed over after the height.
    assert.strictEqual(await venue.balanceOf(owner, 'XCHAINOLD'), '1045');
    assert.strictEqual(await venue.balanceOf(heir, 'XCHAINOLD'), '5');
    for(const tick of ['XCHAINLAST', 'XCHAINMOVE']) assert.strictEqual(await venue.ownerOf(tick), heir, tick);
}

describe('New names containing XCHAIN from a start height (whole blocks, real database) @regression @tier3', function () {
    this.timeout(600000);
    let restore, prior;

    before(async function () {
        try { require('xchain-vm'); } catch (e) { return this.skip(); }
        prior = { INDEXER_COIN: process.env.INDEXER_COIN, INDEXER_NETWORK: process.env.INDEXER_NETWORK };
        restore = venue.startRuleAt(XCHAIN_NAME_KEY, HEIGHT);
        process.env.INDEXER_NETWORK = 'regtest';
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    after(async function () {
        if(restore) restore();
        for(const [name, value] of Object.entries(prior || {})) if(value === undefined) delete process.env[name]; else process.env[name] = value;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    for(const [coin, other] of [['BTC', 'LTC'], ['LTC', 'DOGE'], ['DOGE', 'BTC']]){
        it('refuses the name on every creating path, keeps tokens that exist and survives a rollback on ' + coin, async function () {
            process.env.INDEXER_COIN = coin;
            await resetDecoderDb(); await resetIndexerDb(); await resetIndexerDbB();
            const seeder = new DecoderSeeder(decoderQuery);
            const seed = async (from, to, maker, refusedId) => { for(let b = from; b <= to; b++) await seeder.seedBlock(b, at(b), blocksFor(maker, refusedId)[b] || []); };
            await seedGas(seeder, { addresses: [owner, mover, heir], amount: '1000' });
            await seed(100, HEIGHT - 2);
            const node = bridgeCopyAt(venue.prepareIndexer(await initIndexer()), other, 'XCHAINOFFICIAL');
            await processBlocks(node);
            const maker = Number((await indexerQuery('SELECT action_index AS i FROM contracts'))[0].i);

            await seed(HEIGHT - 1, HEIGHT - 1, maker);
            await processBlocks(node);
            for(const tick of ['XCHAINLAST', 'XCHAINRUNLOW', 'XCHAINCTORLOW', 'XCHAINBATCHLOW'])
                assert.ok((await tokenNames()).includes(tick), tick + ' is created one block below the height');
            await seed(HEIGHT, BRIDGED, maker);
            await processBlocks(node);
            const refusedId = await idOf('XCHAINNEW');
            await seed(LAST, LAST, maker, refusedId);
            await processBlocks(node);
            await assertOutcome(other, refusedId);
            // The check a wallet asks for answers with the verdict the chain would store.
            const [action, ...params] = create('XCHAINASKED').split('|');
            const check = await node.actions.computePreflight({ action, params, source: owner });
            assert.deepStrictEqual([check.valid, check.status], [false, REFUSED], JSON.stringify(check));
            await assertStateInvariants(indexerQuery);
            const chain = await readHashChain(indexerQuery);

            // Roll back to below the height, replay the same blocks, and compare with a fresh node.
            const undone = []; for(let b = HEIGHT - 1; b <= LAST; b++) undone.push(b);
            await seeder.seedReorgEvent(undone);
            await decoderQuery('DELETE FROM transactions WHERE block_index >= ?', [HEIGHT - 1]);
            await decoderQuery('DELETE FROM blocks WHERE block_index >= ?', [HEIGHT - 1]);
            await seed(HEIGHT - 1, LAST, maker, refusedId);
            assert.strictEqual(await processBlocks(node), undone.length, 'the rollback must replay every undone block');
            await assertOutcome(other, refusedId);
            assertHashChainsEqual(await readHashChain(indexerQuery), chain, 'after the rollback', 'before it');
            const fresh = bridgeCopyAt(venue.prepareIndexer(await initIndexer({ indexerName: indexerDbNameB() })), other, 'XCHAINOFFICIAL');
            await processBlocks(fresh);
            assertHashChainsEqual(await readHashChain(indexerQuery), await readHashChain(indexerBQuery), 'rolled back', 'fresh');
            await assertIndexerDbsEquivalent(indexerQuery, indexerBQuery, { mode: 'content' });
            await destroyIndexer(node); await destroyIndexer(fresh);
        });
    }
});
