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
 * XChain Indexer - Database mixin part: issues / token_info
 *
 * The token state a tick resolves to, replayed from its valid ISSUE rows in action order.
 * Merged into the issues mixin by db/issues/index.js, which db/index.js installs
 * onto Database.prototype, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry.js');

const ISSUE_NO_TX_REPLAY_GATE = 'issue_no_tx_replay_activation.ISSUE_NO_TX_REPLAY_ACTIVATION';

module.exports = {

    // Handle getting token information using issues table
    // @param {tick}            string  Ticker name or Ticker ID
    // @param {block_index}     integer Block Index 
    // @param {action_index}    integer action_index of action
    async getTokenInfo(tick, block_index, action_index, options = {}){
        let data = false,
            sql  = '',
            args = [];
        // Only query database if we actually have a tick or tick_id passed
        if(!this.util.isNull(tick)){
            let includeNoTx = issueReplay.noTxActive(this, block_index);
            // Get the tick_id for the given ticker
            let tick_id = await this.createTicker(tick);
            // Add tick_id to SQL query arguments
            args.push(tick_id);
            // If a block_index was given, only lookup tokens created before or in given block_index
            if(!this.util.isNull(block_index) && this.util.isNumeric(block_index)){
                sql += includeNoTx ? " AND a1.block_index <= ?" : " AND t1.block_index <= ?";
                args.push(parseInt(block_index));
            }
            // If a action_index was given, only lookup tokens created before given action_index
            if(!this.util.isNull(action_index) && this.util.isNumeric(action_index)){
                sql += " AND a1.action_index < ?";
                args.push(parseInt(action_index));
            }
            // Build out SQL query based on search params
            let query = issueReplay.rowsQuery(sql, includeNoTx);
            let results = await this.doQuery(query, args);
            if(results.length > 0){
                // Define data object
                if(!data)
                    data = {};
                // Loop through ISSUE transactions for the given ticker
                for(let row of results)
                    issueReplay.foldRow(this, data, issueReplay.rowValues(this, row, tick_id));
                // The `bridged` bit is not an issues field. It is derived from the xbridges
                // rows, which a rollback purges by action_index and a replay rewrites, so the
                // answer matches a fresh replay of the same chain. The tokens.bridged column
                // is a write-time cache that this read does not consult: a rollback clears it
                // through rederiveTokenBridged, and it stays out of content parity because
                // CONTENT_PARITY_IN_PLACE_COLUMNS lists it as an in-place column.
                // Read the bit as of the same block_index / action_index point as the replay.
                data['BRIDGED'] = (await issueReplay.hasAppliedLock(this, tick_id, block_index, action_index)) ? 1 : 0;
            }
        }
        // Get token supply at the given action_index
        if(data && options.supply !== false)
            data['SUPPLY'] = await this.getTokenSupply(tick, block_index, action_index);
        return data;
    },

};

// The steps of getTokenInfo's replay and bridge-bit derivation, kept off the exported object so
// Database.prototype gains no method: the statement over one tick's valid ISSUE rows,
// one row's values keyed as the token-info fields, and the fold of those values into
// the running token state.
const issueReplay = {

    // Current-state reads use the block the indexer is processing. Historical reads use their
    // explicit bound, so crossing the activation does not rewrite pre-gate replay semantics.
    noTxActive(db, block_index){
        let height = (!db.util.isNull(block_index) && db.util.isNumeric(block_index))
            ? Number(block_index) : db.blockIndex;
        let config = db.config || {};
        return gateRegistry.activeAt(ISSUE_NO_TX_REPLAY_GATE,
            config['NETWORK'], config['COIN'], height, null);
    },

    // True when an applied XBRIDGE v3 lock exists for the native tick. An orphaned first
    // lock takes its xbridges row with it, so the bit falls back to 0 on rollback.
    // The optional bounds match the ISSUE replay's, so an as-of read sees only earlier locks.
    async hasAppliedLock(db, tick_id, block_index, action_index){
        let sql  = '',
            args = [tick_id];
        // Only count locks mined at or before the given block_index
        if(!db.util.isNull(block_index) && db.util.isNumeric(block_index)){
            sql += ' AND x.block_index <= ?';
            args.push(parseInt(block_index));
        }
        // Only count locks recorded before the given action_index
        if(!db.util.isNull(action_index) && db.util.isNumeric(action_index)){
            sql += ' AND x.action_index < ?';
            args.push(parseInt(action_index));
        }
        let rows = await db.doQuery(`SELECT 1 FROM xbridges x
                        INNER JOIN index_statuses s ON (s.id=x.status_id)
                    WHERE x.tick_id=? AND x.version=3 AND s.status='valid'` + sql + `
                    LIMIT 1`, args);
        return rows.length > 0;
    },

    // `sql` carries the optional block_index / action_index bounds, appended after the
    // tick_id filter so the caller's argument order matches the placeholders.
    rowsQuery(sql, includeNoTx){
        let blockColumn = includeNoTx ? 'a1.block_index AS block_index' : 't1.block_index';
        let transactionJoin = includeNoTx ? 'LEFT  JOIN' : 'INNER JOIN';
        return `SELECT 
                            i.max_supply,
                            i.max_mint,
                            i.decimals,
                            i.description,
                            i.lock_max_supply,
                            i.lock_mint_supply,
                            i.lock_mint,
                            i.lock_max_mint,
                            i.lock_description,
                            i.lock_sleep,
                            i.lock_callback,
                            i.callback_block,
                            i.callback_amount,
                            i.mint_address_max,
                            i.mint_start_block,
                            i.mint_stop_block,
                            i.allow_list,
                            i.block_list,
                            i.bridge_chains,
                            i.min_depth,
                            i.lock_bridge,
                            i.action_index,
                            ${blockColumn},
                            t2.tick,
                            t3.tick as callback_tick,
                            a2.address as owner,
                            a3.address as transfer
                        FROM
                            issues i
                            INNER JOIN actions            a1 ON (a1.action_index=i.action_index)
                            ${transactionJoin} transactions       t1 ON (t1.tx_index=a1.tx_index)
                            INNER JOIN index_tickers      t2 ON (t2.id=i.tick_id)
                            INNER JOIN index_addresses    a2 ON (a2.id=a1.source_id)
                            INNER JOIN index_statuses     s1 ON (s1.id=i.status_id)
                            LEFT  JOIN index_addresses    a3 ON (a3.id=i.transfer_id)
                            LEFT  JOIN index_tickers      t3 ON (t3.id=i.callback_tick_id)
                        WHERE
                            s1.status='valid' AND
                            i.tick_id=?` + sql + `
                        ORDER BY 
                            i.action_index ASC`;
    },

    rowValues(db, row, tick_id){
        // Define object of values for this ISSUE tx
        let arr  = {};
        arr['ACTION_INDEX']      = row.action_index;
        arr['TICK']              = row.tick;
        arr['TICK_ID']           = tick_id;
        arr['OWNER']             = (row.transfer) ? row.transfer : row.owner;
        arr['MAX_SUPPLY']        = row.max_supply;
        arr['MAX_MINT']          = row.max_mint;
        // Force decimal precision to a integer value
        arr['DECIMALS']          = (!db.util.isNull(row.decimals)) ? parseInt(row.decimals) : 0;
        arr['DESCRIPTION']       = row.description;
        arr['LOCK_MAX_SUPPLY']   = row.lock_max_supply;
        arr['LOCK_MINT_SUPPLY']  = row.lock_mint_supply;
        arr['LOCK_MINT']         = row.lock_mint;
        arr['LOCK_MAX_MINT']     = row.lock_max_mint;
        arr['LOCK_DESCRIPTION']  = row.lock_description;
        arr['LOCK_SLEEP']        = row.lock_sleep;
        arr['LOCK_CALLBACK']     = row.lock_callback;
        arr['CALLBACK_TICK']     = row.callback_tick;
        arr['CALLBACK_BLOCK']    = row.callback_block;
        arr['CALLBACK_AMOUNT']   = row.callback_amount;
        arr['ALLOW_LIST']        = row.allow_list;
        arr['BLOCK_LIST']        = row.block_list;
        // Token-bridge opt-in (ISSUE format 7). Replayed from `issues` exactly like
        // the mint window and the other locks: an EMPTY field inherits the prior
        // value (which is why "no destination chains" needs the '-' sentinel and
        // cannot be spelled as an empty field), and LOCK_BRIDGE gets the shared
        // cannot-unset treatment below for free because its key starts with 'LOCK_'.
        arr['BRIDGE_CHAINS']     = row.bridge_chains;
        arr['MIN_DEPTH']         = row.min_depth;
        arr['LOCK_BRIDGE']       = row.lock_bridge;
        arr['MINT_ADDRESS_MAX']  = row.mint_address_max;
        arr['MINT_START_BLOCK']  = row.mint_start_block;
        arr['MINT_STOP_BLOCK']   = row.mint_stop_block;
        return arr;
    },

    foldRow(db, data, arr){
        // build out token state
        // Token state currently uses row values directly and may require additional normalization.
        for(let key in arr){
            let value = arr[key];
            // Only set the ACTION_INDEX on the first valid issuance
            if(key=='ACTION_INDEX' && db.util.isNull(data[key]))
                data[key] = value;
            // Disallow unsetting of LOCK flags
            if(String(key).substr(0,5)=='LOCK_')
                if(data[key]==1)
                    continue;
            // Prevent changing decimal precision 
            if(key=='DECIMALS' && data[key] > value)
                continue;
            // Treat the ISSUE policy detach sentinel as no effective list.
            if((key=='ALLOW_LIST' || key=='BLOCK_LIST') && String(value)==='0'){
                data[key] = null;
                continue;
            }
            // Skip setting value if value is null or empty (use last explicit value)
            if(db.util.isNull(value) || value==='')
                continue;
            // Update data object with value from this ISSUE tx
            data[key] = value;
        }
    },

};
