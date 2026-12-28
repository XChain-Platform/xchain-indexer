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
 * XChain Platform Action - SEND: prefetch
 *
 * The reads a SEND makes once per action rather than once per leg:
 * token info, preferences, gated packs, destination balances and the
 * SOURCE-side context every leg shares.
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry');
const { indexIdCreationSuppressed } = require('../../db/index_tables/resolve_only.js');
const { tickMemo, tickOwnKeyActive, inheritedPackListSkipped } = require('./tick_own_key.js');

const TICK_CACHE_GATE = 'tick_cache_null_prototype_activation.TICK_CACHE_NULL_PROTOTYPE_ACTIVATION';
const MALFORMED_SEND_BULK_GATE = 'malformed_send_bulk_activation.MALFORMED_SEND_BULK_ACTIVATION';
const QUERY_CHUNK_SIZE = 500;

function bulkSendDb(handler){
    let db = handler.indexerDb;
    return db && db.transactionConnection != null && typeof db.doQuery === 'function' &&
        (db.constructor.name === 'Database' || db._sendBulkStatements === true);
}

function unique(values){
    return [...new Set(values.filter((value) => value !== null && value !== undefined))];
}

function marks(values){
    return values.map(() => '?').join(',');
}

function chunks(values){
    let out = [];
    for(let offset = 0; offset < values.length; offset += QUERY_CHUNK_SIZE)
        out.push(values.slice(offset, offset + QUERY_CHUNK_SIZE));
    return out;
}

async function loadAddressIds(handler, addresses){
    let db = handler.indexerDb;
    let ids = new Map();
    addresses = unique(addresses);
    if(addresses.length === 0) return ids;

    let rows = [];
    for(const chunk of chunks(addresses))
        rows.push(...await db.doQuery(
            'SELECT id, address FROM index_addresses WHERE address IN (' + marks(chunk) + ')', chunk));
    let requested = new Map();
    for(const address of addresses){
        let key = String(address).toLowerCase();
        if(!requested.has(key)) requested.set(key, []);
        requested.get(key).push(address);
    }
    for(const row of rows){
        let matches = requested.get(String(row.address).toLowerCase()) || [];
        for(const address of matches) ids.set(address, Number(row.id));
    }

    let missingInputs = addresses.filter((address) => !ids.has(address));
    if(missingInputs.length === 0 || indexIdCreationSuppressed(db)) return ids;
    let missingGroups = new Map();
    for(const address of missingInputs){
        let key = String(address).toLowerCase();
        if(!missingGroups.has(key)) missingGroups.set(key, []);
        missingGroups.get(key).push(address);
    }
    let missing = [...missingGroups.values()].map((group) => group[0]);

    let tail = await db.doQuery('SELECT id FROM index_addresses ORDER BY id DESC LIMIT 1');
    let next = tail.length > 0 ? Number(tail[0].id) + 1 : 1;
    let blockIndex = handler.util.isNull(db.blockIndex) ? null : db.blockIndex;
    let pending = [];
    for(const group of missingGroups.values()){
        for(const address of group) ids.set(address, next);
        pending.push([next++, group[0], blockIndex]);
    }
    for(const chunk of chunks(pending))
        await db.doQuery(
            'INSERT IGNORE INTO index_addresses (id, address, block_index) VALUES ' +
            chunk.map(() => '(?, ?, ?)').join(', '), chunk.flat());

    if(typeof db.probeRecoveryPending === 'function' && await db.probeRecoveryPending()){
        for(const address of missing)
            await db.maybeApplyPendingRewards(address, ids.get(address), blockIndex);
    }
    return ids;
}

async function loadPreferences(handler, addresses, data){
    let preferences = {};
    addresses = unique(addresses);
    for(const address of addresses){
        preferences[address] = {
            FEE_PREFERENCE: 2,
            REQUIRE_MEMO: 0,
            DISPENSER_PREFERENCE: 1
        };
    }
    if(addresses.length === 0) return preferences;

    let scope = '';
    let tail = ['valid'];
    if(!handler.util.isNull(data['ACTION_INDEX']) && handler.util.isNumeric(data['ACTION_INDEX'])){
        scope = ' AND a1.action_index < ?';
        tail.push(data['ACTION_INDEX']);
    } else if(!handler.util.isNull(data['BLOCK_INDEX']) && handler.util.isNumeric(data['BLOCK_INDEX'])){
        scope = ' AND t1.block_index < ?';
        tail.push(data['BLOCK_INDEX']);
    }
    let rows = [];
    for(const chunk of chunks(addresses))
        rows.push(...await handler.indexerDb.doQuery(
            `SELECT ia.address, a1.fee_preference, a1.require_memo, a1.dispenser_preference
           FROM addresses a1
           INNER JOIN actions a2 ON a1.action_index=a2.action_index
           INNER JOIN transactions t1 ON t1.tx_index=a2.tx_index
           INNER JOIN index_statuses s1 ON s1.id=a1.status_id
           INNER JOIN index_addresses ia ON ia.id=t1.source_id
          WHERE ia.address IN (` + marks(chunk) + `)
            AND (a2.action_format IS NULL OR a2.action_format!=1)
            AND s1.status=?` + scope + `
          ORDER BY ia.id, a1.action_index ASC`, chunk.concat(tail)));
    let requested = new Map();
    for(const address of addresses){
        let key = String(address).toLowerCase();
        if(!requested.has(key)) requested.set(key, []);
        requested.get(key).push(address);
    }
    for(const row of rows){
        let matches = requested.get(String(row.address).toLowerCase()) || [];
        for(const address of matches){
            let pref = preferences[address];
            pref['FEE_PREFERENCE'] = Number(row.fee_preference);
            pref['REQUIRE_MEMO'] = Number(row.require_memo);
            if(!handler.util.isNull(row.dispenser_preference))
                pref['DISPENSER_PREFERENCE'] = Number(row.dispenser_preference);
        }
    }
    return preferences;
}

// Address ids and preferences in bulk reads when every destination is well formed, and above
// the malformed-destination bulk gate when the rest are present but malformed: those legs fail their
// format check and are written with no address id. Otherwise one read per destination.
async function loadDestinationContext(handler, destinations, data){
    let wellFormed = bulkSendDb(handler)
        ? destinations.filter((address) => handler.util.isCryptoAddress(address))
        : null;
    let bulk = wellFormed !== null && (wellFormed.length === destinations.length ||
        (destinations.every((address) => !handler.util.isNull(address)) &&
            gateRegistry.activeAt(MALFORMED_SEND_BULK_GATE, handler.config['NETWORK'], handler.config['COIN'],
                Number(data['BLOCK_INDEX']), null)));
    if(bulk){
        let accepted = new Set(wellFormed);
        let unregistered = wellFormed.length === destinations.length ? null
            : new Set(destinations.filter((address) => !accepted.has(address)).map(String));
        return {
            addressIds: await loadAddressIds(handler, [data['SOURCE'], ...wellFormed]),
            preferences: await loadPreferences(handler, wellFormed, data),
            unregistered
        };
    }
    let preferences = {};
    for(const destination of destinations)
        preferences[destination] = await handler.indexerDb.getAddressPreferences(
            destination, data['BLOCK_INDEX'], data['ACTION_INDEX']);
    return { addressIds: null, preferences, unregistered: null };
}

function effectiveControllers(rows, subjectIds, atBlock){
    let latest = new Map();
    for(const row of rows){
        let subject = String(row.subject_id);
        if(!latest.has(subject)) latest.set(subject, new Map());
        let classes = latest.get(subject);
        let prior = classes.get(String(row.action_class));
        if(!prior || Number(row.action_index) >= Number(prior.action_index))
            classes.set(String(row.action_class), row);
    }

    let gating = (row) => {
        if(!row) return null;
        if(Number(row.is_unbind) !== 1) return row;
        if(row.cooldown_end_block === null || row.cooldown_end_block === undefined) return null;
        return Number(atBlock) < Number(row.cooldown_end_block) ? row : null;
    };
    let effective = new Map();
    for(const id of subjectIds){
        let classes = latest.get(String(id)) || new Map();
        effective.set(String(id), gating(classes.get('transfer')) || gating(classes.get('all')));
    }
    return effective;
}

async function loadControllerPolicies(handler, addressIds, ticks, data){
    let tickIds = new Map();
    for(const [tick, info] of Object.entries(ticks)){
        if(info && info['TICK_ID'] !== null && info['TICK_ID'] !== undefined)
            tickIds.set(String(tick), Number(info['TICK_ID']));
    }
    let tokenSubjects = unique([...tickIds.values()]);
    let addressSubjects = unique([...addressIds.values()]);
    let actionIndex = data['ACTION_INDEX'];
    let blockIndex = data['BLOCK_INDEX'];
    let scope = '';
    let tail = [];
    if(!handler.util.isNull(actionIndex) && handler.util.isNumeric(actionIndex)){
        scope += ' AND action_index < ?';
        tail.push(actionIndex);
    }
    if(!handler.util.isNull(blockIndex) && handler.util.isNumeric(blockIndex)){
        scope += ' AND block_index <= ?';
        tail.push(blockIndex);
    }
    let fields = 'action_class, action_index, contract_index, is_unbind, cooldown_end_block';
    let tokenRows = [];
    for(const chunk of chunks(tokenSubjects))
        tokenRows.push(...await handler.indexerDb.doQuery(
            'SELECT tick_id AS subject_id, ' + fields +
            ' FROM token_controllers WHERE tick_id IN (' + marks(chunk) +
            ") AND action_class IN ('transfer','all')" + scope +
            ' ORDER BY tick_id, action_index ASC', chunk.concat(tail)));
    let addressRows = [];
    for(const chunk of chunks(addressSubjects))
        addressRows.push(...await handler.indexerDb.doQuery(
            'SELECT address_id AS subject_id, ' + fields +
            ' FROM address_controllers WHERE address_id IN (' + marks(chunk) +
            ") AND action_class IN ('transfer','all')" + scope +
            ' ORDER BY address_id, action_index ASC', chunk.concat(tail)));
    let tokenControllers = effectiveControllers(tokenRows, tokenSubjects, blockIndex);
    let addressControllers = effectiveControllers(addressRows, addressSubjects, blockIndex);
    let noControllers = [...tokenControllers.values(), ...addressControllers.values()]
        .every((row) => row === null);
    return { tickIds, tokenControllers, addressControllers, noControllers };
}

function sameScope(value, expected){
    if(value === null || value === undefined || expected === null || expected === undefined)
        return value === expected;
    return String(value) === String(expected);
}

function tickCacheOwnKeyed(handler, data){
    let config = handler.config;
    return !!config && typeof config['NETWORK'] === 'string' && typeof config['COIN'] === 'string' &&
        gateRegistry.activeAt(TICK_CACHE_GATE, config['NETWORK'], config['COIN'],
            Number(data['BLOCK_INDEX']), null);
}

function createTickCache(handler, data){
    return tickCacheOwnKeyed(handler, data) ? Object.create(null) : {};
}

// Installed onto Send.prototype by index.js; each method runs with `this` bound to the
// handler, exactly as the class method it was.
module.exports = {

    // Token info, address preferences and gated packs for every distinct key the legs name,
    // read once per key. Returns { ticks, preferences, gatedPacks }.
    async prefetchSendContext(sends, data){
        // Get token data for every TICK (reduces duplicated sql queries)
        let ticks = createTickCache(this, data);
        for(let send of sends){
            let tick = send[0];
            if(ticks[tick] === undefined)
                ticks[tick] = await this.indexerDb.getTokenInfo(tick, data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
        }

        // Get address preferences for all destination addresses (used in MEMO requirement check)
        let destinations = [...new Set(sends.map((send) => send[2]))];
        let { addressIds, preferences, unregistered } = await loadDestinationContext(this, destinations, data);

        // Get active gated key hashes for every TICK (reduces duplicated sql queries).
        // The gate is a property of the TICK, not of the leg, so an N-recipient SEND
        // needs O(distinct ticks) queries, not one per leg. Same dedupe pattern as
        // `ticks` and `preferences` above; SEND runs on every ~5s index tick, so the
        // per-leg form scaled per-block DB work with recipient count.
        //
        // A gated FILE stores the tick NAME as its gate ticker, so a caret id (^12) never
        // matches it and the SEND would skip the handoff rule. Once the caret pack-key row
        // is active the lookup is keyed by the name the id resolves to; the result stays
        // stored under the spelling the leg carries, which is what the later phases read.
        let caretKeyed = gateRegistry.activeAt('send_caret_pack_key_activation.SEND_CARET_PACK_KEY_ACTIVATION', this.config['NETWORK'], null, null, data['BLOCK_TIME']);
        // Below the activation the table stays plain for an emission and wherever the TICK
        // cache above is plain. Otherwise it is own-keyed; below the activation it gives a
        // no-packs member name the answer the plain table gave it and looks up every other
        // member name (tick_own_key.js).
        let ownKeyed = tickOwnKeyActive(this.config, data['BLOCK_INDEX']);
        let plainTable = !ownKeyed && (!!data['IS_EMISSION'] || !tickCacheOwnKeyed(this, data));
        let gatedPacks = plainTable ? {} : Object.create(null);
        for(let send of sends){
            let tick = send[0];
            if(gatedPacks[tick] !== undefined) continue;
            if(!ownKeyed && !plainTable && inheritedPackListSkipped(tick)){
                gatedPacks[tick] = [];
                continue;
            }
            let packTick = tick;
            if(caretKeyed && String(tick).substring(0,1) === '^'){
                let info = ticks[tick];
                packTick = (info && info['TICK']) ? info['TICK'] : null;
            }
            gatedPacks[tick] = packTick === null ? [] : await this.indexerDb.getGatedPackThresholds(packTick);
        }

        let bulk = addressIds !== null;
        let policies = bulk
            ? await loadControllerPolicies(this, addressIds, ticks, data)
            : { tickIds: null, tokenControllers: null, addressControllers: null, noControllers: false };
        return { ticks, preferences, gatedPacks, addressIds, unregisteredDestinations: unregistered, bulk, ...policies };
    },

    // The guard runner still executes once per valid leg because its VM verdict may depend on the
    // amount and recipient. Only its immutable policy lookups are served from the two bulk reads
    // above. The wrappers delegate every out-of-scope lookup, including controller emissions, and
    // are restored before settlement writes begin.
    installSendControllerCache(ctx, data){
        if(!ctx.bulk || !ctx.tickIds || !ctx.tokenControllers || !ctx.addressControllers)
            return () => {};
        let db = this.indexerDb;
        let replacements = {
            getTickerId: async (tick) => {
                let key = String(tick);
                if(ctx.tickIds.has(key)) return ctx.tickIds.get(key);
                return replacements.getTickerId.original.call(db, tick);
            },
            getAddressId: async (address) => {
                if(ctx.addressIds.has(address)) return ctx.addressIds.get(address);
                return replacements.getAddressId.original.call(db, address);
            },
            getEffectiveTokenControllerForGuard: async (tickId, actionClass, atBlock, atActionIndex) => {
                let key = String(tickId);
                if(actionClass === 'transfer' && ctx.tokenControllers.has(key) &&
                    sameScope(atBlock, data['BLOCK_INDEX']) && sameScope(atActionIndex, data['ACTION_INDEX']))
                    return ctx.tokenControllers.get(key);
                return replacements.getEffectiveTokenControllerForGuard.original.call(
                    db, tickId, actionClass, atBlock, atActionIndex);
            },
            getEffectiveAddressControllerForGuard: async (addressId, actionClass, atBlock, atActionIndex) => {
                let key = String(addressId);
                if(actionClass === 'transfer' && ctx.addressControllers.has(key) &&
                    sameScope(atBlock, data['BLOCK_INDEX']) && sameScope(atActionIndex, data['ACTION_INDEX']))
                    return ctx.addressControllers.get(key);
                return replacements.getEffectiveAddressControllerForGuard.original.call(
                    db, addressId, actionClass, atBlock, atActionIndex);
            }
        };
        let originals = [];
        for(const [name, replacement] of Object.entries(replacements)){
            let own = Object.prototype.hasOwnProperty.call(db, name);
            let original = db[name];
            replacement.original = original;
            originals.push({ name, own, original });
            db[name] = replacement;
        }
        return () => {
            for(const entry of originals){
                if(entry.own) db[entry.name] = entry.original;
                else delete db[entry.name];
            }
        };
    },

    // Gated-file handoff rule: the destination's PRE-SEND balance, snapshotted once here,
    // before any leg of this action settles. Scoping by (BLOCK_INDEX, ACTION_INDEX)
    // is what makes the snapshot base right: it includes every preceding
    // transaction in the block AND every preceding action in this transaction, so
    // two SEND actions of the same tick in one transaction COMPOUND rather than
    // both reading the pre-transaction balance. Validating against pre-tx state
    // would reopen the split-the-amount bypass one level up.
    //
    // Only fetched when the tick actually has gated packs: an ungated SEND must not
    // pay for a destination-balance read on every leg.
    async loadDestinationBalances(sends, gatedPacks, data){
        if(bulkSendDb(this)){
            let destinations = unique(sends.filter((send) => (gatedPacks[send[0]] || []).length > 0)
                .map((send) => send[2]));
            let balances = {};
            for(const destination of destinations) balances[destination] = {};
            if(destinations.length === 0) return balances;

            let scope = '';
            let tail = [];
            if(!this.util.isNull(data['ACTION_INDEX']) && this.util.isNumeric(data['ACTION_INDEX'])){
                scope = ' AND m.action_index < ?';
                tail.push(data['ACTION_INDEX']);
            } else if(!this.util.isNull(data['BLOCK_INDEX']) && this.util.isNumeric(data['BLOCK_INDEX'])){
                scope = ' AND a.block_index <= ?';
                tail.push(data['BLOCK_INDEX']);
            }
            let sql = (table, chunk) => `SELECT ia.address, m.tick_id, m.amount
                FROM ${table} m
                INNER JOIN actions a ON a.action_index=m.action_index
                INNER JOIN tokens t ON t.tick_id=m.tick_id
                INNER JOIN index_addresses ia ON ia.id=m.address_id
                WHERE ia.address IN (` + marks(chunk) + ')' + scope;
            let credits = [];
            let debits = [];
            for(const chunk of chunks(destinations)){
                credits.push(...await this.indexerDb.doQuery(sql('credits', chunk), chunk.concat(tail)));
                debits.push(...await this.indexerDb.doQuery(sql('debits', chunk), chunk.concat(tail)));
            }
            let creditTicks = new Map();
            let requested = new Map();
            for(const address of destinations){
                let key = String(address).toLowerCase();
                if(!requested.has(key)) requested.set(key, []);
                requested.get(key).push(address);
            }
            for(const row of credits){
                let matches = requested.get(String(row.address).toLowerCase()) || [];
                for(const address of matches){
                    let key = address + '\0' + row.tick_id;
                    creditTicks.set(key, true);
                    balances[address][row.tick_id] = this.util.bcadd(
                        balances[address][row.tick_id] || 0, row.amount, 18);
                }
            }
            for(const row of debits){
                let matches = requested.get(String(row.address).toLowerCase()) || [];
                for(const address of matches){
                    let key = address + '\0' + row.tick_id;
                    if(!creditTicks.has(key)) continue;
                    balances[address][row.tick_id] = this.util.bcsub(
                        balances[address][row.tick_id] || 0, row.amount, 18);
                }
            }
            return balances;
        }
        let destBalances = {};
        for(let send of sends){
            let [tick, , destination] = send;
            if((gatedPacks[tick] || []).length === 0) continue;
            if(destBalances[destination] !== undefined) continue;
            destBalances[destination] = await this.indexerDb.getAddressBalances(
                destination, null, data['BLOCK_INDEX'], data['ACTION_INDEX']);
        }
        return destBalances;
    },

    // The SOURCE-side context every leg shares: its balances, the GAS token and its GAS balance,
    // its sleeping state, and the per-tick memo tables the leg checks fill in as they go.
    async loadSourceContext(data){
        // Get source address balances
        let balances = await this.indexerDb.getAddressBalances(data['SOURCE'], null, data['BLOCK_INDEX'], data['ACTION_INDEX']);

        // Controller-bound token gas context. A SEND of a token whose `transfer` class is bound to
        // a controller runs that contract's `guard` before settling; the SOURCE pays the (bounded)
        // guard gas. Load the SOURCE's GAS balance once so a multi-send debits it cumulatively
        // across controlled legs (maybeRunControllerGuard reserves the ceiling against it).
        let gasTick      = this.config['GAS'];
        let gasInfo      = await this.indexerDb.getTokenInfo(gasTick, data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
        // Keep the legacy independent snapshots without issuing the same balance read
        // twice. Only the GAS key is consumed from this clone.
        let gasBalances  = Object.assign({}, balances);

        // SOURCE sleeping-state check is byte-identical for every leg (same SOURCE, same
        // BLOCK_INDEX, tick arg null), so run it once here instead of once per leg. Read-only,
        // so hoisting it out of the loop does not change any leg's validation outcome; each leg
        // still gates on it under its own !error guard below. Same motive as the ticks/
        // preferences/gatedKeyHashes dedupe above: SEND runs on every ~5s index tick and the
        // per-leg form scaled per-block DB work with recipient count.
        let sourceActionAllowed = await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']);

        // Memoize the TICK sleeping-state check per distinct tick. The check depends only on
        // (TICK, BLOCK_INDEX); BLOCK_INDEX is fixed for the tx, so a repeated tick reuses the
        // first result. A multi-send of the same tick to N recipients now costs one query, not N.
        let tickActionAllowed = tickMemo(this.config, data['BLOCK_INDEX']);

        // Memoize the SOURCE-side allow/block-list check per distinct tick, same motive.
        // It depends only on (SOURCE, TICK): SOURCE is fixed for the whole action (send is
        // an alias of data and only TICK/AMOUNT/DESTINATION are re-set per leg), and the
        // call passes no block_index, so the answer cannot change across legs of one tick.
        // Each miss costs a getTokenInfo plus up to two getList reads, so a Multi-Send
        // (Brief) to N recipients was paying up to 3N round-trips for one answer.
        let sourceTickAllowed = tickMemo(this.config, data['BLOCK_INDEX']);

        // A SEND cannot edit token policy or list membership, so all destinations for
        // one tick can share the policy read while retaining their own membership checks.
        let destTickPolicy = new Map();

        return { balances, gasTick, gasInfo, gasBalances, sourceActionAllowed, tickActionAllowed, sourceTickAllowed, destTickPolicy };
    }
};
