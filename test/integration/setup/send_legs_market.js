// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

/*
 * Two sellers, one buyer and their tokens for the tests of one SEND to several dispensers:
 * action builders, block seeding, and the reads of what each dispenser gave.
 */

'use strict';

const sinon = require('sinon');
const db = require('./db-connection');
const DecoderSeeder = require('./decoder-seeder');
const { initIndexer, processBlocks } = require('./indexer-launcher');
const { seedGas } = require('./gas-seeder');
const gateRegistry = require('../../../src/consensus/gate_registry');

const LEGS_KEY = 'dispenser_send_legs_activation.DISPENSER_SEND_LEGS_ACTIVATION';
const A     = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const B     = 'mwGujTXFXMLN2YXqo4mQK4DcKy31DUcwoi';
const BUYER = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const T0    = 1700000000;
const BLOCK_SECONDS = 600;
const FAR   = T0 + 90 * 86400;
const FIRST = 99;

const by     = (source, data) => ({ source, data });
const timeAt = (height) => T0 + height * BLOCK_SECONDS;

// A dispenser at its owner's address giving `each` of `give` per `price` of `get`.
function sell(owner, give, get, { each = 10, escrow = 100, price = 1, fiat = '|||', expires = FAR } = {}){
    return by(owner, `DISPENSER|0|BTC|${give}|${each}|0|${escrow}|BTC|${get}|${price}|${owner}|${fiat}${expires}|||`);
}

// One SEND of PAYTOK with a leg per [amount, destination].
const pay = (...legs) => by(BUYER, 'SEND|1|PAYTOK|' + legs.map(([amount, to]) => amount + '|' + to).join('|') + '|');

const setupTokens = () => [
    by(A, 'ISSUE|0|GIVEA|1000|1000|0|a|1000'), by(A, 'ISSUE|0|GIVEC|1000|1000|0|c|1000'),
    by(B, 'ISSUE|0|GIVEB|1000|1000|0|b|1000'), by(BUYER, 'ISSUE|0|PAYTOK|1000|1000|2|p|1000'),
    by(BUYER, 'ISSUE|0|PAYTWO|1000|1000|0|q|1000'),
];

// Every valid dispense as 'amount TICK', in action order.
async function given(query = db.indexerQuery){
    const rows = await query(`SELECT t.tick, d.give_amount FROM dispenses d
        JOIN index_statuses s ON s.id = d.status_id JOIN dispensers x ON x.action_index = d.dispenser_action_index
        JOIN index_tickers t ON t.id = x.give_tick_id WHERE s.status = 'valid' ORDER BY d.action_index`);
    return rows.map(r => r.give_amount + ' ' + r.tick);
}

// The latest status of the dispenser that gives `tick`, with its action index.
async function dispenserOf(tick){
    const rows = await db.indexerQuery(`SELECT x.action_index, s.status FROM dispensers x
        JOIN index_tickers t ON t.id = x.give_tick_id
        JOIN dispenser_statuses d ON d.dispenser_action_index = x.action_index
        JOIN index_statuses s ON s.id = d.status_id WHERE t.tick = ? ORDER BY d.action_index DESC LIMIT 1`, [tick]);
    return { index: Number(rows[0].action_index), status: rows[0].status };
}

// Start the legs rule at `height` for this process; the caller restores sinon.
function startLegsAt(height){
    const real = gateRegistry.activeAt;
    sinon.stub(gateRegistry, 'activeAt').callsFake(function (key, network, coin, at, ...rest) {
        return key === LEGS_KEY ? at >= height : real.call(this, key, network, coin, at, ...rest);
    });
}

// A fresh market on empty databases, with the tokens issued in block 100.
async function openMarket(){
    await db.resetDecoderDb();
    await db.resetIndexerDb();
    const market = { seeder: new DecoderSeeder(db.decoderQuery), height: FIRST };
    await seedGas(market.seeder, { blockIndex: FIRST, addresses: [A, B, BUYER] });
    market.indexer = await initIndexer();
    market.block = async function (...txs){
        market.height++;
        await market.seeder.seedBlock(market.height, timeAt(market.height), txs);
        await processBlocks(market.indexer);
    };
    await market.block(...setupTokens());
    return market;
}

module.exports = { A, B, BUYER, T0, BLOCK_SECONDS, FIRST, by, timeAt, sell, pay, setupTokens, given, dispenserOf, startLegsAt, openMarket };
