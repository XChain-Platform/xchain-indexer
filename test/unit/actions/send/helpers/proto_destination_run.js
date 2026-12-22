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
// One SEND on the batched-statement path, reduced to its verdict and the shared prototypes it
// leaves behind. Run as a script it judges one SEND in a fresh process and prints that as JSON.

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const { destination, runCappedSend } = require('./capped_send_world.js');

// Own property names of every object a DESTINATION key could reach through a plain table.
function sharedState(){
    const names = (object) => Object.getOwnPropertyNames(object).sort();
    const inherited = [];
    for(const key in {}) inherited.push(key);
    return {
        objectPrototype: names(Object.prototype),
        objectConstructor: names(Object),
        toString: names(Object.prototype.toString),
        inherited
    };
}

// Judge one SEND: `params` may name D0 or D1 for a registered-shape destination.
async function judgeSend({ params, emission = false }){
    const wire = params.map((p) => (p === 'D0' ? destination(0) : p === 'D1' ? destination(1) : p));
    try {
        const out = await runCappedSend([], { params: wire, format: Number(wire[0]), emission });
        return { threw: null, status: out.status, rows: out.rows.map((row) => row.status) };
    } catch(e){
        return { threw: e.constructor.name + ': ' + e.message, status: null, rows: [] };
    }
}

module.exports = { sharedState, judgeSend };

if(require.main === module){
    judgeSend(JSON.parse(process.argv[2])).then((verdict) => {
        process.stdout.write(JSON.stringify({ verdict, shared: sharedState() }) + '\n');
    });
}
