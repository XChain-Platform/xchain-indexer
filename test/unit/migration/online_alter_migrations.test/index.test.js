'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MIGRATIONS = path.join(__dirname, '../../../../src/sql/migrations');

function migration(name){
    return fs.readFileSync(path.join(MIGRATIONS, name), 'utf8');
}

describe('large-table migrations stay online and rerunnable @regression @tier1', function(){
    for(const name of [
        '2026-12-23-anchor-actions-supersession-marker.sql',
        '2026-12-23-coinpay-statuses-composite-idx.sql'
    ]){
        it(name + ' is one automatic online ALTER', function(){
            const raw = migration(name);
            assert.match(raw, /^-- xchain:migration mode=auto/m);
            assert.strictEqual((raw.match(/\bALTER\s+TABLE\b/gi) || []).length, 1);
            assert.match(raw, /\bALGORITHM\s*=\s*INPLACE\b/i);
            assert.match(raw, /\bLOCK\s*=\s*NONE\b/i);
            for(const add of raw.matchAll(/\bADD\s+(?:COLUMN|INDEX)\b[^,;]*/gi))
                assert.match(add[0], /\bIF\s+NOT\s+EXISTS\b/i, 'every ADD must be rerunnable');
            for(const drop of raw.matchAll(/\bDROP\s+INDEX\b[^,;]*/gi))
                assert.match(drop[0], /\bIF\s+EXISTS\b/i, 'every DROP INDEX must be rerunnable');
        });
    }

    it('2026-12-26-index-tickers-lower-index.sql uses instant column and online index ALTERs', function(){
        const raw = migration('2026-12-26-index-tickers-lower-index.sql');
        assert.match(raw, /^-- xchain:migration mode=auto/m);
        const alters = raw.match(/ALTER\s+TABLE[\s\S]*?;/gi) || [];
        assert.strictEqual(alters.length, 2);
        assert.match(alters[0], /\bALGORITHM\s*=\s*INSTANT\b/i);
        assert.match(alters[0], /\bLOCK\s*=\s*NONE\b/i);
        assert.match(alters[0], /\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b/i);
        assert.match(alters[1], /\bALGORITHM\s*=\s*INPLACE\b/i);
        assert.match(alters[1], /\bLOCK\s*=\s*NONE\b/i);
        assert.match(alters[1], /\bADD\s+INDEX\s+IF\s+NOT\s+EXISTS\b/i);
    });
});
