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
 * Scripted differential world for ATTEST_RESULT mirror binding.
 *
 ********************************************************************/

'use strict';

const crypto = require('crypto');

const NETWORK = 'regtest';
const COIN = 'BTC';
const T0 = 1800000000;
const BLOCKS = Array.from({ length: 7 }, (_, i) => ({
    height: 100 + i,
    time: T0 + (i * 600),
}));

const REQUEST_ID = 'd'.repeat(64);

function hash(body) {
    return crypto.createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
}

function request(overrides) {
    return Object.assign({
        request_id: REQUEST_ID,
        action_index: 11,
        provider_id: 'http_get',
        request_status: 'pending',
        deadline_block: 104,
        block_index: 90,
        redundancy: 1,
    }, overrides || {});
}

function response(name, body, overrides) {
    return Object.assign({
        fixture_row: name,
        request_id: REQUEST_ID,
        provider_id: 'http_get',
        status: 'ok',
        response_payload: body,
        response_hash: hash(body),
        meta: '200',
        effective_time: T0 + 1200,
        admit_block_btc: 102,
        certificate_valid: true,
        signer_pubkeys: JSON.stringify(['a'.repeat(64)]),
        signatures: JSON.stringify([{ pubkey: 'a'.repeat(64), sig: '1'.repeat(128) }]),
        widen: 0,
    }, overrides || {});
}

const HONEST = response('honest', 'honest response');
const CLOCKED = response('clocked', 'action clock response', {
    effective_time: BLOCKS.find(b => b.height === 102).time,
    admit_block_btc: null,
});
const COMPETING = response('self-signed-competing', 'competing response', {
    effective_time: HONEST.effective_time - 1,
    certificate: 'redundancy-1-self-signed',
});

// The script says only who had which mirror row at which point. It does not say
// what should bind. The selector adapter supplied by the caller makes that decision.
const FIXTURES = Object.freeze({
    'selective-delivery': {
        description: 'a row reaches hub A nodes and never reaches hub B',
        rows: { honest: HONEST },
        nodes: { N1: 'A', N2: 'B' },
        events: [
            { before: 101, op: 'publish', hub: 'A', row: 'honest', mode: 'gossip' },
        ],
        chain: [{ block: 102, format: 7, row: 'honest' }],
    },
    'late-release': {
        description: 'hub B releases a valid row after its signed admission height',
        rows: { honest: HONEST },
        nodes: { N1: 'A', N2: 'B' },
        events: [
            { before: 101, op: 'publish', hub: 'A', row: 'honest', mode: 'gossip' },
            { before: 104, op: 'publish', hub: 'B', row: 'honest', mode: 'gossip' },
        ],
        chain: [{ block: 102, format: 7, row: 'honest' }],
    },
    'peer-catchup': {
        description: 'one node learns the row through catchup instead of gossip',
        rows: { honest: HONEST },
        nodes: { N1: 'A', N2: 'B' },
        events: [
            { before: 101, op: 'publish', hub: 'A', row: 'honest', mode: 'gossip' },
            { before: 101, op: 'publish', hub: 'B', row: 'honest', mode: 'store' },
            { before: 101, op: 'catchup', node: 'N2', hub: 'B' },
        ],
    },
    'hub-failover': {
        description: 'a node switches hubs and catches up before the row is admissible',
        rows: { honest: HONEST },
        nodes: { N1: 'A', N2: 'B' },
        events: [
            { before: 101, op: 'publish', hub: 'B', row: 'honest', mode: 'gossip' },
            { before: 101, op: 'switch', node: 'N1', hub: 'B' },
            { before: 101, op: 'catchup', node: 'N1', hub: 'B' },
        ],
    },
    'action-time-clock-read': {
        description: 'binding runs before the current block row is committed',
        rows: { clocked: CLOCKED },
        nodes: { N1: 'A', N2: 'B' },
        events: [
            { before: 101, op: 'publish', hub: 'A', row: 'clocked', mode: 'gossip' },
            { before: 101, op: 'publish', hub: 'B', row: 'clocked', mode: 'gossip' },
        ],
    },
    'redundancy-1-self-signed-competing-body': {
        description: 'one hub has a valid competing body with a smaller effective time',
        rows: { honest: HONEST, competing: COMPETING },
        nodes: { N1: 'A', N2: 'B' },
        events: [
            { before: 101, op: 'publish', hub: 'A', row: 'honest', mode: 'gossip' },
            { before: 101, op: 'publish', hub: 'B', row: 'honest', mode: 'gossip' },
            { before: 101, op: 'publish', hub: 'B', row: 'competing', mode: 'gossip' },
        ],
        chain: [
            { block: 102, format: 7, row: 'honest' },
            { block: 102, format: 7, row: 'competing' },
        ],
    },
});

const EXPECTED_DEVELOP_DIVERGENCES = Object.freeze({
    'selective-delivery': 'hub-local absence makes one node bind while the other expires',
    'late-release': 'live delivery time moves the bind block and replay sees the final row from genesis',
    'redundancy-1-self-signed-competing-body': 'the smaller signed effective time selects a different body on hub B',
});

function copy(value) {
    return JSON.parse(JSON.stringify(value));
}

function rowKey(row) {
    return [row.request_id, row.effective_time, row.response_hash].join('|');
}

function makeNode(name, hub, requests) {
    return {
        name,
        hub,
        rows: new Map(),
        requests: requests.map(r => copy(r)),
        outcomes: new Map(),
        committedTimes: new Map(),
    };
}

function deliver(node, row, mode, trace, hub) {
    node.rows.set(rowKey(row), copy(row));
    trace.deliveries.push({ node: node.name, hub, row: row.fixture_row, mode });
}

function applyEvent(world, event) {
    if (event.op === 'publish') {
        const row = world.fixture.rows[event.row];
        if (!row) throw new Error('unknown row ' + event.row);
        world.hubs[event.hub].set(rowKey(row), copy(row));
        if (event.mode === 'gossip') {
            for (const node of Object.values(world.nodes)) {
                if (node.hub === event.hub) deliver(node, row, 'gossip', world.trace, event.hub);
            }
        } else if (event.mode !== 'store') {
            throw new Error('unknown publish mode ' + event.mode);
        }
        return;
    }
    if (event.op === 'switch') {
        world.nodes[event.node].hub = event.hub;
        world.trace.switches.push({ node: event.node, hub: event.hub, before: event.before });
        return;
    }
    if (event.op === 'catchup') {
        const node = world.nodes[event.node];
        const hub = event.hub || node.hub;
        for (const row of world.hubs[hub].values()) deliver(node, row, 'catchup', world.trace, hub);
        return;
    }
    throw new Error('unknown event op ' + event.op);
}

function selectedResponse(items) {
    // certificate_valid is the scripted verdict at mirror_apply's shared verifier seam.
    // The differential is about when an accepted body binds, not the crypto primitive.
    for (const item of items || []) {
        const candidates = item.candidates || [item.response];
        for (const row of candidates) {
            if (row && row.certificate_valid !== false) return row;
        }
    }
    return null;
}

function bind(node, req, block, row) {
    req.request_status = 'fulfilled';
    node.outcomes.set(req.request_id, {
        type: 'bind',
        block: block.height,
        body: row.response_payload,
        hash: row.response_hash,
    });
}

function applyChainActions(node, block, phase, trace) {
    for (const action of (block.actions || [])) {
        const row = action.row;
        const req = node.requests.find(item => item.request_id === row.request_id);
        const valid = action.format === 7 && req && req.request_status === 'pending' &&
            row.certificate_valid !== false && row.status === 'ok' &&
            row.provider_id === req.provider_id && block.height <= Number(req.deadline_block);
        trace.chainActions.push({ phase, node: node.name, block: block.height,
            format: action.format, row: row.fixture_row, valid });
        if (valid) bind(node, req, block, row);
    }
}

function mirrorContext(node, block, phase) {
    return {
        phase,
        node: node.name,
        block: copy(block),
        actionTime: block.time,
        committedBlockTime: node.committedTimes.has(block.height)
            ? node.committedTimes.get(block.height)
            : null,
        currentBlockCommitted: node.committedTimes.has(block.height),
    };
}

function selectItems(node, req, block, selector, context) {
    return selector({
        mirrorRows: [...node.rows.values()].map(copy),
        requestRows: [copy(req)],
        block: copy(block),
        context,
        network: NETWORK,
        coin: COIN,
    });
}

function sweepExpiry(node, block) {
    for (const req of node.requests) {
        if (req.request_status === 'pending' && Number(req.deadline_block) < block.height) {
            req.request_status = 'expired';
            node.outcomes.set(req.request_id, { type: 'expiry', block: block.height, body: null, hash: null });
        }
    }
    node.committedTimes.set(block.height, block.time);
}

function evaluateNode(node, block, selector, phase, trace, chainEra) {
    if (chainEra) applyChainActions(node, block, phase, trace);
    for (const req of node.requests) {
        if (req.request_status !== 'pending') continue;
        const context = mirrorContext(node, block, phase);
        trace.evaluations.push(copy(context));
        const row = selectedResponse(selectItems(node, req, block, selector, context));
        if (row) bind(node, req, block, row);
    }
    sweepExpiry(node, block);
}

// Rows the applier plane offers with no selector in front, in the selector's tie-break order.
function heldRows(node, req) {
    return [...node.rows.values()].filter(row => row.request_id === req.request_id)
        .sort((a, b) => (Number(a.effective_time) - Number(b.effective_time)) ||
            String(a.response_hash).localeCompare(String(b.response_hash)));
}

// Offer rows to the caller's applier adapter in order; the first one it accepts binds.
async function offerRows(node, req, block, rows, applier, plane, phase, trace) {
    for (const row of rows) {
        const verdict = await applier({ row: copy(row), request: copy(req), block: copy(block), node: node.name, phase });
        trace.applies.push({ plane, phase, node: node.name, block: block.height,
            row: row.fixture_row, bound: verdict.bound, code: verdict.code || null });
        if (verdict.bound) {
            bind(node, req, block, row);
            return;
        }
    }
}

// The applied path: 'pipeline' runs selector then applier, 'applier' offers every held row.
async function evaluateNodeApplied(node, block, adapters, phase, trace, chainEra) {
    if (chainEra) applyChainActions(node, block, phase, trace);
    for (const req of node.requests) {
        if (req.request_status !== 'pending') continue;
        let rows;
        if (adapters.plane === 'applier') {
            rows = heldRows(node, req);
        } else {
            const context = mirrorContext(node, block, phase);
            trace.evaluations.push(copy(context));
            rows = [];
            for (const item of selectItems(node, req, block, adapters.selector, context) || [])
                rows.push(...(item.candidates || [item.response]).filter(Boolean));
        }
        await offerRows(node, req, block, rows, adapters.applier, adapters.plane, phase, trace);
    }
    sweepExpiry(node, block);
}

function outcomesOf(node) {
    const out = {};
    for (const req of node.requests) out[req.request_id] = copy(node.outcomes.get(req.request_id) || null);
    return out;
}

function validateFixture(name, fixture) {
    if (!fixture) throw new Error('unknown fixture ' + name);
    if (Object.keys(fixture.nodes || {}).length < 2) throw new Error(name + ' needs at least two nodes');
    for (const event of fixture.events || []) {
        if (!BLOCKS.some(block => block.height === event.before))
            throw new Error(name + ' event is outside the BTC block sequence: ' + event.before);
    }
}

// Build the world; options.chain replaces the fixture's chain script (an empty array mines no v7).
function buildWorld(name, options) {
    const fixture = copy(FIXTURES[name]);
    validateFixture(name, fixture);
    const chain = Array.isArray(options.chain) ? copy(options.chain) : (fixture.chain || []);
    const requests = (fixture.requests || [request()]).map(copy);
    const hubNames = new Set(Object.values(fixture.nodes));
    for (const event of fixture.events) if (event.hub) hubNames.add(event.hub);
    const hubs = Object.fromEntries([...hubNames].map(hub => [hub, new Map()]));
    const nodes = Object.fromEntries(Object.entries(fixture.nodes)
        .map(([node, hub]) => [node, makeNode(node, hub, requests)]));
    const trace = { deliveries: [], switches: [], evaluations: [], chainActions: [], applies: [] };
    const world = { fixture, hubs, nodes, trace, requests };
    world.blocks = BLOCKS.map(block => Object.assign(copy(block), {
        actions: options.chainEra ? chain
            .filter(action => action.block === block.height)
            .map(action => ({ format: action.format, row: copy(fixture.rows[action.row]) })) : [],
    }));
    return world;
}

function replayNode(world, name) {
    const node = makeNode(name, world.nodes[name].hub, world.requests);
    for (const row of world.hubs[node.hub].values()) node.rows.set(rowKey(row), copy(row));
    return node;
}

function liveOutcomes(world) {
    return Object.fromEntries(Object.entries(world.nodes).map(([name, node]) => [name, outcomesOf(node)]));
}

function runFixture(name, selector, options = {}) {
    if (typeof selector !== 'function') throw new TypeError('selector adapter is required');
    const world = buildWorld(name, options);
    const chainEra = options.chainEra === true;
    for (const block of world.blocks) {
        for (const event of world.fixture.events.filter(item => item.before === block.height)) applyEvent(world, event);
        for (const node of Object.values(world.nodes))
            evaluateNode(node, block, selector, 'live', world.trace, chainEra);
    }
    const live = liveOutcomes(world);
    const replay = {};
    for (const name of Object.keys(world.nodes)) {
        const node = replayNode(world, name);
        for (const block of world.blocks) evaluateNode(node, block, selector, 'replay', world.trace, chainEra);
        replay[name] = outcomesOf(node);
    }
    return { name, description: world.fixture.description, live, replay, trace: world.trace };
}

// Async twin of runFixture that binds only through the caller's applier adapter.
async function runFixtureApplied(name, adapters, options = {}) {
    if (typeof adapters.applier !== 'function') throw new TypeError('applier adapter is required');
    if (adapters.plane !== 'applier' && typeof adapters.selector !== 'function')
        throw new TypeError('selector adapter is required for the pipeline plane');
    const world = buildWorld(name, options);
    const chainEra = options.chainEra === true;
    for (const block of world.blocks) {
        for (const event of world.fixture.events.filter(item => item.before === block.height)) applyEvent(world, event);
        for (const node of Object.values(world.nodes))
            await evaluateNodeApplied(node, block, adapters, 'live', world.trace, chainEra);
    }
    const live = liveOutcomes(world);
    const replay = {};
    for (const name of Object.keys(world.nodes)) {
        const node = replayNode(world, name);
        for (const block of world.blocks) await evaluateNodeApplied(node, block, adapters, 'replay', world.trace, chainEra);
        replay[name] = outcomesOf(node);
    }
    return { name, description: world.fixture.description, live, replay, trace: world.trace };
}

function compareResult(result) {
    const entries = [];
    for (const phase of ['live', 'replay']) {
        for (const [node, outcomes] of Object.entries(result[phase])) {
            entries.push({ phase, node, outcomes, canonical: JSON.stringify(outcomes) });
        }
    }
    const reference = entries[0];
    const differences = entries.slice(1).filter(entry => entry.canonical !== reference.canonical)
        .map(entry => ({
            reference: reference.phase + '.' + reference.node,
            compared: entry.phase + '.' + entry.node,
            referenceOutcomes: reference.outcomes,
            comparedOutcomes: entry.outcomes,
        }));
    return { agree: differences.length === 0, entries, differences };
}

module.exports = {
    BLOCKS,
    COIN,
    EXPECTED_DEVELOP_DIVERGENCES,
    FIXTURES,
    NETWORK,
    REQUEST_ID,
    compareResult,
    runFixture,
    runFixtureApplied,
};
