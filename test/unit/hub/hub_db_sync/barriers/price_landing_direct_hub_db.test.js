// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

/*
 * A node that reads the hub price tables without the WebSocket mirror has no landed map
 * for the price landing barrier to wait on. Where the landed bound is armed, such a node
 * must not boot.
 */

'use strict';

const assert  = require('assert');
const sinon   = require('sinon');

const HubDbSync        = require('../../../../../src/hub/hub_db_sync.js');
const priceBarriers    = require('../../../../../src/XChainIndexer/price_barriers.js');
const startup          = require('../../../../../src/XChainIndexer/startup.js');
const Database         = require('../../../../../src/db');
const Utility          = require('../../../../../src/utility');
const { CONFIG_ENV }   = require('../../../../../src/config.js');
const { getTestConfig } = require('../../../../fixtures/config');

const BTC_MAINNET_HEIGHT = 980000;
const T = 1797000000;

// Every database handle points at a closed local port, so no pool reaches a server.
function bootingIndexer(network, coin) {
    const util = new Utility();
    sinon.stub(util, 'logError');
    sinon.stub(util, 'throwError').callsFake((message) => { throw new Error(message); });
    return Object.assign(Object.create(startup), {
        config: { NETWORK: network, COIN: coin }, util,
        decoderDbHost: '127.0.0.1', decoderDbPort: 1, decoderDbName: 'd', decoderDbUser: 'u', decoderDbPass: 'p',
        indexerDbHost: '127.0.0.1', indexerDbPort: 1, indexerDbName: 'i', indexerDbUser: 'u', indexerDbPass: 'p',
        hubDbHost: '127.0.0.1', hubDbPort: 1, hubDbName: 'hub', hubDbUser: 'u', hubDbPass: 'p',
    });
}

// Rounds 7000 to 7005 landed earlier; 7006 to 7010 ride a batch that reaches the hub
// tables only once it is ingested.
function hubRows(ingested) {
    const out = [];
    for (let n = 7000; n <= 7010; n++) {
        const later = n >= 7006;
        out.push({ coin_pair: 'BTC/USD', price: String(100 + n - 7000), round_number: n,
                   block_timestamp: T - 3600 + (n - 7000) * 60, reference_block: BTC_MAINNET_HEIGHT - 20 + n - 7000,
                   batch_block_time: later ? (ingested ? T - 30 : 0) : T - 3000, status: 'finalized' });
    }
    return out;
}

function hubDb(rows) {
    const config = getTestConfig();
    config['NETWORK'] = 'mainnet';
    config['COIN'] = 'BTC';
    const util = new Utility();
    sinon.stub(util, 'logError');
    const db = new Database('127.0.0.1', 1, 'hub', 'u', 'p', { config, util });
    sinon.stub(db, 'doQueryStrict').callsFake(async (query, args) => {
        const bound = /batch_block_time > 0 AND batch_block_time <= \?/.test(query);
        const bt = bound ? Number(args[args.length - 1]) : null;
        return rows.filter(r => r.status === 'finalized' &&
                                (!bound || (r.batch_block_time > 0 && r.batch_block_time <= bt)))
                   .sort((a, b) => b.round_number - a.round_number).slice(0, 1);
    });
    return db;
}

describe('price landing barrier without the hub mirror @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('a node without the mirror has no landed map to hold a price-reading block on', async function () {
        const mirror = new HubDbSync({ doQuery: async () => [] }, { enabled: true, network: 'mainnet', coin: 'BTC' });
        mirror.enabled = true;
        mirror.noteLanded({ DOGE: { block: 6500000, protocol_time: T - 60 } });
        const mirrorNode = Object.assign({ hubDbSync: mirror, priceSyncTimeoutMs: 20, config: { COIN: 'BTC' } }, priceBarriers);
        const directNode = Object.assign({ hubDbSync: null, priceSyncTimeoutMs: 20, config: { COIN: 'BTC' } }, priceBarriers);

        assert.strictEqual(await mirrorNode.deferOnPriceLandingSync(BTC_MAINNET_HEIGHT, T, true), true);
        assert.strictEqual(await directNode.deferOnPriceLandingSync(BTC_MAINNET_HEIGHT, T, true), false);

        const opts = { blockTime: T, maxAgeSeconds: 0, selectByTime: true };
        const live = await hubDb(hubRows(false)).getLatestPrice('BTC/USD', BTC_MAINNET_HEIGHT, opts);
        const replay = await hubDb(hubRows(true)).getLatestPrice('BTC/USD', BTC_MAINNET_HEIGHT, opts);
        assert.strictEqual(live.roundNumber, 7005);
        assert.strictEqual(replay.roundNumber, 7010);
    });

    for (const network of ['mainnet', 'testnet']) {
        it('a ' + network + ' BTC node configured to read the hub database without the mirror does not boot', function () {
            if (CONFIG_ENV.HUB_DB_SYNC_ENABLED === 'true')
                throw new Error('this check needs the mirror flag unset in the test environment');
            assert.throws(() => startup.connectDatabases.call(bootingIndexer(network, 'BTC')),
                /HUB_DB_SYNC_ENABLED=true/);
        });
    }

    it('boots with the mirror, and for a replay against a frozen hub database copy when that is stated', function () {
        const ix = bootingIndexer('mainnet', 'BTC');
        assert.doesNotThrow(() => startup.assertHubDbMirror.call(ix, true, false));
        assert.doesNotThrow(() => startup.assertHubDbMirror.call(ix, false, true));
        assert.throws(() => startup.assertHubDbMirror.call(ix, false, false), /INDEXER_ALLOW_DIRECT_HUB_DB=true/);
        const noHubDb = bootingIndexer('mainnet', 'BTC');
        noHubDb.hubDbHost = undefined;
        assert.doesNotThrow(() => startup.assertHubDbMirror.call(noHubDb, false, false));
    });

    it('control: an LTC mainnet node in that mode is already refused, and regtest boots', function () {
        assert.throws(() => startup.assertCapabilitySnapshotPin.call(bootingIndexer('mainnet', 'LTC'), false),
            /HUB_DB_SYNC_ENABLED=true/);
        const regtest = bootingIndexer('regtest', 'BTC');
        assert.doesNotThrow(() => startup.connectDatabases.call(regtest));
        assert.strictEqual(regtest.hubDbSync, undefined);
    });
});
