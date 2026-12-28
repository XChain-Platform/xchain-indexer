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
 * XChain Indexer - Database mixin: misc
 * 
 * The queries whose table is a caller-supplied parameter, so they belong to no one
 * DDL family. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const ledgerPrecision = require('../../consensus/ledger_amount_precision_gate');
const { creditDebitSumQuery, ledgerArrayFromSumRows } = require('./credit_debit_sum_sql.js');
const { fitsUtf8mb3 } = require('../utf8mb3.js');
const { LEDGER_ADDRESS_UNRESOLVED } = require('../../consensus/fault_guard.js');
const { noteAddressBalanceLedgerChange } = require('../database/address_balance_block_cache.js');

// The misc mixin is cut into parts by behaviour under misc/; this entry merges them
// back into the one method set db/index.js installs, at the position those methods held here.
const tableDump = require('./table_dump.js');

// Build the optional one-token ledger filter. Only a whole-number tick_id narrows the read;
// a ticker name never reaches the SQL, since comparing it to the id column would match no rows.
function tickIdFilter(tick_id, args){
    if(tick_id === null || tick_id === undefined || !/^[0-9]+$/.test(String(tick_id)))
        return '';
    args.push(Number(tick_id));
    return ' AND m.tick_id=?';
}

module.exports = {

    // Create / Update ledger change records (credits / debits / escrows). `resolved` carries the
    // tickId and addressId a caller already resolved for these spellings, so neither is read twice.
    async createLedgerChangeRecord(table, action_index, tick, amount, address, resolved){
        // Whitelist valid ledger table names to prevent SQL injection
        const VALID_LEDGER_TABLES = ['credits', 'debits', 'escrows'];
        if(!VALID_LEDGER_TABLES.includes(table))
            throw new Error('Invalid ledger table: ' + table);
        let tick_id    = (resolved && resolved.tickId != null) ? resolved.tickId : await this.createTicker(tick);
        let address_id = (resolved && resolved.addressId != null) ? resolved.addressId : await this.createAddress(address);
        ledgerChange.assertAddressResolved(this, address, address_id);
        await ledgerChange.recordTouchedKey(this, address, tick_id, address_id);
        // Quantize the amount before storing.
        //
        // LEGACY rule: round to the TICK's own decimal precision. That kept the
        // stored row on the same grid the supply projections rounded to, which is
        // why it stopped the SanityError, but it also OVERCHARGED every fee finer
        // than the gas tick can express: fees are computed at 8 dp, so a 0.5 XCHAIN
        // fee against a decimals=0 XCHAIN was recorded as 0.5 in `fees` and debited
        // as 1, and a 51-sub-command batch spent 51 rather than 25.5.
        //
        // EXACT rule (flag-day, consensus/ledger_amount_precision_gate.js): store the
        // amount at 18 dp, i.e. exactly, and let the projections round ONCE. The
        // aggregation sites below (getTokenSupply / getHolders / sanityCheck /
        // getAddressCreditDebit) sum at 18 dp and round once at the tick's scale,
        // so ledger, balances+escrows and tokens.supply still agree; see that
        // module for why round(C)-round(D)+round(E) != round(C-D+E) is the whole
        // reason the legacy write-side rounding was load-bearing.
        //
        // Skip the tick-decimals query once the exact rule is live: ledgerWriteScale
        // ignores the decimals there, so the lookup was a wasted round-trip per row.
        let decimals = ledgerPrecision.ledgerWriteScale(
            ledgerPrecision.isLedgerAmountPrecisionActive(this.blockIndex, this.config['NETWORK'], this.config['COIN']) ? null : await this.getTokenDecimalPrecision(tick_id),
            this.blockIndex, this.config['NETWORK'], this.config['COIN']);
        amount = this.util.bcadd(amount, 0, decimals);
        // Convert any BigNumber amount to a plain decimal string before inserting.
        // Must be normal notation: String() renders sub-1e-7 amounts exponentially
        // ("3e-8"), which the SMT leaf encoder rejects at parse time (block wedge).
        amount = this.util.bcstr(amount);
        await ledgerChange.upsertRow(this, table, action_index, address_id, tick_id, amount);
    },

    // Handle getting credits or debits records for a given address
    async getAddressCreditDebit(table, address, action, block_index, action_index, tick_id, action_block_scope){
        let data       = [];
        let type       = typeof address;
        let address_id = null;
        if(type==='number' && this.util.isNumeric(address))
            address_id = address;
        if(type==='string')
            address_id = await this.createAddress(address);
        let sql  = '';
        let args = [address_id];
        // Query using either block_index OR action_index
        if(!this.util.isNull(action_index) && this.util.isNumeric(action_index)){
            sql += " AND m.action_index < ?";
            args.push(action_index);
        } else if(action_block_scope === true && !this.util.isNull(block_index) && this.util.isNumeric(block_index)){
            sql += " AND a1.block_index <= ?";
            args.push(block_index);
        } else if(!this.util.isNull(block_index) && this.util.isNumeric(block_index)){
            sql += " AND t1.block_index < ?";
            args.push(block_index);
        }
        // Support querying using action
        if(!this.util.isNull(action)){
            let action_id  = await this.createAction(action);
            sql += " AND a1.action_id=?";
            args.push(action_id);
        }
        // Narrow to one token when given its tick_id
        sql += tickIdFilter(tick_id, args);
        if(['credits','debits'].indexOf(table) != -1){
            // Sum in SQL when every matching row holds a canonical ledger decimal: the
            // server's exact SUM(CAST(m.amount AS DECIMAL(60,18))) per tick then equals the
            // fold below, without shipping every row. One non-canonical row and the fold
            // runs as before, so no stored text the fold would read differently can move a
            // balance.
            let summed = ledgerArrayFromSumRows(
                await this.doQuery(creditDebitSumQuery(table, sql), args), this.util);
            if(summed !== null) return summed;
            let query = `SELECT 
                    m.tick_id,
                    m.amount,
                    t2.decimals
                FROM
                    ` + table + ` m
                    INNER JOIN actions       a1 ON (a1.action_index=m.action_index)
                    LEFT  JOIN transactions  t1 ON (t1.tx_index=a1.tx_index)
                    INNER JOIN tokens        t2 ON (t2.tick_id=m.tick_id)
                    INNER JOIN index_actions a2 ON (a2.id=a1.action_id)
                WHERE 
                    m.address_id=?` + sql;
            let results = await this.doQuery(query, args);
            if(results.length > 0){
                for(let row of results){
                    if(!data[row.tick_id])
                        data[row.tick_id] = 0;
                    // Accumulate at the exact ledger scale, NOT the tick's own
                    // decimals. Rounding the RUNNING TOTAL per row is
                    // what made a 0.5-XCHAIN fee meter as a whole unit against a
                    // decimals=0 gas tick, and it compounds: 51 rows of 0.5 came
                    // out as 51, not 25.5. Rows written before the exact-ledger
                    // flag-day are already exact multiples of 10^-decimals, so
                    // this is value-identical for them.
                    data[row.tick_id] = this.util.bcadd(
                        data[row.tick_id], row.amount, ledgerPrecision.LEDGER_AMOUNT_PRECISION);
                }
            }
        }
        return data;
    },

    // Latest controller event for (keyValue, action_class), bounded for a deterministic forward read
    // (events at/before atBlock, and - for same-block ordering - strictly before atActionIndex).
    // Returns the raw row (bind or unbind) or null. Apply controllerEventIfGating() to resolve the
    // read-time cooldown into an effective controller.
    async readLatestControllerEvent(table, keyColumn, keyValue, action_class, atBlock, atActionIndex){
        let sql  = '';
        let args = [keyValue, action_class];
        if(!this.util.isNull(atActionIndex) && this.util.isNumeric(atActionIndex)){
            sql += ' AND action_index < ?'; args.push(atActionIndex);
        }
        if(!this.util.isNull(atBlock) && this.util.isNumeric(atBlock)){
            sql += ' AND block_index <= ?'; args.push(atBlock);
        }
        let query = `SELECT action_index, contract_index, is_unbind, cooldown_blocks, cooldown_end_block
                     FROM ${table}
                     WHERE ${keyColumn}=? AND action_class=?` + sql + `
                     ORDER BY action_index DESC LIMIT 1`;
        let results = await this.doQuery(query, args);
        return (results.length > 0) ? results[0] : null;
    },

    async readEffectiveControllerMap(table, keyColumn, keyValue, atBlock, atActionIndex){
        let map  = new Map();
        let sql  = '';
        let args = [keyValue];
        if(!this.util.isNull(atActionIndex) && this.util.isNumeric(atActionIndex)){
            sql += ' AND action_index < ?'; args.push(atActionIndex);
        }
        if(!this.util.isNull(atBlock) && this.util.isNumeric(atBlock)){
            sql += ' AND block_index <= ?'; args.push(atBlock);
        }
        let query = `SELECT action_class, action_index, contract_index, is_unbind, cooldown_end_block
                     FROM ${table}
                     WHERE ${keyColumn}=?` + sql + `
                     ORDER BY action_index ASC`;
        let results = await this.doQuery(query, args);
        let latest = new Map();
        for(let row of results)
            latest.set(row.action_class, row); // highest action_index wins
        for(let [cls, row] of latest){
            let gating = this.controllerEventIfGating(row, atBlock);
            if(gating) map.set(cls, Number(gating.contract_index));
        }
        return map;
    },


    // A persisted admission watermark from the HUB's configs table: the floor height the hub
    // has published for one module and parameter. Strict, for the same reason the coverage
    // read above is: an empty answer and a hub fault must not look alike to a barrier.
    async getHubConfigParam(coin, network, module, paramName){
        return await this.doQueryStrict(
            "SELECT param_value FROM configs " +
            "WHERE coin = ? AND network = ? AND module = ? AND param_name = ?",
            [coin, network, module, paramName]);
    },

    // Does the decoder's schema_migrations ledger exist in this schema? A missing ledger
    // means the decoder has never finished a first boot, which otherwise surfaces only as
    // opaque per-block JOIN errors.
    async countDecoderSchemaMigrationsTable(schemaName){
        return await this.doQuery(
            "SELECT COUNT(*) AS cnt FROM information_schema.tables " +
            "WHERE table_schema = ? AND table_name = 'schema_migrations'",
            [schemaName]);
    },

    // The same probe for the decoder's transactions table, which is the one every block
    // JOIN needs. Present schema_migrations with an absent transactions table is the
    // signature of a partially applied decoder schema.
    async countDecoderTransactionsTable(schemaName){
        return await this.doQuery(
            "SELECT COUNT(*) AS cnt FROM information_schema.tables " +
            "WHERE table_schema = ? AND table_name = 'transactions'",
            [schemaName]);
    },

    ...tableDump,

};

// The two passes of createLedgerChangeRecord that do not decide the stored amount, kept
// off the exported object so Database.prototype gains no method: the light-client
// touched-key capture and the upsert of the quantized row.
const ledgerChange = {

    // Refuse a ledger row whose address resolved to no id. Such a row moves token supply
    // with no balance behind it, so the block fails the supply sanity check on every retry;
    // throwing here names the cause instead and writes nothing. Only an address createAddress
    // would have interned is held to this: a caret-led string or one that does not fit
    // utf8mb3 resolves to null by design there, and refusing those would change which
    // blocks commit. The code makes rethrowIfInfraFault halt the block, never record a verdict.
    assertAddressResolved(db, address, address_id){
        if(db.util.isNull(address) || (address_id !== null && address_id !== undefined))
            return;
        let str = String(address).substring(0,120);
        if(str.substring(0,1) === '^' || !fitsUtf8mb3(str))
            return;
        let error = new Error('Ledger write refused: address "' + str + '" resolved to no address id');
        error.code = LEDGER_ADDRESS_UNRESOLVED;
        throw error;
    },

    async recordTouchedKey(db, address, tick_id, address_id){
        // Light-client SMT touched-key accumulation (SPV spec §4). Record the
        // (address, CANONICAL tick name) identity actually mutated this block so
        // stateCommitment updates the right balance leaf. The `tick` argument may
        // be a NAME or a "^TICK_ID" reference, and NAME refs resolve case-
        // insensitively, but the SMT balance leaf is keyed by the canonical stored
        // name: capturing the raw, unresolved tick let ^id / case-variant sends
        // silently miss their leaf (incremental balances_root drift). Resolve
        // through tick_id first. Capturing at this single ledger choke point is
        // robust to backdated cooldown-refund credits (which reuse an EARLIER
        // block's action_index, so a block-range query would miss them). Active
        // only while the indexer has installed a per-block set.
        // BOTH axes must be canonical, and for a long time only the tick one was
        // The address argument has the SAME hazards the tick argument
        // has: getAddressId accepts a wire "^<id>" reference and resolves it to a
        // row whose stored `address` is the real address, so a handler passing
        // "^123" wrote a correct credit row and then recorded the touched key as
        // the literal "^123".
        //
        // What that costs is not a wrong leaf, it is NO leaf and no error:
        // getNetBalance('^123', tick) joins index_addresses.address = '^123',
        // matches nothing, returns 0, and _leafOrNull turns 0 into null, which
        // makes stateCommitment DELETE a key that never existed. The update is a
        // no-op, balances_root does not move for that block, and the real
        // address's leaf is simply never written. On BTC regtest that presented
        // as 15 of 1531 ledger-changing blocks committing a byte-identical
        // balances_root to their predecessor, and a key was lost permanently
        // only when no later block happened to touch it again.
        if(db._smtTouched && address != null && tick_id != null && address_id != null){
            let canonTick = await db.smtTickName(tick_id);
            let canonAddr = await db.smtAddressName(address_id);
            if(canonTick != null && canonTick !== '' && canonAddr != null && canonAddr !== '')
                db._smtTouched.add(canonAddr + '\t' + canonTick);
        }
    },

    async upsertRow(db, table, action_index, address_id, tick_id, amount){
        // Check if record already exists for this token
        let query = `SELECT
                        action_index,
                        amount
                    FROM
                        ` + table + `
                    WHERE
                        action_index=? AND
                        address_id=? AND 
                        tick_id=?`;
        let exists = false;
        let oldAmount = '0';
        let args    = [action_index, address_id, tick_id];
        let results = await db.doQuery(query, args);
        if(results.length > 0){
            exists = true;
            oldAmount = results[0].amount;
        }
        if(exists){
            // UPDATE record
            query = `UPDATE
                        ` + table + `
                    SET
                        amount=?
                    WHERE 
                        action_index=? AND
                        address_id=? AND 
                        tick_id=?`;
        } else {
            // INSERT record
            query = `INSERT INTO ` + table + ` (amount, action_index, address_id, tick_id) values (?, ?, ?, ?)`;
        }
        args    = [amount, action_index, address_id, tick_id];
        results = await db.doQuery(query, args);
        ledgerChange.collectBalanceDelta(db, table, action_index, address_id, tick_id, amount, oldAmount, exists);
    },

    collectBalanceDelta(db, table, action_index, address_id, tick_id, amount, oldAmount, exists){
        if(table !== 'credits' && table !== 'debits')
            return;

        // An upsert replaces an existing ledger row rather than adding another one,
        // so only the difference from the persisted amount changes the balance.
        let change = exists
            ? db.util.bcsub(amount, oldAmount, ledgerPrecision.LEDGER_AMOUNT_PRECISION)
            : db.util.bcadd(amount, 0, ledgerPrecision.LEDGER_AMOUNT_PRECISION);
        if(table === 'debits')
            change = db.util.bcsub(0, change, ledgerPrecision.LEDGER_AMOUNT_PRECISION);

        // The history memo stores credit and debit sums separately, so feed it
        // the unsigned table-side replacement delta before balanceDelta's debit
        // sign is applied.
        noteAddressBalanceLedgerChange(db, table, address_id, tick_id,
            table === 'debits' ? db.util.bcsub(0, change, ledgerPrecision.LEDGER_AMOUNT_PRECISION) : change,
            action_index);

        if(!(db._balanceDelta instanceof Map)) return;

        let byTick = db._balanceDelta.get(address_id);
        if(!byTick){
            byTick = new Map();
            db._balanceDelta.set(address_id, byTick);
        }
        let prior = byTick.get(tick_id) || '0';
        byTick.set(tick_id, db.util.bcstr(
            db.util.bcadd(prior, change, ledgerPrecision.LEDGER_AMOUNT_PRECISION)));
    },

};
