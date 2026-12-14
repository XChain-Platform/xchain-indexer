// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// A SEND handler over an in-memory statement server under the real Database prototype, so the
// real writers, supply refresh and sanityCheck run; only wide-SQL readers are served directly.
// A statement the server does not recognise throws, so no write path is skipped silently.

'use strict';

const crypto = require('crypto');

const Database = require('../../../../../src/db/index.js');
const Utility  = require('../../../../../src/utility.js');
const Send     = require('../../../../../src/actions/send/index.js');

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(buffer){
    let value = BigInt('0x' + buffer.toString('hex'));
    let out = '';
    while(value > 0n){ out = ALPHABET[Number(value % 58n)] + out; value /= 58n; }
    for(const byte of buffer){ if(byte === 0) out = '1' + out; else break; }
    return out;
}

// A checksummed P2PKH address: version 0x6f on regtest and testnet, 0x00 on mainnet.
function p2pkh(index, version){
    let payload = Buffer.alloc(21);
    payload[0] = version;
    payload.writeUInt32BE(index + 1, 17);
    let first = crypto.createHash('sha256').update(payload).digest();
    let checksum = crypto.createHash('sha256').update(first).digest().subarray(0, 4);
    return base58(Buffer.concat([payload, checksum]));
}

// SQL `x=?` never matches when either side is NULL.
function eqSql(a, b){
    if(a === null || a === undefined || b === null || b === undefined) return false;
    return String(a) === String(b);
}

function makeLedgerWorld({ network = 'regtest', height = 100, tokens = [{ tick: 'FOO', id: 7, decimals: 8 }],
                           sourceBalance = '100' } = {}){
    const version = network === 'mainnet' ? 0x00 : 0x6f;
    const util = new Utility();
    util.config = Object.assign({}, util.config, { NETWORK: network, COIN: 'BTC' });
    const config = util.config;
    const SOURCE = p2pkh(1000, version);
    const addr = (i) => p2pkh(i, version);

    const t = {
        index_addresses: [],
        index_tickers: tokens.map((k) => ({ id: k.id, tick: k.tick })),
        index_statuses: [],
        tokens: tokens.map((k) => ({ tick_id: k.id, supply: '0', decimals: k.decimals })),
        credits: [], debits: [], escrows: [], balances: [], sends: [],
        actions: [{ action_index: 1, block_index: height - 1 }]
    };

    // Inside a block transaction, as production is, with the batched SEND writer available.
    const db = Object.create(Database.prototype);
    Object.assign(db, {
        util, config, blockIndex: height, deterministicIndexingStarted: true,
        transactionConnection: {}, _sendBulkStatements: true
    });

    const addressRow = (address) => t.index_addresses.find((r) => String(r.address).toLowerCase() === String(address).toLowerCase());
    const sum = (rows) => rows.reduce((acc, r) => util.bcadd(acc, r.amount, 18), '0');
    const ledger = (name) => String(name).match(/^(credits|debits|escrows)$/) ? name : null;

    db.doQuery = async function(sql, args = []){
        const s = String(sql).replace(/\s+/g, ' ').trim();
        let m;
        if(/^SELECT id, address FROM index_addresses WHERE address IN/.test(s))
            return args.map(addressRow).filter(Boolean).map((r) => ({ id: r.id, address: r.address }));
        if(/^SELECT id FROM index_addresses ORDER BY id DESC LIMIT 1/.test(s))
            return t.index_addresses.length ? [{ id: Math.max(...t.index_addresses.map((r) => r.id)) }] : [];
        if(/^INSERT IGNORE INTO index_addresses \(`?id`?, `?address`?, `?block_index`?\) (VALUES|values)/.test(s)){
            for(let i = 0; i < args.length; i += 3)
                if(!addressRow(args[i + 1])) t.index_addresses.push({ id: Number(args[i]), address: String(args[i + 1]), block_index: args[i + 2] });
            return { affectedRows: 1 };
        }
        if(/FROM addresses a1/.test(s)) return [];
        if(/^SELECT id FROM mappings_actions WHERE action_index=\? LIMIT 1/.test(s)) return [];
        if(/^INSERT INTO mappings_actions/.test(s)) return { affectedRows: 1 };
        if(/FROM token_controllers|FROM address_controllers/.test(s)) return [];
        if(/^SELECT id, memo FROM index_memos/.test(s)) return [];
        if(/^INSERT IGNORE INTO index_memos/.test(s)) return { affectedRows: 1 };
        m = s.match(/^SELECT action_index, amount FROM (credits|debits|escrows) WHERE action_index=\? AND address_id=\? AND tick_id=\?/);
        if(m){
            const [ai, aid, tid] = args;
            return t[ledger(m[1])].filter((r) => eqSql(r.action_index, ai) && eqSql(r.address_id, aid) && eqSql(r.tick_id, tid))
                .map((r) => ({ action_index: r.action_index, amount: r.amount }));
        }
        m = s.match(/^UPDATE (credits|debits|escrows) SET amount=\? WHERE action_index=\? AND address_id=\? AND tick_id=\?/);
        if(m){
            const [amount, ai, aid, tid] = args;
            t[ledger(m[1])].filter((r) => eqSql(r.action_index, ai) && eqSql(r.address_id, aid) && eqSql(r.tick_id, tid))
                .forEach((r) => { r.amount = String(amount); });
            return { affectedRows: 1 };
        }
        m = s.match(/^INSERT INTO (credits|debits|escrows) \(amount, action_index, address_id, tick_id\) (values|VALUES)/);
        if(m){
            for(let i = 0; i < args.length; i += 4)
                t[ledger(m[1])].push({ amount: String(args[i]), action_index: args[i + 1], address_id: args[i + 2], tick_id: args[i + 3] });
            return { affectedRows: 1 };
        }
        m = s.match(/^SELECT action_index FROM (credits|debits|sends) WHERE action_index=\? LIMIT 1/);
        if(m) return t[m[1]].filter((r) => eqSql(r.action_index, args[0])).slice(0, 1);
        if(/^SELECT action_index FROM sends WHERE tick_id=\? AND destination_id=\? AND amount=\? AND action_index=\?/.test(s))
            return t.sends.filter((r) => eqSql(r.tick_id, args[0]) && eqSql(r.destination_id, args[1]) && eqSql(r.amount, args[2]) && eqSql(r.action_index, args[3]));
        if(/^UPDATE sends SET memo_id=\?, status_id=\? WHERE action_index=\? AND tick_id=\? AND destination_id=\? AND amount=\?/.test(s)){
            const [memo, status, ai, tid, did, amount] = args;
            t.sends.filter((r) => eqSql(r.action_index, ai) && eqSql(r.tick_id, tid) && eqSql(r.destination_id, did) && eqSql(r.amount, amount))
                .forEach((r) => { r.memo_id = memo; r.status_id = status; });
            return { affectedRows: 1 };
        }
        if(/^INSERT INTO sends/.test(s)){
            const cols = s.match(/^INSERT INTO sends \(([^)]*)\)/)[1].split(',').map((c) => c.trim().replace(/`/g, ''));
            for(let i = 0; i + cols.length <= args.length; i += cols.length){
                const row = {};
                cols.forEach((c, j) => { row[c] = args[i + j]; });
                t.sends.push(row);
            }
            return { affectedRows: 1 };
        }
        if(/^SELECT tick_id, amount FROM balances WHERE address_id=\?/.test(s))
            return t.balances.filter((r) => eqSql(r.address_id, args[0]));
        if(/^SELECT address_id, tick_id, amount FROM balances WHERE \(address_id, tick_id\) IN/.test(s)){
            const out = [];
            for(let i = 0; i < args.length; i += 2)
                out.push(...t.balances.filter((r) => eqSql(r.address_id, args[i]) && eqSql(r.tick_id, args[i + 1])));
            return out;
        }
        if(/^INSERT INTO balances \(tick_id, address_id, amount\) VALUES/.test(s)){
            for(let i = 0; i < args.length; i += 3){
                const [tid, aid, amount] = [args[i], args[i + 1], args[i + 2]];
                const row = t.balances.find((r) => eqSql(r.tick_id, tid) && eqSql(r.address_id, aid));
                if(row) row.amount = String(amount); else t.balances.push({ tick_id: tid, address_id: aid, amount: String(amount) });
            }
            return { affectedRows: 1 };
        }
        if(/^DELETE FROM balances WHERE address_id=\? AND tick_id IN/.test(s)){
            const [aid, ...tids] = args;
            t.balances = t.balances.filter((r) => !(eqSql(r.address_id, aid) && tids.map(String).includes(String(r.tick_id))));
            return { affectedRows: 1 };
        }
        if(/^DELETE FROM balances WHERE \(address_id, tick_id\) IN/.test(s)){
            const pairs = [];
            for(let i = 0; i < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
            t.balances = t.balances.filter((r) => !pairs.some(([a, k]) => eqSql(r.address_id, a) && eqSql(r.tick_id, k)));
            return { affectedRows: 1 };
        }
        if(/SELECT DISTINCT\(x\.tick_id\), t2\.tick, t1\.decimals FROM/.test(s)){
            const inBlock = new Set(t.actions.filter((a) => eqSql(a.block_index, args[0])).map((a) => a.action_index));
            const ids = new Set([...t.credits, ...t.debits, ...t.escrows].filter((r) => inBlock.has(r.action_index)).map((r) => r.tick_id));
            return [...ids].filter((id) => t.tokens.some((k) => k.tick_id == id)).map((id) => ({
                tick_id: id, tick: t.index_tickers.find((k) => k.id == id).tick,
                decimals: t.tokens.find((k) => k.tick_id == id).decimals }));
        }
        m = s.match(/^SELECT m\.tick_id AS tick_id, .* AS s FROM (credits|debits|escrows|balances) m( INNER JOIN actions a ON \(a\.action_index=m\.action_index\))? WHERE m\.tick_id IN/);
        if(m){
            const known = new Set(t.actions.map((a) => a.action_index));
            return args.map((id) => {
                const rows = t[m[1]].filter((r) => r.tick_id == id && (!m[2] || known.has(r.action_index)));
                return rows.length ? { tick_id: id, s: sum(rows) } : null;
            }).filter(Boolean);
        }
        if(/^SELECT tick_id, supply FROM tokens WHERE tick_id IN/.test(s))
            return t.tokens.filter((k) => args.map(String).includes(String(k.tick_id))).map((k) => ({ tick_id: k.tick_id, supply: k.supply }));
        if(/^UPDATE tokens SET supply=\? WHERE tick_id=\?/.test(s)){
            t.tokens.filter((k) => eqSql(k.tick_id, args[1])).forEach((k) => { k.supply = String(args[0]); });
            return { affectedRows: 1 };
        }
        throw new Error('ledger world: unserved statement: ' + s.slice(0, 160));
    };

    // Readers served from the tables above, by name and case-insensitively, as the real ones are.
    const tickRow = (tick) => {
        const v = String(tick);
        if(v[0] === '^') return t.index_tickers.find((k) => String(k.id) === v.slice(1)) || null;
        return t.index_tickers.find((k) => k.tick.toLowerCase() === v.toLowerCase()) || null;
    };
    db.createTicker = async (tick) => { if(util.isNull(tick)) return null; const r = tickRow(tick); return r ? r.id : null; };
    db.getTickerId  = db.createTicker;
    db.getAddressId = async (address) => { if(util.isNull(address)) return null; const r = addressRow(address); return r ? r.id : null; };
    db.getNextAddressId = async () => (t.index_addresses.length ? Math.max(...t.index_addresses.map((r) => r.id)) : 0) + 1;
    db.maybeApplyPendingRewards = async () => {};
    db.probeRecoveryPending = async () => false;
    db.getTokenDecimalPrecision = async (tickId) => { const k = t.tokens.find((r) => r.tick_id == tickId); return k ? k.decimals : 0; };
    db.getTokenInfo = async (tick) => {
        const r = tickRow(tick);
        if(!r) return false;
        const k = t.tokens.find((x) => x.tick_id == r.id);
        return { TICK: r.tick, TICK_ID: r.id, DECIMALS: k.decimals, SUPPLY: k.supply, OWNER: SOURCE, ALLOW_LIST: null, BLOCK_LIST: null };
    };
    db.getAddressCreditDebit = async (table, addressId, action, blockIndex, actionIndex, tickId) => {
        const out = {};
        for(const r of t[table].filter((x) => eqSql(x.address_id, addressId))){
            if(tickId !== null && tickId !== undefined && String(r.tick_id) !== String(tickId)) continue;
            out[r.tick_id] = util.bcadd(out[r.tick_id] || 0, r.amount, 18);
        }
        return out;
    };
    db.getGatedPackThresholds = async () => [];
    db.isTickSleeping = async () => false;
    db.isAddressSleeping = async () => false;
    db.getEffectiveTokenControllerForGuard = async () => null;
    db.getEffectiveAddressControllerForGuard = async () => null;
    db.createMemo = async (memo) => (util.isNull(memo) ? null : 1);
    db.createStatus = async (status) => {
        let row = t.index_statuses.find((r) => r.status === status);
        if(!row) t.index_statuses.push(row = { id: t.index_statuses.length + 1, status });
        return row.id;
    };
    db.updateTokens = async () => {};

    // SOURCE holds `sourceBalance` of every token from action 1, in the previous block.
    t.index_addresses.push({ id: 1, address: SOURCE, block_index: height - 1 });
    for(const k of tokens){
        t.credits.push({ amount: sourceBalance, action_index: 1, address_id: 1, tick_id: k.id });
        t.balances.push({ tick_id: k.id, address_id: 1, amount: sourceBalance });
        t.tokens.find((x) => x.tick_id === k.id).supply = sourceBalance;
    }

    const handlerUtil = Object.create(util);
    handlerUtil.processDispenserSends = async () => {};
    const actions = {
        config, util: handlerUtil, indexerDb: db, decoderDb: null,
        mapper: { createMappings: async () => {} },
        protocolChanges: { isDefined: () => true, isEnabled: async () => true },
        processAction: async () => {}
    };

    let nextActionIndex = 2;

    // Parse one SEND in this world's block, as its own action, with `extra` merged into its data.
    // Returns the action data and the per-leg statuses in settle order.
    async function runSend(params, format, extra = {}){
        const actionIndex = nextActionIndex++;
        t.actions.push({ action_index: actionIndex, block_index: height });
        const data = { ACTION: 'SEND', FORMAT: format, SOURCE, BLOCK_INDEX: height, BLOCK_TIME: 1700000000,
            ACTION_INDEX: actionIndex, TX_INDEX: 1, TX_HASH: 'aa'.repeat(32), ...extra };
        const send = new Send(actions);
        const legs = [];
        const settle = send.settleSendLeg;
        send.settleSendLeg = async function(leg, info, d, ctx, error, guard){
            await settle.call(this, leg, info, d, ctx, error, guard);
            legs.push(leg['STATUS']);
        };
        await send.parse(params, data, null);
        return { data, legs };
    }

    // Close the block the way finalizeBlock does: refresh supplies, then the sanity check.
    // Returns the SanityError text, or null when the block would commit.
    async function closeBlock(){
        await db.refreshTokenSuppliesForBlock(height);
        try { await db.sanityCheck(height); return null; }
        catch(e){ return String(e && e.message || e); }
    }

    const holder = (id) => {
        if(id === null || id === undefined) return null;
        const r = t.index_addresses.find((x) => x.id == id);
        return r ? r.address : '?' + id;
    };
    const view = (rows) => rows.filter((r) => r.action_index !== 1)
        .map((r) => ({ address: holder(r.address_id), tick_id: r.tick_id, amount: util.bcstr(util.bcadd(r.amount, 0, 18)) }));
    const balanceOf = (address) => {
        const row = t.balances.find((r) => holder(r.address_id) === address);
        return row ? util.bcstr(util.bcadd(row.amount, 0, 18)) : '0';
    };

    return { util, db, t, SOURCE, addr, runSend, closeBlock, credits: () => view(t.credits),
        debits: () => view(t.debits), balanceOf, interned: () => t.index_addresses.map((r) => r.address) };
}

module.exports = { makeLedgerWorld, p2pkh };
