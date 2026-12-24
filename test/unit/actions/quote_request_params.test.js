// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { normalizeQuoteRequest, nonCanonicalActionSpelling, RAW_WIRE_ACTIONS, rawRequestWire } =
    require('../../../src/actions/actions_class/quote_answers.js');
const { buildFeesRpc } = require('../../../src/api/rpc/fees.js');

function makeRpc(){
    let actions = {
        computeFeeQuote: async request => request,
        computePreflight: async request => request,
        computeFeeQuoteDryRun: async request => request
    };
    return buildFeesRpc({ indexer: { indexerDb: {}, actions }, ENABLE_DRYRUN: true });
}

function rawWireReaders(){
    const root = path.resolve(__dirname, '../../../src/actions');
    const readers = new Set();
    function visit(dir){
        for(const entry of fs.readdirSync(dir, { withFileTypes: true })){
            const file = path.join(dir, entry.name);
            if(entry.isDirectory()) visit(file);
            else if(entry.isFile() && entry.name.endsWith('.js')){
                const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
                const reads = lines.some(line => /data\[['"]TX_DATA['"]\]/.test(line) &&
                    !/data\[['"]TX_DATA['"]\]\s*=/.test(line));
                if(reads) readers.add(path.relative(root, file).split(path.sep)[0].toUpperCase());
            }
        }
    }
    visit(root);
    return readers;
}

describe('quote request params preserve wire fields @regression @tier1', function () {
    it('matches the decoder exact action-name rule', function () {
        const aliases = { MSG: 'MESSAGE', TRANSFER: 'SEND' };
        for(const [raw, normalized] of [
            ['SEND', 'SEND'], ['DISPENSER', 'DISPENSER'], ['BATCH', 'BATCH'],
            ['MSG', 'MESSAGE'], ['TRANSFER', 'SEND']
        ])
            assert.strictEqual(nonCanonicalActionSpelling(aliases, raw, normalized), null);

        for(const [raw, normalized] of [
            ['send', 'SEND'], [' SEND', 'SEND'], ['SEND ', 'SEND'], ['msg', 'MESSAGE'],
            ['Msg', 'MESSAGE'], ['dispenser', 'DISPENSER'], ['\tBATCH', 'BATCH']
        ])
            assert.strictEqual(nonCanonicalActionSpelling(aliases, raw, normalized), normalized);
    });

    it('stays conformant with every decoder-admitted manifest spelling', function () {
        const manifest = JSON.parse(fs.readFileSync(
            path.resolve(__dirname, '../../fixtures/action-manifest.json'), 'utf8'));
        const canonical = Object.entries(manifest.actions)
            .filter(([, details]) => details.wireDecoded === true)
            .map(([name]) => name);
        const admitted = new Set(canonical.concat(Object.keys(manifest.aliases)));
        const corpus = new Set();
        for(const name of admitted){
            corpus.add(name);
            corpus.add(name.toLowerCase());
            corpus.add(name[0] + name.slice(1).toLowerCase());
            corpus.add(' ' + name);
            corpus.add(name + ' ');
            corpus.add('\t' + name + '\t');
        }
        for(const spelling of corpus){
            const normalized = manifest.aliases[spelling] || spelling.trim().toUpperCase();
            assert.strictEqual(nonCanonicalActionSpelling(manifest.aliases, spelling, normalized) === null,
                admitted.has(spelling), spelling);
        }
    });

    it('normalizes null fields like Array.join while preserving primitive coercion', function () {
        assert.deepStrictEqual(normalizeQuoteRequest({}, 'issue', ['0', null, 'x']).params,
            ['0', '', 'x']);
        assert.deepStrictEqual(normalizeQuoteRequest({}, 'issue', ['0', undefined, 'x']).params,
            ['0', '', 'x']);
        assert.deepStrictEqual(normalizeQuoteRequest({}, 'issue', '0| x |y').params,
            ['0', 'x', 'y']);
        assert.deepStrictEqual(normalizeQuoteRequest({}, 'issue', [0, true]).params,
            ['0', 'true']);
    });

    it('builds a literal BATCH wire with empty null fields', function () {
        assert.strictEqual(rawRequestWire('BATCH', 'BATCH', ['1', null, 'SEND']),
            'BATCH|1||SEND');
        assert.strictEqual(rawRequestWire('DISPENSER', 'DISPENSER', [' 0 ', 'BTC']),
            'DISPENSER| 0 |BTC');
        assert.strictEqual(rawRequestWire('SEND', 'SEND', ['1', null]), null);
        assert.deepStrictEqual([...rawWireReaders()].sort(), [...RAW_WIRE_ACTIONS].sort(),
            'every action handler that reads TX_DATA must preserve the literal request wire');
    });

    it('refuses object params at every RPC boundary', async function () {
        let rpc = makeRpc();
        for(let method of ['feequote', 'preflight', 'feequotedryrun']){
            let objectResult = await rpc[method]({ action: 'SEND', params: ['0', { bad: true }] });
            let nestedResult = await rpc[method]({ action: 'SEND', params: ['0', ['nested']] });
            assert.match(objectResult.error, /params must be a pipe-delimited string/);
            assert.match(nestedResult.error, /params must be a pipe-delimited string/);
        }
    });

    it('allows wire primitives and null fields through every RPC boundary', async function () {
        let rpc = makeRpc();
        for(let method of ['feequote', 'preflight', 'feequotedryrun']){
            let arrayResult = await rpc[method]({ action: 'SEND', params: ['0', null, true, 2] });
            let stringResult = await rpc[method]({ action: 'SEND', params: '0||true|2' });
            let omittedResult = await rpc[method]({ action: 'SEND' });
            assert.deepStrictEqual(arrayResult.params, ['0', null, true, 2]);
            assert.strictEqual(stringResult.params, '0||true|2');
            assert.strictEqual(omittedResult.params, undefined);
        }
    });
});
