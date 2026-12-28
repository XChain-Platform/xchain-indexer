'use strict';

const assert = require('assert');
const {
    createDatabases, createDecoderSchema, decoderQuery, indexerQuery,
    indexerBQuery, resetDecoderDb, resetIndexerDb, resetIndexerDbB,
    indexerDbNameB, closeAll,
} = require('./setup/db-connection');
const DecoderSeeder = require('./setup/decoder-seeder');
const {
    initIndexer, processBlocks, destroyIndexer, destroyFileIndexers,
} = require('./setup/indexer-launcher');
const { seedGas } = require('./setup/gas-seeder');
const { assertStateInvariants } = require('./setup/state-invariants');
const {
    readHashChain, assertHashChainsEqual, assertIndexerDbsEquivalent,
} = require('./setup/equivalence');
const gateRegistry = require('../../src/consensus/gate_registry');

const SELLER = 'mq7tVfobimRUPxPNnyd5mKn11SVmTiLxtu';
const SWEEP_DEST = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const BUYERS = [
    'n4nbVcRRR5sEHyp2VYuLUvCyDmQmBoonoK',
    'mvuKWKvgzrkxh8QgNZ91vMBZUKN5BFYmo3',
    'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD',
];
const TICK = 'TRANSIT';
const T0 = 1700000000;
const FAR = T0 + 86400 * 30;
const RESIDUAL_GATE = 'order_complete_residual_refund_activation.ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION';

function hashFor(block, slot = 0){
    return (BigInt(block) * 16n + BigInt(slot)).toString(16).padStart(64, '0');
}

function block(index, time, txs = []){
    return { index, time, txs: txs.map((tx, slot) => ({ txHash: hashFor(index, slot), ...tx })) };
}

async function seedBlock(seeder, spec){
    await seeder.seedBlock(spec.index, spec.time, spec.txs);
}

async function latestOrderStatus(actionIndex){
    const rows = await indexerQuery(`SELECT s.status FROM order_statuses os
        INNER JOIN index_statuses s ON s.id=os.status_id
        WHERE os.order_action_index=? ORDER BY os.action_index DESC LIMIT 1`, [actionIndex]);
    return rows[0] && rows[0].status;
}

async function sellerOrderIndex(){
    const rows = await indexerQuery(`SELECT o.action_index FROM orders o
        INNER JOIN actions x ON x.action_index=o.action_index
        INNER JOIN index_addresses a ON a.id=x.source_id
        WHERE a.address=? ORDER BY o.action_index DESC LIMIT 1`, [SELLER]);
    return Number(rows[0].action_index);
}

async function pendingObligations(){
    const rows = await indexerQuery(`SELECT co.action_index, co.coin_amount, co.expiration,
            payer.address payer, payee.address payee
        FROM coinpay_obligations co
        INNER JOIN index_addresses payer ON payer.id=co.payer_address_id
        INNER JOIN index_addresses payee ON payee.id=co.payee_address_id
        INNER JOIN coinpay_statuses cs ON cs.coinpay_action_index=co.action_index
        INNER JOIN index_statuses s ON s.id=cs.status_id
        WHERE cs.action_index=(SELECT MAX(x.action_index) FROM coinpay_statuses x
            WHERE x.coinpay_action_index=co.action_index)
          AND s.status='pending_coinpay'
        ORDER BY co.action_index`);
    return rows.map((row) => ({
        actionIndex: Number(row.action_index), amount: row.coin_amount,
        payer: row.payer, payee: row.payee, expiration: Number(row.expiration),
    }));
}

async function tokenEscrow(){
    const rows = await indexerQuery(`SELECT COALESCE(SUM(e.amount), 0) amount FROM escrows e
        INNER JOIN index_tickers t ON t.id=e.tick_id WHERE t.tick=?`, [TICK]);
    return String(rows[0].amount);
}

async function tokenBalance(address){
    const rows = await indexerQuery(`SELECT COALESCE(SUM(b.amount), 0) amount FROM balances b
        INNER JOIN index_tickers t ON t.id=b.tick_id
        INNER JOIN index_addresses a ON a.id=b.address_id
        WHERE t.tick=? AND a.address=?`, [TICK, address]);
    return String(rows[0].amount);
}

async function assertOutcome(orderIndex, expected){
    assert.strictEqual(await latestOrderStatus(orderIndex), expected.status);
    assert.strictEqual(await tokenEscrow(), expected.escrow);
    assert.strictEqual(await tokenBalance(expected.refundAddress), expected.refund);
    for(let i = 0; i < BUYERS.length; i++)
        assert.strictEqual(await tokenBalance(BUYERS[i]), expected.buyers[i]);
    await assertStateInvariants(indexerQuery);
}

function paymentBlock(index, obligation, time){
    return block(index, time, [{
        source: obligation.payer, destination: obligation.payee, amount: obligation.amount,
        data: `COINPAY|0|${obligation.actionIndex}`,
    }]);
}

async function deleteDecoderBlocksFrom(blockIndex){
    await decoderQuery(`DELETE FROM transaction_outputs WHERE tx_index IN
        (SELECT tx_index FROM transactions WHERE block_index >= ?)`, [blockIndex]);
    await decoderQuery('DELETE FROM transactions WHERE block_index >= ?', [blockIndex]);
    await decoderQuery('DELETE FROM blocks WHERE block_index >= ?', [blockIndex]);
}

async function assertFreshContentExceptMarketStats(label){
    try {
        await assertIndexerDbsEquivalent(indexerQuery, indexerBQuery, {
            mode: 'content', labelA: label, labelB: 'fresh-sync',
        });
    } catch(error){
        const match = /content-equivalent in ([^:]*):/.exec(String(error.message));
        if(!match) throw error;
        const allowed = new Set(['events', 'stats_counts', 'stats_market']);
        const differences = match[1].split(', ').sort();
        assert.ok(differences.length > 0 && differences.every((table) => allowed.has(table)),
            'unexpected content differences: ' + differences.join(', '));
    }
}

function startResidualRuleAt(height){
    const original = gateRegistry.activeAt;
    gateRegistry.activeAt = (key, network, coin, blockIndex, time) =>
        key === RESIDUAL_GATE ? Number(blockIndex) >= height : original(key, network, coin, blockIndex, time);
    return () => { gateRegistry.activeAt = original; };
}

async function seedMatchedBook(seeder, indexer, sellerExpiration){
    await seedGas(seeder, { blockIndex: 99, addresses: [SELLER, SWEEP_DEST, ...BUYERS] });
    await seedBlock(seeder, block(100, T0, [{
        source: SELLER, data: `ISSUE|0|${TICK}|1000|100|0|transition test`,
    }]));
    await seedBlock(seeder, block(101, T0 + 600, [{
        source: SELLER, data: `MINT|0|${TICK}|10`,
    }]));
    await seedBlock(seeder, block(102, T0 + 1200, BUYERS.map((buyer) => ({
        source: buyer, data: `ORDER|0|BTC||4|0|BTC|${TICK}|1|0|${buyer}|${FAR}|||`,
    }))));
    const match = block(103, T0 + 1800, [{
        source: SELLER,
        data: `ORDER|0|BTC|${TICK}|10|0|BTC||10|0|${SELLER}|${sellerExpiration}|||`,
    }]);
    await seedBlock(seeder, match);
    await processBlocks(indexer);
    const orderIndex = await sellerOrderIndex();
    const obligations = await pendingObligations();
    assert.strictEqual(obligations.length, 3, 'expected three native-coin obligations');
    return { orderIndex, obligations, match };
}

function eventBlocks(kind, orderIndex, obligations){
    if(kind === 'cancel-miss') return [
        block(104, T0 + 2400, [{ source: SELLER, data: `ORDER|1|${orderIndex}|cancel` }]),
        paymentBlock(105, obligations[0], T0 + 3000),
        paymentBlock(106, obligations[1], T0 + 3600),
        block(107, obligations[2].expiration + 1),
        paymentBlock(108, obligations[2], obligations[2].expiration + 2),
    ];
    if(kind === 'cancel-pay') return [
        block(104, T0 + 2400, [{ source: SELLER, data: `ORDER|1|${orderIndex}|cancel` }]),
        paymentBlock(105, obligations[0], T0 + 3000),
        paymentBlock(106, obligations[1], T0 + 3600),
        paymentBlock(107, obligations[2], T0 + 4200),
    ];
    if(kind === 'expiry') return [
        block(104, T0 + 2401),
        paymentBlock(105, obligations[0], T0 + 3000),
        paymentBlock(106, obligations[1], T0 + 3600),
        paymentBlock(107, obligations[2], T0 + 4200),
    ];
    if(kind === 'sweep') return [
        block(104, T0 + 2400, [{
            source: SELLER, data: `SWEEP|0|${SWEEP_DEST}|0|0|1|0|0|transition`,
        }]),
        paymentBlock(105, obligations[0], T0 + 3000),
        paymentBlock(106, obligations[1], T0 + 3600),
        paymentBlock(107, obligations[2], T0 + 4200),
    ];
    throw new Error('unknown transition case ' + kind);
}

async function applyEventBlocks(seeder, indexer, specs){
    for(const spec of specs){
        await seedBlock(seeder, spec);
        assert.strictEqual(await processBlocks(indexer), 1);
    }
}

async function runReplayCase(options){
    const seeder = new DecoderSeeder(decoderQuery);
    let indexer = await initIndexer();
    let fresh;
    try {
        const expiration = options.kind === 'expiry' ? T0 + 2400 : FAR;
        const seeded = await seedMatchedBook(seeder, indexer, expiration);
        const expected = { ...options.expected };
        if(Number.isInteger(expected.missedObligation))
            expected.buyers = BUYERS.map((buyer) =>
                buyer === seeded.obligations[expected.missedObligation].payer ? '0' : '1');
        const specs = [seeded.match, ...eventBlocks(options.kind, seeded.orderIndex, seeded.obligations)];
        await applyEventBlocks(seeder, indexer, specs.slice(1));
        await assertOutcome(seeded.orderIndex, expected);
        const expectedChain = await readHashChain(indexerQuery);

        await resetIndexerDbB();
        fresh = await initIndexer({ indexerName: indexerDbNameB() });
        await processBlocks(fresh);
        await destroyIndexer(fresh);
        fresh = null;
        assertHashChainsEqual(expectedChain, await readHashChain(indexerBQuery), 'first-apply', 'fresh-sync');
        await assertFreshContentExceptMarketStats('first-apply');

        let applications = 0;
        for(let position = 0; position < specs.length; position++){
            const replayed = specs.slice(position);
            await destroyIndexer(indexer);
            indexer = null;
            await seeder.seedReorgEvent(replayed.map((spec) => spec.index));
            await deleteDecoderBlocksFrom(replayed[0].index);
            for(const spec of replayed) await seedBlock(seeder, spec);
            indexer = await initIndexer();
            assert.strictEqual(await processBlocks(indexer), replayed.length,
                'every block in the selected event tail must replay');
            applications += replayed.length;
            assertHashChainsEqual(await readHashChain(indexerQuery), expectedChain,
                'rollback from ' + replayed[0].index, 'first-apply');
            await assertFreshContentExceptMarketStats('rollback from ' + replayed[0].index);
            await assertOutcome(seeded.orderIndex, expected);
        }
        console.log(`ORDER_TRANSITION_REPLAY case=${options.kind} starts=${specs.length} applications=${applications} differences=0`);
        return { starts: specs.length, applications };
    } finally {
        if(indexer) await destroyIndexer(indexer);
        if(fresh) await destroyIndexer(fresh);
    }
}

describe('ORDER native-payment transition replay on MariaDB @regression @tier1', function () {
    this.timeout(900000);

    before(async function () {
        await createDatabases(__filename);
        await createDecoderSchema();
    });

    after(async function () {
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        await resetIndexerDbB();
    });

    it('replays cancellation, payment, miss, and late-payment blocks across the rule start', async function () {
        await runReplayCase({
            kind: 'cancel-miss',
            expected: { status: 'cancelled', escrow: '0', refundAddress: SELLER,
                refund: '8', missedObligation: 2 },
        });
        await resetDecoderDb();
        await resetIndexerDb();
        await resetIndexerDbB();
        const restore = startResidualRuleAt(1000);
        try {
            await runReplayCase({
                kind: 'cancel-pay',
                expected: { status: 'complete', escrow: '7', refundAddress: SELLER,
                    refund: '0', buyers: ['1', '1', '1'] },
            });
        } finally {
            restore();
        }
    });

    it('replays expiry and payment blocks', async function () {
        await runReplayCase({
            kind: 'expiry',
            expected: { status: 'expired', escrow: '0', refundAddress: SELLER,
                refund: '7', buyers: ['1', '1', '1'] },
        });
    });

    it('replays sweep and payment blocks', async function () {
        await runReplayCase({
            kind: 'sweep',
            expected: { status: 'cancelled', escrow: '0', refundAddress: SWEEP_DEST,
                refund: '7', buyers: ['1', '1', '1'] },
        });
    });

});
