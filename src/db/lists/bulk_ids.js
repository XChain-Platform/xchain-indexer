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
 * XChain Indexer - Address ids for many list items at once
 *
 * The bulk forms of getAddressId, resolveAddressRef and createAddress. Each answers what
 * the single form answers for every item, and new ids are assigned in the same order, in a
 * few statements per CHUNK items instead of up to five statements per item.
 *
 ********************************************************************/

'use strict';

const { CANONICAL_CARET_ID } = require('../shared.js');
const { fitsUtf8mb3 } = require('../utf8mb3.js');
const { indexIdCreationSuppressed } = require('../index_tables/resolve_only.js');

const CHUNK = 500;
const ADDRESS_MAX_CHARS = 120;

const ID_BY_ADDRESS = 'SELECT id FROM index_addresses WHERE `address`=? LIMIT 1';
const ID_BY_ID      = 'SELECT id FROM index_addresses WHERE id=? AND block_index IS NOT NULL LIMIT 1';
const ADDRESS_BY_ID = 'SELECT address FROM index_addresses WHERE id=? AND block_index IS NOT NULL LIMIT 1';

// Only inside a block's own transaction, and never while the genesis cache answers lookups.
function canReadInBulk(db){
    return db.transactionConnection != null && db._internCache === null && !indexIdCreationSuppressed(db);
}

function chunksOf(values){
    let out = [];
    for(let i = 0; i < values.length; i += CHUNK) out.push(values.slice(i, i + CHUNK));
    return out;
}

// Run one lookup per value inside shared statements. The lookup stays word for word the one
// the single form runs, so the server compares each value exactly as it does there.
async function lookupEach(db, lookup, values){
    let found = new Map();
    for(let chunk of chunksOf([...new Set(values)])){
        let query = chunk.map((_, n) => 'SELECT ' + n + ' AS n, (' + lookup + ') AS v').join(' UNION ALL ');
        for(let row of await db.doQuery(query, chunk)) found.set(chunk[Number(row.n)], row.v);
    }
    return found;
}

function caretId(text){
    return text[0] === '^' && CANONICAL_CARET_ID.test(text.slice(1)) ? text.slice(1) : null;
}

// getAddressId for every text: Map of text => id or null.
async function addressIds(db, texts){
    let byId      = await lookupEach(db, ID_BY_ID, texts.map(caretId).filter((id) => id !== null));
    let byAddress = await lookupEach(db, ID_BY_ADDRESS,
        texts.filter((text) => caretId(text) === null && fitsUtf8mb3(text)));
    let ids = new Map();
    for(let text of texts){
        let id = caretId(text) === null ? byAddress.get(text) : byId.get(caretId(text));
        ids.set(text, id === null || id === undefined ? null : Number(id));
    }
    return ids;
}

// The stored address behind each id text, as resolveAddressRef('^' + id) reads it.
async function addressesById(db, ids){
    return lookupEach(db, ADDRESS_BY_ID, ids);
}

// The first spelling of each address the unique key would keep: the key ignores letter case,
// accents and trailing spaces, so later spellings resolve to the first one's row.
async function firstSpellings(db, texts){
    let items = texts.map((_, n) => 'SELECT ' + n + ' AS n, CONVERT(? USING utf8) COLLATE utf8_general_ci AS a').join(' UNION ALL ');
    let rows  = await db.doQuery('SELECT MIN(n) AS n FROM (' + items + ') i GROUP BY a ORDER BY n', texts);
    return rows.map((row) => texts[Number(row.n)]);
}

// Create the missing addresses of one chunk with the dense ids the single form would assign.
async function createMissing(db, missing){
    let fresh = await firstSpellings(db, missing);
    let next  = await db.getNextAddressId();
    let block = db.util.isNull(db.blockIndex) ? null : db.blockIndex;
    await db.doQuery('INSERT IGNORE INTO index_addresses (`id`, `address`, `block_index`) values ' +
        fresh.map(() => '(?, ?, ?)').join(', '), fresh.flatMap((address, n) => [next + n, address, block]));
}

// createAddress for every item, in order: Map of item => id or null.
async function createAddressIds(db, items){
    let ids = new Map();
    for(let chunk of chunksOf(items)){
        let texts   = chunk.map((item) => db.util.isNull(item) ? null : String(item).substring(0, ADDRESS_MAX_CHARS));
        let named   = [...new Set(texts.filter((text) => text !== null))];
        let known   = await addressIds(db, named);
        let missing = named.filter((text) => known.get(text) === null && text[0] !== '^' && fitsUtf8mb3(text));
        // Staged recovery rewards attach to an address as it is created, so keep that one by one.
        if(missing.length > 0 && await db.probeRecoveryPending()){
            for(let item of chunk) ids.set(item, await db.createAddress(item));
            continue;
        }
        if(missing.length > 0){
            await createMissing(db, missing);
            let place = new Map();
            for(let [text, id] of await addressIds(db, missing)){
                known.set(text, id);
                if(!place.has(String(id))) place.set(String(id), texts.indexOf(text));
            }
            // A repeated ^<id> can occur on both sides of the address it names, so resolve
            // each occurrence at its own position instead of caching one answer by spelling.
            chunk.forEach((item, n) => {
                let text = texts[n];
                let ref = text === null || known.get(text) !== null ? null : caretId(text);
                let id = ref !== null && place.get(ref) < n ? Number(ref) : known.get(text);
                ids.set(item, text === null ? null : id);
            });
            continue;
        }
        chunk.forEach((item, n) => ids.set(item, texts[n] === null ? null : known.get(texts[n])));
    }
    return ids;
}

module.exports = { canReadInBulk, addressIds, addressesById, createAddressIds };
