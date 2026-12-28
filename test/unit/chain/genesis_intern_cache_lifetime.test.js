'use strict';

// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const Genesis = require('../../../src/chain/genesis');

function harness(){
    const db = { _internCache: null };
    const config = {
        GENESIS_BLOCK: 100,
        GENESIS_LEDGER_PATH: '/not-read',
        GENESIS_DUMP_PATH: null,
        COIN: 'DOGE', NETWORK: 'testnet',
        ADDRESS: { GAS: 'gas-address' },
    };
    const genesis = new Genesis({}, db, config, { isNull: value => value == null });
    genesis.importGenesisDumpIfPresent = async () => false;
    genesis.verifyManifest = () => {};
    genesis.loadRows = () => [{ tick: 'ONE', owner: 'owner' }];
    genesis.ancestorSet = () => new Set();
    genesis.injectAirdrops = async () => {};
    return { db, genesis };
}

describe('genesis intern cache lifetime @regression @tier1', function(){
    it('is null on every block after successful genesis', async function(){
        const made = harness();
        made.genesis.runNamePasses = async () => {
            assert.ok(made.db._internCache, 'genesis enables the cache only around its passes');
        };
        await made.genesis.inject(100, 1);
        assert.strictEqual(made.db._internCache, null);
        await made.genesis.inject(101, 2);
        assert.strictEqual(made.db._internCache, null);
    });

    it('is null after failed genesis and on the retry block', async function(){
        const made = harness();
        made.genesis.runNamePasses = async () => { throw new Error('injected genesis failure'); };
        await assert.rejects(made.genesis.inject(100, 1), /injected genesis failure/);
        assert.strictEqual(made.db._internCache, null);
        await made.genesis.inject(101, 2);
        assert.strictEqual(made.db._internCache, null);
    });

    it('starts null after a process restart even if the prior object was interrupted', function(){
        const first = harness();
        first.db._internCache = { addr: new Map([['stale', 1]]), tick: new Map(), tx: new Map() };
        const restarted = harness();
        assert.strictEqual(restarted.db._internCache, null);
    });
});
