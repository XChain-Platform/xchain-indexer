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
 *
 * test/unit/security_patterns/block_halt_every_action.test.js
 *
 * One crafted transaction must never halt the block loop. Every format every dispatched
 * handler declares is driven through Actions.processTransaction, the block loop's own
 * per-transaction entry, with each field slot replaced in turn by hostile text: amount text
 * the legacy check accepts but mathjs cannot parse, digit runs and words Number() turns
 * non-finite, and text past every column width. A run fails when processTransaction throws,
 * or when the real Database method behind any call the handler makes would bind a value the
 * strict server session refuses (a non-finite number, or a stored value past its column).
 * The set of handlers and formats comes from the live Actions instance and the dispatch
 * table, so a new action or format is covered the moment it is registered.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const { DISPATCHED_ACTIONS } = require('../../../src/actions/actions_class/dispatch.js');
const { buildWorld, runWire } = require('./helpers/hostile_world.js');
const { HOSTILE, baselineFor, declaredFormats, handlerNames, wire } = require('./helpers/wire_vectors.js');
const { deepestBaseline, wireOf } = require('./helpers/baseline_search.js');
const { FORMATLESS, NEVER_VALID } = require('./helpers/valid_reach.js');
const { MAX_LINE, withLineCap } = require('./helpers/line_cap.js');

const GROUP_MAX = 6;

// Instances this guard finds that are still open, each with its reason. An entry names the
// action, version, field, hostile value and failure it covers; anything else fails.
const OPEN_INSTANCES = [
    // Below an armed amount-representability threshold the legacy format check accepts
    // '1.+5' and a raw debit parses it: send/controller_guard.js runSendGuards (gas-tick
    // SEND), destroy/index.js processLeg and mint/validate.js validateSupplyCaps. Mainnet arms
    // the rule from genesis, so this profile is testnet history only.
    { re: /^(SEND v[0-3]|DESTROY v[0-2]|MINT v0) AMOUNT unparsable_amount throws: \[DecimalError\]/,
      profiles: ['testnet_history'], why: 'legacy amount parsing remains open below the gate' },
    // ISSUE MINT_SUPPLY below the same threshold reaches the credit writer's raw arithmetic.
    { re: /^ISSUE v\d+ MINT_SUPPLY unparsable_amount database method throws: \[\w+\] \[DecimalError\] .*\(createCredit\)$/,
      profiles: ['testnet_history'], why: 'legacy issuance supply parsing remains open below the gate' },
    { re: /^DISPENSER v0 GIVE_ESCROW unparsable_amount throws: \[DecimalError\]/,
      profiles: ['testnet_history'], why: 'legacy dispenser escrow parsing remains open below the gate' },
];

// Formats no wire transaction carries past a whole-action refusal, so no field of theirs
// reaches a database call. Any other format that reaches nothing fails the run, because a
// guard that drives nothing passes everything.
const INERT_FORMATS = {
    'BATCH v0':    'sub-commands are dispatched as their own actions, which this guard drives directly',
    'VOTE v2':     'system-synthesized only; a wire VOTE v2 is refused whole',
    'ATTEST v0':   'VM-emitted only; a wire ATTEST v0 is refused whole and stores no row once the refused-slot rule is active',
    'ATTEST v2':   'system-synthesized only; a wire ATTEST v2 is refused whole',
    'XCALL v2':    'system-synthesized only; a wire XCALL v2 is refused whole',
    'ATTEST v4':   'relay response accepted on its origin chain only; the wire form settles nothing here',
    'COLLECT v0':  'refused before any field is read unless the source holds an active stake',
    'ATTEST v3':   'delivery leg for a request mirrored from the home chain, which a lone wire cannot supply',
    'ATTEST v5':   'refused at the batch key unless it names the window the rail expects',
    'ATTEST v6':   'refused at the batch key unless it names the window the rail expects',
};

// Whole-action refusals a profile imposes: the action or version is not active there, or
// it rides another chain. The profile that activates it drives its fields.
const PROFILE_REFUSAL = /not yet activated|before activation|VERSION \(unknown\)|only valid on DOGE|ride the DOGE rail|BTC only|BTC-only/;

const PROFILE_NAMES = ['regtest', 'regtest_block', 'mainnet', 'testnet_history', 'regtest_doge'];

function finding(f, field, hostile, what){
    return f.action + ' v' + f.version + ' ' + field + ' ' + hostile + ' ' + what;
}

function isOpenEntry(o, profile, text){
    return o.re.test(text) && (!o.profiles || o.profiles.includes(profile));
}

function isOpen(profile, text){
    return OPEN_INSTANCES.some((o) => isOpenEntry(o, profile, text));
}

function record(out, f, field, hostile, r){
    if(r.thrown) out.findings.push(finding(f, field, hostile, 'throws: ' + String(r.thrown.message).slice(0, 160)));
    for(const h of r.hits) out.findings.push(finding(f, field, hostile, h.error.slice(0, 200) + ' (' + h.method + ')'));
}

// Every physical slot after a repeat marker, for each group width up to GROUP_MAX, so a named
// field behind a repeat group is probed at the position the parser really reads it from.
async function sweepSpread(out, f, values, run){
    for(const at of f.markers){
        // A group counted by the field before it is also driven empty, which puts the named
        // tail at its marker however wide one group is.
        if(/COUNT$/.test(f.fields[at - 1] || '')){
            const empty = values.slice(0, at - 1).concat(['0'], values.slice(at));
            for(let slot = at; slot < empty.length; slot++){
                for(const [name, value] of Object.entries(HOSTILE))
                    record(out, f, 'slot ' + slot + ' after an empty group', name,
                        await run(wireOf(f.action, empty, slot, value), value.slice(0, 64)));
            }
        }
        for(let width = 1; width <= GROUP_MAX; width++){
            const wide = values.slice(0, at).concat(Array(width).fill('1'), values.slice(at));
            for(let slot = at; slot < wide.length; slot++){
                for(const [name, value] of Object.entries(HOSTILE))
                    record(out, f, 'slot ' + slot + ' after a ' + width + '-wide group', name,
                        await run(wireOf(f.action, wide, slot, value), value.slice(0, 64)));
            }
        }
    }
}

// Drives one format from the deepest ordinary wire the search finds: every value the search
// tries, then every hostile slot, then every slot behind a repeat marker. Returns the findings
// and how many slots reached a database call or a refusal that names the field.
async function driveFormat(world, f, next){
    const out = { findings: [], reached: 0, baseline: null };
    const run = (data, needle = null) => runWire(world, data, needle, next());
    const base = await deepestBaseline(world, f, async (data) => {
        const r = await run(data);
        record(out, f, '(ordinary)', data.slice(0, 120), r);
        return r;
    });
    out.baseline = base;
    if(base.thrown) return out;
    for(let i = 1; i < f.fields.length; i++){
        for(const [name, value] of Object.entries(HOSTILE)){
            const r = await run(wireOf(f.action, base.values, i, value), value.slice(0, 64));
            if(r.reached.length || String(r.status || '').includes(f.fields[i])) out.reached++;
            record(out, f, f.fields[i], name, r);
        }
    }
    await sweepSpread(out, f, base.values, run);
    return out;
}

// Handlers echo hostile wire text into their status lines; the cap keeps each line short
// enough for a CI runner's per-line secret masking (helpers/line_cap.js).
function driveProfile(profile){
    return withLineCap(() => driveProfileUncapped(profile));
}

async function driveProfileUncapped(profile){
    const world = buildWorld(profile);
    let seq = 1;
    const report = { formats: 0, findings: [], unreached: [], baselineThrows: [], reach: {} };
    try {
        for(const f of declaredFormats(world.actions, DISPATCHED_ACTIONS)){
            report.formats++;
            const r = await driveFormat(world, f, () => seq++);
            report.reach[f.action + ' v' + f.version] = String(r.baseline.status);
            if(r.baseline.thrown) report.baselineThrows.push(f.action + ' v' + f.version + ': ' + r.baseline.thrown.message);
            else if(f.fields.length > 1 && r.reached === 0 && !INERT_FORMATS[f.action + ' v' + f.version] &&
                    !PROFILE_REFUSAL.test(String(r.baseline.status)))
                report.unreached.push(f.action + ' v' + f.version + ' (' + r.baseline.status + ')');
            report.findings.push(...r.findings);
        }
    } finally {
        await world.actions.shutdown();
        sinon.restore();
    }
    return report;
}

function withWorld(profile, body){
    return withLineCap(async () => {
        const world = buildWorld(profile);
        try { return await body(world); } finally {
            await world.actions.shutdown();
            sinon.restore();
        }
    });
}

// AIRDROP v0 echoes its TICK into the status line, so a 70000-character TICK is the longest
// line the sweep writes; every line written while it runs must stay capped.
async function checkLineCap(world){
    const written = [];
    const write = process.stdout.write;
    process.stdout.write = function(chunk, ...rest){ written.push(String(chunk)); return write.call(this, chunk, ...rest); };
    try {
        await withLineCap(() => runWire(world, 'AIRDROP|0|' + HOSTILE.text_70000 + '|1|1|m', null, 999998));
    } finally { process.stdout.write = write; }
    const lines = written.join('').split('\n');
    assert.ok(written.join('').includes('AIRDROP : BBBB'), 'the handler echoes the hostile TICK');
    const longest = Math.max(...lines.map((l) => l.length));
    assert.ok(longest <= MAX_LINE + 40, 'longest written line: ' + longest);
}

async function checkEnumeration(world){
    const formats = declaredFormats(world.actions, DISPATCHED_ACTIONS);
    const actions = new Set(formats.map((f) => f.action));
    for(const name of ['SEND', 'DESTROY', 'MINT', 'DISPENSER', 'ANCHOR', 'DELEGATE', 'XCALL', 'BET'])
        assert.ok(actions.has(name), name + ' is enumerated');
    assert.ok(formats.length >= 100, 'formats enumerated: ' + formats.length);
    const order = formats.find((f) => f.action === 'ORDER' && f.version === '0');
    const result = await runWire(world,
        wire(order.action, order.fields, order.version, -1, null, world.destination), null, 999999);
    assert.strictEqual(result.thrown, null, 'a valid registered ORDER path must not throw');
    assert.strictEqual(result.status, 'valid', 'a registered handler must be driven past refusal paths');
}

// Numeric text worth 1 whose leading digits parseInt reads as Infinity. An integer column
// stores it, so it stays out of HOSTILE and only a bind that is not a finite number fails.
const LEADING_INFINITY = '1' + '0'.repeat(400) + 'e-400';

async function checkLeadingInfinity(world){
    const halts = []; let fields = 0; let seq = 800000;
    for(const f of declaredFormats(world.actions, DISPATCHED_ACTIONS)){
        for(let i = 1; i < f.fields.length; i++){
            const base = f.fields.map((field) => baselineFor(field, f.version, world.destination, f.action));
            const r = await runWire(world, wireOf(f.action, base, i, LEADING_INFINITY), null, seq++);
            fields++;
            if(r.thrown) halts.push(finding(f, f.fields[i], '', 'throws: ' + String(r.thrown.message).slice(0, 120)));
            for(const h of r.hits.filter((x) => /non-finite bind|method throws/.test(x.error)))
                halts.push(finding(f, f.fields[i], '', h.error.slice(0, 120) + ' (' + h.method + ')'));
        }
    }
    assert.ok(fields > 400, 'fields driven: ' + fields);
    assert.deepStrictEqual(halts, [], 'a lookup is bound a number that is not finite');
}

async function checkFormatless(world){
    const named = handlerNames(world.actions, DISPATCHED_ACTIONS);
    const formatless = [...DISPATCHED_ACTIONS].filter((a) =>
        !named.has(a) || !Object.keys(world.actions[named.get(a)].formats || {}).length);
    assert.deepStrictEqual(formatless.filter((a) => !FORMATLESS[a]), [], 'classify each formatless action');
    assert.deepStrictEqual(Object.keys(FORMATLESS).filter((a) => !formatless.includes(a)), [],
        'declares formats now; drop its FORMATLESS entry');
    const halts = []; let seq = 900000;
    for(const action of formatless){
        for(const value of ['0', ...Object.values(HOSTILE)]){
            for(const width of [1, 4, 12]){
                const r = await runWire(world, action + '|' + Array(width).fill(value).join('|'), value.slice(0, 64), seq++);
                if(r.thrown) halts.push(action + ' x' + width + ' throws: ' + String(r.thrown.message).slice(0, 120));
                for(const h of r.hits) halts.push(action + ' x' + width + ' ' + h.error.slice(0, 160));
            }
        }
    }
    assert.deepStrictEqual(halts, [], 'a wire naming a formatless action halts the block loop');
}

describe('security pattern: one crafted transaction halts every indexer @regression @tier1', function(){
    this.timeout(300000);

    it('enumerates a handler and its formats for every dispatched action that declares any', async function(){
        await withWorld('regtest', checkEnumeration);
    });

    it('drives every dispatched action that declares no format and classifies each one', async function(){
        await withWorld('regtest', checkFormatless);
    });

    it('caps every line a hostile wire echoes, so a CI runner keeps draining the output', async function(){
        await withWorld('regtest', checkLineCap);
    });

    for(const profile of ['regtest', 'mainnet', 'regtest_doge']){
        it('binds no lookup an infinite number from any field (' + profile + ')', async function(){
            await withWorld(profile, checkLeadingInfinity);
        });
    }

    const ran = new Set(); const matched = new Set(); const reach = {};
    for(const profile of PROFILE_NAMES){
        it('no hostile wire field halts the block or reaches the server unstorable (' + profile + ')', async function(){
            const report = await driveProfile(profile);
            ran.add(profile);
            for(const [fmt, status] of Object.entries(report.reach)) (reach[fmt] = reach[fmt] || []).push(status);
            OPEN_INSTANCES.forEach((o, i) => { if(report.findings.some((t) => isOpenEntry(o, profile, t))) matched.add(i); });
            assert.deepStrictEqual(report.baselineThrows, [], 'every baseline wire settles without throwing');
            assert.deepStrictEqual(report.unreached, [], 'every format reaches a database call or a named refusal');
            const unexpected = report.findings.filter((t) => !isOpen(profile, t));
            assert.deepStrictEqual(unexpected, [], unexpected.length + ' crafted transaction(s) halt the block loop');
        });
    }

    it('every open instance still reproduces in some profile', function(){
        if(ran.size !== PROFILE_NAMES.length) this.skip();
        const stale = OPEN_INSTANCES.filter((o, i) => !matched.has(i)).map((o) => o.why);
        assert.deepStrictEqual(stale, [], 'fixed now; drop its OPEN_INSTANCES entry');
    });

    // A throw reachable only on an otherwise valid action is driven only where some ordinary
    // wire gets that far, so a format no profile drives to valid or pending must say why.
    it('every format reaches a valid or pending ordinary wire in some profile, or is classified', function(){
        if(ran.size !== PROFILE_NAMES.length) this.skip();
        const deep = (s) => s === 'valid' || /^pending/.test(s);
        const shallow = Object.keys(reach).filter((fmt) => !reach[fmt].some(deep));
        assert.deepStrictEqual(shallow.filter((fmt) => !NEVER_VALID[fmt]).map((fmt) => fmt + ' (' + reach[fmt][0] + ')'), [],
            'drive the format to valid or classify it in NEVER_VALID');
        assert.deepStrictEqual(Object.keys(NEVER_VALID).filter((fmt) => !shallow.includes(fmt)), [],
            'reaches valid now; drop its NEVER_VALID entry');
    });
});

module.exports = { OPEN_INSTANCES, driveProfile };
