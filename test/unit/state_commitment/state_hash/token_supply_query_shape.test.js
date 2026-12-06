'use strict';

const assert = require('assert');
const { collectTokenSupply } = require('../../../../src/consensus/state_hash/gated_sections.js');

async function capture(rows) {
    const calls = [];
    const db = { async doQuery(sql, params) { calls.push({ sql, params }); return rows; } };
    const out = await collectTokenSupply(db, 812345);
    return { calls, out };
}

describe('collectTokenSupply query shape @regression', function () {
    it('drives from the derived UNION and carries no tick_id IN filter', async function () {
        const { calls } = await capture([]);
        assert.strictEqual(calls.length, 1);
        const sql = calls[0].sql.replace(/\s+/g, ' ');
        assert.ok(!/tick_id\s+IN\s*\(/i.test(sql), 'tick_id IN ( filter must not return');
        assert.ok(/FROM \( SELECT c\.tick_id FROM credits c .* UNION SELECT d\.tick_id FROM debits d .* UNION SELECT e\.tick_id FROM escrows e .*\) u JOIN tokens t ON \(t\.tick_id = u\.tick_id\) JOIN index_tickers tk ON \(tk\.id = t\.tick_id\)/.test(sql));
        assert.ok(!/UNION ALL/i.test(sql));
        assert.ok(!/FROM tokens t/.test(sql));
    });

    it('keeps six parameters equal to the block and the binary tick sort', async function () {
        const { calls } = await capture([]);
        assert.deepStrictEqual(calls[0].params, [812345, 812345, 812345, 812345, 812345, 812345]);
        assert.ok(/ORDER BY tick COLLATE utf8mb4_bin ASC\s*$/.test(calls[0].sql));
    });

    it('passes the rows the database returns through unchanged', async function () {
        const rows = [{ tick: 'ALPHA', supply: '13.00' }, { tick: 'beta', supply: '1' }];
        const { out } = await capture(rows);
        assert.deepStrictEqual(out, rows);
    });
});
