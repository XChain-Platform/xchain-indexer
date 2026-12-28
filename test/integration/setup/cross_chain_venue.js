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
 * One chain of a cross-chain market over the real block loop: offers opened by
 * decoded transactions, match rows signed by four fixed validators over the
 * canonical the settlement pass verifies, and the reads the scenarios assert on.
 ********************************************************************/

'use strict';

const crypto = require('crypto');

const { indexerQuery } = require('./db-connection');
const { forceXchainFeeMode } = require('./multi-chain');
const mocks = require('../../fixtures/mocks');
const gateRegistry = require('../../../src/consensus/gate_registry');
const CrossSettle = require('../../../src/actions/cross_settle/index.js');

const ADMISSION_ENV = 'XC_MIRROR_ADMISSION_ACTIVATION';
const SNAPSHOT_BLOCK = 200;
const canon = new CrossSettle({ config: {}, decoderDb: null, indexerDb: null, util: null, mapper: null });
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest();

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// A valid regtest address (the P2PKH form BTC, LTC and DOGE regtest share) derived from a name.
function addressOf(name){
    const body = Buffer.concat([Buffer.from([111]), sha(name).subarray(0, 20)]);
    let n = BigInt('0x' + Buffer.concat([body, sha(sha(body)).subarray(0, 4)]).toString('hex')), out = '';
    for(; n > 0n; n /= 58n) out = BASE58[Number(n % 58n)] + out;
    return out;
}

const VALIDATORS = [1, 2, 3, 4].map((i) => {
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), sha('cross-chain-venue-' + i)]);
    const privateKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const pubkey = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
    return { privateKey, pubkey };
});

// Bind matches by signed admission height, as mainnet does; returns the restore.
function armAdmission(){
    const prior = process.env[ADMISSION_ENV];
    process.env[ADMISSION_ENV] = 'armed';
    return () => { if(prior === undefined) delete process.env[ADMISSION_ENV]; else process.env[ADMISSION_ENV] = prior; };
}

// Start one height rule at `height` on every chain; returns the restore.
function startRuleAt(key, height){
    const real = gateRegistry.activeAt;
    gateRegistry.activeAt = (k, network, coin, h, time) => k === key ? Number(h) >= height : real(k, network, coin, h, time);
    return () => { gateRegistry.activeAt = real; };
}

// The validator set, the pinned remote token and the fee path every scenario shares.
function prepareIndexer(indexer){
    const db = indexer.indexerDb;
    mocks.stubRemoteTokenValidators(db);
    const pinned = mocks.signedRemoteTokenRow();
    const set = VALIDATORS.map((v, i) => ({ pubkey: v.pubkey, source: 'src' + i, weight: '10' }));
    for(const name of ['getValidatorsByCapability', 'getStakeWeightsByCapability']){
        const fixture = db[name];
        db[name] = async (cap, block) => Number(block) === pinned.snapshot_block ? fixture(cap, block) : set;
    }
    const mirror = db.mirrorDb.bind(db);
    db.mirrorDb = () => Object.create(mirror(), { getPinnedRemoteToken: { value: async () => pinned } });
    forceXchainFeeMode(indexer);
    return indexer;
}

// One signed match row. `ours` and `theirs` are { chain, index, tick, amount, before, ownership, payTo }.
function signedMatch({ id, kind, ours, theirs, admit, time }){
    const [a, b] = ours.chain < theirs.chain ? [ours, theirs] : [theirs, ours];
    const row = { match_id: sha(id).toString('hex'), snapshot_block: SNAPSHOT_BLOCK, network: 'regtest' };
    for(const [side, leg] of [['a', a], ['b', b]])
        Object.assign(row, { [side + '_chain']: leg.chain, [side + '_action_index']: leg.index, [side + '_kind']: kind,
            [side + '_tick']: leg.tick, [side + '_amount']: leg.amount, [side + '_filled_before']: leg.before || '0',
            [side + '_ownership']: leg.ownership || 0, [side + '_payout_addr']: leg.payTo, [side + '_payout_legs']: null });
    Object.assign(row, { effective_time: time, finalizing_view: 0, admit_block_btc: null, admit_block_ltc: null, admit_block_doge: null });
    for(const leg of [ours, theirs]) row['admit_block_' + leg.chain.toLowerCase()] = admit;
    const bytes = Buffer.from(canon.canonical(row), 'utf8');
    row.validator_signatures = JSON.stringify(VALIDATORS.map((v) =>
        ({ pubkey: v.pubkey, sig: crypto.sign(null, bytes, v.privateKey).toString('hex') })));
    row.status = 'finalized';
    return row;
}

async function deliverMatch(row, query = indexerQuery){
    const columns = Object.keys(row);
    await query(`INSERT INTO cross_chain_matches (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        columns.map((name) => row[name]));
}

async function balanceOf(address, tick, query = indexerQuery){
    const rows = await query(`SELECT b.amount FROM balances b INNER JOIN index_addresses ia ON ia.id=b.address_id
        INNER JOIN index_tickers it ON it.id=b.tick_id WHERE ia.address=? AND it.tick=?`, [address, tick]);
    return rows.length ? String(rows[0].amount) : '0';
}

async function ownerOf(tick){
    const rows = await indexerQuery(`SELECT ia.address FROM tokens t INNER JOIN index_tickers it ON it.id=t.tick_id
        INNER JOIN index_addresses ia ON ia.id=t.owner_id WHERE it.tick=?`, [tick]);
    return rows.length ? String(rows[0].address) : null;
}

// The action index of the decoded transaction whose wire ends in `memo`.
async function indexOf(memo){
    const rows = await indexerQuery(`SELECT a.action_index AS i FROM actions a INNER JOIN transactions t ON t.tx_index=a.tx_index
        WHERE t.data LIKE ? ORDER BY a.action_index ASC LIMIT 1`, ['%|' + memo]);
    return rows.length ? Number(rows[0].i) : null;
}

// Every status an offer has held, oldest first, and the verdict stored on its create.
async function statusesOf(kind, index){
    const rows = await indexerQuery(`SELECT s.status FROM ${kind}_statuses os INNER JOIN index_statuses s ON s.id=os.status_id
        WHERE os.${kind}_action_index=? ORDER BY os.action_index ASC`, [index]);
    return rows.map((row) => String(row.status));
}
async function verdictOf(kind, index){
    const rows = await indexerQuery(`SELECT s.status FROM ${kind}s o INNER JOIN index_statuses s ON s.id=o.status_id
        WHERE o.action_index=?`, [index]);
    return rows.length ? String(rows[0].status) : null;
}

module.exports = {
    addressOf, armAdmission, balanceOf, deliverMatch, indexOf, ownerOf,
    prepareIndexer, signedMatch, startRuleAt, statusesOf, verdictOf,
};
