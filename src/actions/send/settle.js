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
 * XChain Platform Action - SEND: settle
 *
 * Records each leg with its final status, stages its ledger rows, and
 * closes the action once every leg has settled.
 *
 ********************************************************************/

const { getLogger } = require('../../observability/index.js');
const { logField } = require('../../util/log_field.js');
const { recordProbeLegVerdict } = require('./leg_verdicts.js');
const { legOrdinal } = require('../../db/leg_ordinal.js');
const ledgerPrecision = require('../../consensus/ledger_amount_precision_gate.js');
const xchainFeeLane = require('../../consensus/xchain_fee_lane.js');
const { isRepresentableAmount } = require('../../utility/validation/amount_representability_gate.js');

const QUERY_CHUNK_SIZE = 500;

// Whether a valid leg has a positive on-grid amount and an empty DESTINATION. A wire leg of
// that shape is refused at every height; zero and off-grid amounts keep their legacy verdicts.
function creditsNoHolder(util, send, info){
    if(send['DESTINATION'] !== '' || !info)
        return false;
    let amount = util.safeToString(send['AMOUNT']);
    return isRepresentableAmount(info['DECIMALS'], amount) && util.bcgt(amount, 0);
}

function marks(count, width){
    let row = '(' + new Array(width).fill('?').join(', ') + ')';
    return new Array(count).fill(row).join(', ');
}

function unique(values){
    return [...new Set(values.filter((value) => value !== null && value !== undefined))];
}

function chunks(values){
    let out = [];
    for(let offset = 0; offset < values.length; offset += QUERY_CHUNK_SIZE)
        out.push(values.slice(offset, offset + QUERY_CHUNK_SIZE));
    return out;
}

function tokenInfo(ctx, tick){
    if(ctx.ticks[tick]) return ctx.ticks[tick];
    if(ctx.gasInfo && String(ctx.gasInfo['TICK']) === String(tick)) return ctx.gasInfo;
    return null;
}

// A malformed destination kept on the batched path above its independent gate, recorded with no id
function unregisteredDestination(ctx, row){
    return Boolean(ctx.unregisteredDestinations && ctx.unregisteredDestinations.has(String(row['DESTINATION'])));
}

async function memoIds(handler, rows){
    let db = handler.indexerDb;
    let memos = unique(rows.map((row) => row['MEMO']).filter((memo) => !handler.util.isNull(memo)));
    let ids = new Map();
    if(memos.length === 0) return ids;
    let load = async () => {
        let found = [];
        for(const chunk of chunks(memos))
            found.push(...await db.doQuery(
                'SELECT id, memo FROM index_memos WHERE memo IN (' + chunk.map(() => '?').join(',') + ')', chunk));
        return found;
    };
    for(const row of await load()) ids.set(String(row.memo), Number(row.id));
    let missing = memos.filter((memo) => !ids.has(String(memo)));
    if(missing.length > 0){
        for(const chunk of chunks(missing))
            await db.doQuery('INSERT IGNORE INTO index_memos (memo) VALUES ' + marks(chunk.length, 1), chunk);
        for(const row of await load()) ids.set(String(row.memo), Number(row.id));
    }
    return ids;
}

async function writeSendRows(handler, ctx){
    let db = handler.indexerDb;
    let rows = ctx.sendRows || [];
    if(rows.length === 0) return;
    let existing = await db.doQuery('SELECT action_index FROM sends WHERE action_index=? LIMIT 1',
        [rows[0]['ACTION_INDEX']]);
    if(existing.length > 0){
        for(const [ordinal, row] of rows.entries()){
            if(unregisteredDestination(ctx, row)) await db.createUnregisteredSend(row, ordinal);
            else await db.createSend(row);
        }
        return;
    }

    rows = rows.map((row) => db.normalizeDataValues(Object.assign({}, row)));
    let memos = await memoIds(handler, rows);
    let statusIds = new Map();
    for(const status of unique(rows.map((row) => row['STATUS'])))
        statusIds.set(String(status), await db.createStatus(status));
    let tickIds = new Map();
    for(const tick of unique(rows.map((row) => row['TICK']))){
        let info = tokenInfo(ctx, tick);
        tickIds.set(String(tick), info ? info['TICK_ID'] : await db.createTicker(tick));
    }
    ctx.indexTickIds = tickIds;

    let values = rows.map((row, ordinal) => {
        let tickId = tickIds.get(String(row['TICK']));
        let addressId = ctx.addressIds.get(String(row['DESTINATION']));
        if(addressId === undefined && unregisteredDestination(ctx, row))
            addressId = null;
        return {
            tickId,
            addressId,
            amount: row['AMOUNT'],
            memoId: handler.util.isNull(row['MEMO']) ? null : memos.get(String(row['MEMO'])),
            statusId: statusIds.get(String(row['STATUS'])),
            actionIndex: row['ACTION_INDEX'],
            ordinal: legOrdinal(ordinal)
        };
    });
    for(const chunk of chunks(values)){
        let args = chunk.flatMap((row) => [row.tickId, row.addressId, row.amount, row.memoId,
            row.statusId, row.actionIndex, row.ordinal]);
        await db.doQuery(
            'INSERT INTO sends (tick_id, destination_id, amount, memo_id, status_id, action_index, leg_ordinal) VALUES ' +
            marks(chunk.length, 7), args);
    }
}

// Above the ledger key merge gate the batched rows merge by the ids prefetched for each
// spelling, so this writer stores the one row per address and token the per-row writer does.
function consolidated(handler, ctx, records){
    if(!handler.util.ledgerKeyMergeActive(handler.indexerDb))
        return handler.util.consolidateLedgerRecords(records);
    let tickIds = new Map(),
        addressIds = new Map();
    for(const [tick, , address] of records){
        let info = tokenInfo(ctx, tick);
        tickIds.set(String(tick), info ? info['TICK_ID'] : null);
        addressIds.set(String(address), ctx.addressIds.get(String(address)));
    }
    return handler.util.consolidateLedgerRecordsById(records, tickIds, addressIds);
}

function ledgerRows(handler, ctx, records, sign){
    let rows = [];
    for(const [tick, amount, address] of consolidated(handler, ctx, records)){
        let info = tokenInfo(ctx, tick);
        let scale = ledgerPrecision.ledgerWriteScale(
            ledgerPrecision.isLedgerAmountPrecisionActive(handler.indexerDb.blockIndex,
                handler.config['NETWORK'], handler.config['COIN']) ? null : info['DECIMALS'],
            handler.indexerDb.blockIndex, handler.config['NETWORK'], handler.config['COIN']);
        let stored = handler.util.bcstr(handler.util.bcadd(amount, 0, scale));
        rows.push({
            tick,
            tickId: info['TICK_ID'],
            address,
            addressId: ctx.addressIds.get(String(address)),
            amount: stored,
            sign
        });
    }
    return rows;
}

async function refreshBalances(handler, rows){
    let db = handler.indexerDb;
    let keys = new Map();
    for(const row of rows) keys.set(row.addressId + '\0' + row.tickId, row);
    let pairs = [...keys.values()];
    let current = [];
    for(const chunk of chunks(pairs))
        current.push(...await db.doQuery(
            'SELECT address_id, tick_id, amount FROM balances WHERE (address_id, tick_id) IN (' +
            marks(chunk.length, 2) + ')', chunk.flatMap((row) => [row.addressId, row.tickId])));
    let amounts = new Map();
    for(const row of current)
        amounts.set(row.address_id + '\0' + row.tick_id, String(row.amount));
    for(const row of rows){
        let key = row.addressId + '\0' + row.tickId;
        let prior = amounts.get(key) || '0';
        amounts.set(key, handler.util.bcstr(handler.util.bcadd(
            prior, row.sign > 0 ? row.amount : handler.util.bcsub(0, row.amount, 18), 18)));
    }

    let upserts = [];
    let deletes = [];
    for(const row of pairs){
        let amount = amounts.get(row.addressId + '\0' + row.tickId);
        if(amount==0) deletes.push(row);
        else upserts.push([row.tickId, row.addressId, amount]);
    }
    for(const chunk of chunks(upserts))
        await db.doQuery('INSERT INTO balances (tick_id, address_id, amount) VALUES ' + marks(chunk.length, 3) +
            ' ON DUPLICATE KEY UPDATE amount=VALUES(amount)', chunk.flat());
    for(const chunk of chunks(deletes))
        await db.doQuery('DELETE FROM balances WHERE (address_id, tick_id) IN (' + marks(chunk.length, 2) + ')',
            chunk.flatMap((row) => [row.addressId, row.tickId]));
}

async function writeLedgerRows(handler, data, ctx){
    let db = handler.indexerDb;
    await handler.util.assertControllerCompleteness(db, data, ctx.debits);
    let existingCredits = await db.doQuery('SELECT action_index FROM credits WHERE action_index=? LIMIT 1', [data['ACTION_INDEX']]);
    let existingDebits = await db.doQuery('SELECT action_index FROM debits WHERE action_index=? LIMIT 1', [data['ACTION_INDEX']]);
    if(existingCredits.length > 0 || existingDebits.length > 0){
        await handler.util.processTransactionLedgerChanges(db, data, ctx.credits, ctx.debits);
        return false;
    }

    // Burned guard gas is credited here as the per-row writer does; no leg prefetched that address
    let credited = xchainFeeLane.withBurnCredits(handler.util, handler.config, data, ctx.credits, ctx.debits);
    for(const [, , address] of credited.slice(ctx.credits.length))
        if(!ctx.addressIds.has(String(address)))
            ctx.addressIds.set(String(address), await db.createAddress(address));
    let credits = ledgerRows(handler, ctx, credited, 1);
    let debits = ledgerRows(handler, ctx, ctx.debits, -1);
    for(const chunk of chunks(credits))
        await db.doQuery('INSERT INTO credits (amount, action_index, address_id, tick_id) VALUES ' +
            marks(chunk.length, 4), chunk.flatMap((row) => [row.amount, data['ACTION_INDEX'], row.addressId, row.tickId]));
    for(const chunk of chunks(debits))
        await db.doQuery('INSERT INTO debits (amount, action_index, address_id, tick_id) VALUES ' +
            marks(chunk.length, 4), chunk.flatMap((row) => [row.amount, data['ACTION_INDEX'], row.addressId, row.tickId]));

    let ledger = credits.concat(debits);
    if(db._smtTouched){
        let addressIds = unique(ledger.map((row) => row.addressId));
        let tickIds = unique(ledger.map((row) => row.tickId));
        let names = await db.smtTouchNames(addressIds, tickIds);
        for(const row of ledger){
            let canonAddr = names.addresses.get(row.addressId);
            let canonTick = names.ticks.get(row.tickId);
            if(canonAddr != null && canonAddr !== '' && canonTick != null && canonTick !== '')
                db._smtTouched.add(canonAddr + '\t' + canonTick);
        }
    }
    await refreshBalances(handler, ledger);
    return true;
}

async function writeMappings(handler, data, ctx){
    let db = handler.indexerDb;
    let existing = await db.doQuery('SELECT id FROM mappings_actions WHERE action_index=? LIMIT 1', [data['ACTION_INDEX']]);
    if(existing.length > 0){
        await handler.mapper.createMappings(data);
        return;
    }
    let addresses = unique(Object.keys(handler.util.getAddressesList()))
        .map((address) => ctx.addressIds.get(String(address))).filter((id) => id !== undefined);
    let ticks = unique(handler.util.getTickersList())
        .map((tick) => {
            let info = tokenInfo(ctx, tick);
            return info ? info['TICK_ID'] : ctx.indexTickIds.get(String(tick));
        }).filter((id) => id !== undefined && id !== null);
    let rows = addresses.map((id) => [data['ACTION_INDEX'], 2, id])
        .concat(ticks.map((id) => [data['ACTION_INDEX'], 1, id]));
    for(const chunk of chunks(rows))
        await db.doQuery('INSERT INTO mappings_actions (action_index, type_id, id) VALUES ' +
            marks(chunk.length, 3), chunk.flat());
}

// Installed onto Send.prototype by index.js; each method runs with `this` bound to the
// handler, exactly as the class method it was.
module.exports = {

    // Settle one leg: debit its AMOUNT, record its final status, and on a valid leg stage the
    // credit, the debit and any guard gas billed to SOURCE
    async settleSendLeg(send, tokenInfo, data, ctx, error, guard){
        let { guardFee, sameTick, singleView } = guard;

        // Refuse a wire leg with an empty DESTINATION; an emitted leg waits for the required-fields gate
        if(!error && !data['IS_EMISSION'] && creditsNoHolder(this.util, send, tokenInfo))
            error = 'invalid: DESTINATION (required)';

        // Adjust balances to reduce by SEND AMOUNT
        if(!error)
            ctx.balances = this.util.debitBalances(ctx.balances, tokenInfo['TICK_ID'], send['AMOUNT']);

        // Determine final status
        let status = (error) ? error : 'valid';
        data['STATUS'] = send['STATUS'] = status;

        // Read-only pre-flight only: keep this leg's own verdict (see recordProbeLegVerdict)
        recordProbeLegVerdict(data, send, status);

        getLogger().info("\t SEND : " + logField(send['TICK']) + ' : ' + this.util.logAmount(send['AMOUNT']) + ' : ' + logField(send['DESTINATION']) + ' : '+ logField(data['STATUS']));

        if(ctx.bulk)
            ctx.sendRows.push(Object.assign({}, send));
        else
            await this.indexerDb.createSend(send);

        this.util.addAddressTicker(data['SOURCE'], send['TICK']);

        // If this was a valid transaction, then add records to the credits and debits array
        if(status=='valid'){

            // Store the DESTINATION and TICK in addresses list
            this.util.addAddressTicker(send['DESTINATION'], send['TICK']);

            // Add ticker and amount to debits array
            ctx.debits.push([send['TICK'], send['AMOUNT'], send['SOURCE']]);

            // Add ticker, amount, and destination to credits array
            ctx.credits.push([send['TICK'], send['AMOUNT'], send['DESTINATION']]);

            // Bill the controller-guard gas to SOURCE (in GAS). Reduce the
            // in-memory GAS balance so a later controlled leg in this same
            // multi-send sees the spend when it re-checks its reservation.
            if(this.util.bcgt(guardFee, 0)){
                this.util.billGuardGas(ctx.debits, ctx.gasTick, guardFee, send['SOURCE'], data);
                this.util.addAddressTicker(send['SOURCE'], ctx.gasTick);
                if(ctx.gasInfo){
                    // Share the amount view for GAS legs and, after activation, every leg.
                    if(sameTick || singleView)
                        ctx.balances = this.util.debitBalances(ctx.balances, ctx.gasInfo['TICK_ID'], guardFee);
                    else
                        ctx.gasBalances = this.util.debitBalances(ctx.gasBalances, ctx.gasInfo['TICK_ID'], guardFee);
                }
            }
        }
    },

    // Close the action once every leg has settled: apply the staged ledger rows, refresh the
    // touched balances and supplies, write the mappings and let the sends trigger dispensers
    async finishSend(data, ctx){
        if(ctx.bulk){
            await writeSendRows(this, ctx);
            let refreshed = await writeLedgerRows(this, data, ctx);
            if(!refreshed){
                let addresses = Object.keys(this.util.getAddressesList());
                await this.indexerDb.updateBalances(addresses);
            }
            await this.indexerDb.updateTokens(this.util.getTickersList());
            await writeMappings(this, data, ctx);
            await this.util.processDispenserSends(this.actions, this.indexerDb, data);
            return;
        }
        // Process any transaction ledger changes (credits / debits)
        await this.util.processTransactionLedgerChanges(this.indexerDb, data, ctx.credits, ctx.debits);

        // Get a list of tickers & addresses
        let tickers   = this.util.getTickersList(),
            addresses = Object.keys(this.util.getAddressesList());

        // Update address balances and token supply. updateTokens is required because a
        // controller guardFee is burned as a GAS debit with no offsetting credit (above);
        // tokens.supply (GAS) must be recomputed from the ledger or the per-block sanityCheck
        // (ledger == supply == balances) trips and halts the indexer. Mirrors the other
        // guarded handlers (order.js/swap.js/dispenser/settle.js) and execute.js.
        await this.indexerDb.updateBalances(addresses);
        await this.indexerDb.updateTokens(tickers);

        // Create action mappings
        await this.mapper.createMappings(data);

        // Check if any sends triggered dispensers
        await this.util.processDispenserSends(this.actions, this.indexerDb, data);
    }
};
