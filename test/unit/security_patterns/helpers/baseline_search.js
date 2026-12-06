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
 * test/unit/security_patterns/helpers/baseline_search.js
 *
 * The deepest ordinary wire for one declared format. Starting from the name-based baseline,
 * each refusal that names a field has that slot retried with a fixed pool of ordinary
 * values, and a refusal that names none has every slot retried, keeping any value that
 * moves the handler further: to a later named field, to pending, or to valid. A throw only
 * an ordinary, otherwise valid action reaches is then inside what the hostile sweep drives.
 *
 ********************************************************************/

'use strict';

const { baselineFor } = require('./wire_vectors.js');

const ROUNDS = 6;

function candidates(world, version){
    return ['0', '1', '2', String(version), '', 'TEST', 'OTHER', 'BTC', 'DOGE', '100', '1000',
        '1900000000', world.source, world.destination, 'c'.repeat(64), 'm', '1,2', 'TEST,OTHER'];
}

function wireOf(action, values, slot = -1, value = null){
    return action + '|' + values.map((v, i) => (i === slot ? value : v)).join('|');
}

// How far a status got: valid beats pending beats a refusal naming a later field.
function depth(fields, status){
    const text = String(status || '');
    if(text === 'valid') return 1000;
    if(/^pending/.test(text)) return 900;
    const named = /^invalid:\s*([A-Z][A-Z0-9_]*)\b/.exec(text);
    const at = named ? fields.lastIndexOf(named[1]) : -1;
    return at >= 0 ? 10 + at : 5;
}

function namedSlot(fields, status){
    const named = /^invalid:\s*([A-Z][A-Z0-9_]*)\b/.exec(String(status || ''));
    const at = named ? fields.indexOf(named[1]) : -1;
    return at > 0 ? [at] : null;
}

async function tryValues(world, f, values, slots, run){
    let best = null;
    for(const slot of slots){
        for(const value of candidates(world, f.version)){
            if(value === values[slot]) continue;
            const r = await run(wireOf(f.action, values, slot, value));
            if(r.thrown) continue;
            const d = depth(f.fields, r.status);
            if(!best || d > best.depth) best = { depth: d, slot, value, status: r.status };
            if(d >= 1000) return best;
        }
    }
    return best;
}

// Returns { values, status } for the deepest ordinary wire found within ROUNDS steps.
async function deepestBaseline(world, f, run){
    const values = f.fields.map((field) => baselineFor(field, f.version, world.destination, f.action));
    let r = await run(wireOf(f.action, values));
    if(r.thrown) return { values, status: r.status, thrown: r.thrown };
    let current = depth(f.fields, r.status); let status = r.status;
    for(let round = 0; round < ROUNDS && current < 900; round++){
        const all = f.fields.map((_, i) => i).filter((i) => i > 0);
        const named = namedSlot(f.fields, status);
        let best = named ? await tryValues(world, f, values, named, run) : null;
        if(!best || best.depth <= current) best = await tryValues(world, f, values, all, run);
        if(!best || best.depth <= current) break;
        values[best.slot] = best.value; current = best.depth; status = best.status;
    }
    return { values, status, thrown: null };
}

module.exports = { deepestBaseline, depth, wireOf };
