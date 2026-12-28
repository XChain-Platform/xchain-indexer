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
 * XChain Indexer - Database class part: ledger checks
 *
 * Ledger and token predicates the action handlers call (distribution, lists, balances,
 * allow and block lists, markets) and the hub push retry queue helpers.
 *
 * A part of the Database class body: db/index.js installs it onto Database.prototype,
 * non-enumerable and in the order the class declared it, so call sites stay
 * this.db.<method>().
 *
 ********************************************************************/

// Strict, as the class body these methods came from was.
'use strict';

// The list-edit resolution flag day (keyed '<COIN>:<network>', so the coin goes with
// the height) and token-policy inheritance are registry rows read by literal key (W5).
// Token-policy inheritance: the flag day at which a LIST type-2 item, and the address-sleep
// read that shares its validator, are judged against EVERY supported coin instead of only
// this chain's. One issuer list has to be able to hold BTC, LTC and DOGE addresses, because
// the policy on the origin row is the policy every bridged copy inherits.
const gateRegistry = require('../../consensus/gate_registry');
const { readTickListPolicy, isAddressAllowedByTickPolicy } = require('./tick_list_policy');
const { readBlockAddressBalanceParts } = require('./address_balance_block_cache.js');
const LIST_EDIT_RESOLUTION_KEY = 'list_edit_resolution_activation.LIST_EDIT_RESOLUTION_ACTIVATION';
const TOKEN_POLICY_INHERITANCE_KEY = 'token_policy_activation.TOKEN_POLICY_INHERITANCE_ACTIVATION';
function buildAddressBalances(util, credits, debits){
    let balances = {};
    for(let tick_id in credits){
        let credit = credits[tick_id],
            debit = (!util.isNull(debits[tick_id])) ? debits[tick_id] : 0,
            balance = null;
        try { balance = util.bcsub(credit, debit, 18); }
        catch(err){ balance = util.bcadd(0, 0, 18); }
        if(util.isNumeric(balance)) balances[tick_id] = balance;
    }
    return balances;
}

module.exports = {

    // Determine if an ticker is distributed to users (held by more than owner)
    // @param {tick}            string  Ticker name
    // @param {block_index}     integer Block Index 
    // @param {action_index}    integer action_index of action
    async isDistributed(tick, block_index, action_index, tokenInfo=null){
        let info    = tokenInfo ?? await this.getTokenInfo(
            tick, block_index, action_index, { supply: false });
        let holders = (info) ? await this.getHolders(tick, block_index, action_index) : [];
        // More than one holder
        if(Object.keys(holders).length>1)
            return true;
        // Holder that is not OWNER
        for(let address in holders)
            if(address!=info['OWNER'])
                return true;
        return false;
    },

    // Validate if a list is a valid type
    // @param {action_index}  integer  ACTION_INDEX to a list
    // @param {type}          string   List Type (1=TICK, 2=ADDRESS)
    // @param {block_index}   integer  block being processed
    async isValidList(action_index, type, block_index){
        let list_type = await this.getListType(action_index, block_index);
        if(list_type==type)
            return true;
        return false;
    },

    // Whether the LIST edit-chain resolution is in effect at `block_index`
    // on this indexer's chain. Wrapper so action handlers gate on the same
    // predicate getList uses without re-deriving network/coin.
    // @param {block_index}  integer  block being processed
    isListEditResolutionActive(block_index){
        return gateRegistry.activeAt(LIST_EDIT_RESOLUTION_KEY, this.config['NETWORK'], this.config['COIN'], block_index, null);
    },

    // Create / Update record in `credits` table
    async createCredit(action_index, tick, amount, address, resolved){
        await this.createLedgerChangeRecord('credits', action_index, tick, amount, address, resolved);
    },

    // Create / Update record in `debits` table
    async createDebit(action_index, tick, amount, address, resolved){
        await this.createLedgerChangeRecord('debits', action_index, tick, amount, address, resolved);
    },

    // Create / Update record in `escrows` table
    async createEscrow(action_index, tick, amount, address, resolved){
        await this.createLedgerChangeRecord('escrows', action_index, tick, amount, address, resolved);
    },

    // Get address balances using credits/debits table data.
    // A whole-number tick_id returns that one token's balance; null or a ticker name returns every token.
    async getAddressBalances(address, tick_id, block_index, action_index){
        let type       = typeof address;
        let address_id = null;
        if(type==='number' && this.util.isNumeric(address))
            address_id = address;
        if(type==='string')
            address_id = await this.createAddress(address);
        // During a real block pass only, split the pre-action ledger at the block
        // boundary. The exact earlier-block part is memoized once and adjusted for
        // legacy backdated writes; this block's rows are always re-read so savepoint
        // rollback and preceding actions remain visible. A malformed legacy amount or
        // any non-consensus caller falls back to the unchanged full-history readers below.
        let parts = await readBlockAddressBalanceParts(
            this, address_id, tick_id, block_index, action_index);
        let credits, debits;
        if(parts){
            credits = parts.credits;
            debits = parts.debits;
        } else {
            [credits, debits] = await Promise.all([
                this.getAddressCreditDebit('credits', address_id, null, block_index, action_index, tick_id),
                this.getAddressCreditDebit('debits',  address_id, null, block_index, action_index, tick_id)
            ]);
        }
        // Build out balances (credits - debits).
        // Compute at full (18-decimal) precision rather than the token's own
        // precision: rounding here per-address causes sum-of-rounded-balances
        // to drift from rounded-sum-of-ledger when a token's decimals are too
        // low to represent the underlying ledger values (e.g. fractional VM
        // gas fees against a tick issued with decimals=0). The sanityCheck's
        // DECIMAL(60, decimals) cast rounds the aggregate sum the same way on
        // both sides, so as long as per-address balances stay exact, both
        // paths agree.
        return buildAddressBalances(this.util, credits, debits);
    },

    // Bridge escrow balance through an inclusive actions.block_index bound. Synthetic
    // settle actions have no transaction row, so the legacy transaction bound omits them.
    async getAddressBalancesAtActionBlock(address, tick_id, block_index){
        let type = typeof address, address_id = null;
        if(type==='number' && this.util.isNumeric(address)) address_id = address;
        if(type==='string') address_id = await this.createAddress(address);
        let [credits, debits] = await Promise.all([
            this.getAddressCreditDebit('credits', address_id, null, block_index, null, tick_id, true),
            this.getAddressCreditDebit('debits',  address_id, null, block_index, null, tick_id, true)
        ]);
        return buildAddressBalances(this.util, credits, debits);
    },

    // Handle getting token info (supply, price, etc) and updating the `tokens` table.
    // Forward ISSUE actions write token metadata through createToken and defer supply to
    // the block refresh. Synthetic ownership transfers only write an ISSUE row, so keep
    // that projection current without re-running the full-history supply aggregates.
    async updateTokenInfo(tick, refreshSupply=true, replayBlockIndex=null){
        if(!refreshSupply){
            let tick_id = await this.createTicker(tick);
            let rows = await this.doQuery(`SELECT
                            i.action_index,
                            COALESCE(i.transfer_id, a.source_id) AS owner_id
                        FROM
                            issues i
                            INNER JOIN actions        a ON (a.action_index=i.action_index)
                            INNER JOIN index_statuses s ON (s.id=i.status_id)
                            INNER JOIN tokens         t ON (t.tick_id=i.tick_id)
                        WHERE
                            i.tick_id=? AND
                            s.status='valid' AND
                            (t.last_action_index IS NULL OR i.action_index > t.last_action_index)
                        ORDER BY
                            i.action_index DESC
                        LIMIT 1`, [tick_id]);
            if(rows.length > 0)
                await this.doQuery(
                    'UPDATE tokens SET owner_id=?, last_action_index=? WHERE tick_id=?',
                    [rows[0].owner_id, rows[0].action_index, tick_id]);
            return;
        }
        // createTicker and getTokenInfo are independent; run them concurrently.
        // tick_id is unused here - createToken calls createTicker internally.
        const [, data] = await Promise.all([this.createTicker(tick), this.getTokenInfo(tick, replayBlockIndex)]);
        // Update the record in `tokens` table
        if(data)
            await this.createToken(data);
    },

    // Convenience wrapper - true if this tick's ownership is currently escrowed.
    async isOwnershipEscrowed(tick){
        return (await this.getTokenEscrow(tick)) !== null;
    },

    // Validate if a ticker exists before before a given action_index
    async validTickerBeforeTxIndex(tick, action_index){
        let issue_index = await this.getFirstIssueActionIndex(tick);
        if(issue_index !== false && issue_index < action_index)
            return true;
        return false;
    },

    // Is `address` well-formed for THIS chain, or - at/above
    // TOKEN_POLICY_INHERITANCE_ACTIVATION - for ANY coin the platform supports on this
    // network? A loop over the existing coin-and-network-aware validator, never a new
    // validator, so the address rules stay in one place.
    //
    // WHY THE WIDENING EXISTS: a bridged copy inherits ONE list from its origin row, so that
    // list has to be able to name holders on every chain a copy lives on. Below the flag the
    // one-argument call resolves to this chain's coin and a foreign-format address is simply
    // not an address here, which is the historical rule and stays byte-identical on replay.
    //
    // Prefix sharing makes some strings valid on more than one chain (regtest BTC, LTC and
    // DOGE all use p2pkh 0x6f / p2sh 0xc4). That is harmless in both consumers: membership
    // matching is exact string equality, so a string valid on two chains is simply that
    // string on both.
    // @param {address}      string   address to judge
    // @param {block_index}  integer  block being processed; gates the widening
    isAnyCoinAddress(address, block_index){
        if(this.util.isCryptoAddress(address))
            return true;
        if(!gateRegistry.activeAt(TOKEN_POLICY_INHERITANCE_KEY, this.config['NETWORK'], this.config['COIN'], block_index, null))
            return false;
        for(let coin of (this.config['COINS'] || []))
            if(this.util.isCryptoAddress(address, coin, this.config['NETWORK']))
                return true;
        return false;
    },

    // Check if an address is allowed to perform an action
    // Validations: 
    // - Ticker  is allowed to perform actions (sleep)
    // - Address is allowed to perform actions (sleep)
    // - Address is allowed to hold tick (allow/block lists)
    async isActionAllowed(address, tick, block_index, pointMembership=false){
        let allow = true;
        const addressAndTick = !this.util.isNull(address) && !this.util.isNull(tick);
        // Check sleep only on single-subject calls with a numeric block index
        if(!addressAndTick && allow && !this.util.isNull(block_index) && this.util.isNumeric(block_index)){
            // Validate TICK and ADDRESS sleep status in parallel
            const [tickSleeping, addressSleeping] = await Promise.all([
                (!this.util.isNull(tick))     ? this.isTickSleeping(tick, block_index)       : Promise.resolve(false),
                (!this.util.isNull(address))  ? this.isAddressSleeping(address, block_index) : Promise.resolve(false)
            ]);
            if(tickSleeping || addressSleeping)
                allow = false;
        }
        // Validate address against any tick allow/block lists
        if(allow && addressAndTick)
            allow = await isAddressAllowedByTickPolicy(address, await readTickListPolicy(
                this, tick, block_index, this.config, this.util, { pointMembership }));
        return allow;
    },

    // Get total amount of credit or debit records for a given address, ticker, and action
    async getActionCreditDebitAmount(table, action, tick, address, action_index){
        let total   = 0;
        let tick_id = await this.createTicker(tick);
        let addr_id = await this.createAddress(address);
        let data    = await this.getAddressCreditDebit(table, addr_id, action, null, action_index);
        if(data[tick_id])
            total = data[tick_id];
        return total;
    },

    // Get market_id for given ticker ids
    async getMarketId(tick1_id, tick2_id){
        let row = await this.getMarketRow(tick1_id, tick2_id);
        return (row) ? row.id : null;
    },

    // Refresh the given market pairs' stats as of block_index, a block that must still be
    // stored. An unresolvable time skips the refresh rather than stamping the rows with 0.
    // Markets stamped after block_time (refreshed by a removed block) are refreshed with them.
    async updateMarkets(markets, block_index){
        let block_time = await this.getBlockTime(block_index);
        if(block_time === false || block_time === null)
            return;
        markets = await this.withMarketsRefreshedAfter(markets, block_time);
        const refreshed = await Promise.all(markets.map(async (pair) => {
            let market_id = await this.getMarketId(pair.tick1_id, pair.tick2_id);
            if(market_id){
                let data = await this.getMarketInfo(market_id, block_time);
                await this.updateMarketInfo(data);
                return market_id;
            }
            return null;
        }));
        await this.refreshStatsFamily('market', refreshed.filter(id => id !== null), block_index);
    },

    // Create record in `delegations` table with 'revoked' status
    async createRevokeDelegation(data){
        // Set status to reflect revocation intent, then create as normal delegation record
        await this.createDelegation(data);
    },

    /*
     * Hub push outbox (`pending_hub_pushes`)
     *
     * A transactional outbox: every row is written AHEAD of delivery by the one
     * writer, enqueueHubPushTx (src/db/hub_pushes/index.js), through doQuery() on
     * the open block or rollback transaction, so it commits or rolls back with
     * that transaction. Never move that INSERT onto poolQuery(): a pooled insert
     * commits outside the transaction and can lose or orphan a push
     * (test/unit/repo_guards/hub_push_outbox_tx_only.test.js pins this).
     *
     * On the outbox, poolQuery() serves only the drain and settle side (the
     * HubPushQueue poller's fetch, attempt and delivered bookkeeping, deletes,
     * and the status reads); it also backs the apiView() override below and
     * other reads that must stay off the block transaction. The poller runs
     * concurrently with block processing on this same `indexerDb` instance, and
     * getConnection() returns the open block's `transactionConnection` while a
     * block is being processed, so routing drain-side I/O through it would tie
     * queue bookkeeping to the block's commit or rollback and risk two
     * statements sharing one physical connection.
     */

    // Run a query on a fresh pooled connection, isolated from any in-progress
    // block transaction. Always releases the connection.
    async poolQuery(query, args){
        let conn = await this.pool.getConnection();
        try {
            return await conn.query(query, args);
        } finally {
            await conn.release();
        }
    },

    // API-path view of this DB instance: same methods, but every doQuery()
    // draws an independent pooled connection (poolQuery) instead of routing
    // through getConnection(), which returns the open block's
    // transactionConnection while a block is processing. Any federation RPC
    // handler that WRITES must use this view. There is none today (the last one,
    // pushvalidatorrewards, was retired), and the rule is what made that safe: a
    // write landing mid-block would otherwise join the block's ACID transaction
    // and be rolled back on a reorg/throw AFTER the API already acked it (the
    // caller never retries), and its statements would share the block's physical
    // connection with commitTransaction()'s release. The view also sees only
    // COMMITTED state, so stake-source resolution never reads rows the block
    // may still roll back. Do NOT use it for anything that opens its own
    // transaction (e.g. the dry-run path): the override bypasses
    // transactionConnection entirely.
    apiView(){
        if(!this._apiView){
            this._apiView = Object.create(this);
            // Mark the view pool-only: transaction-only writers check this, because the view's
            // doQuery is pooled while it still inherits transactionConnection.
            this._apiView._poolOnlyView = true;
            // Index-id access through this committed view is resolve-only: an open read that
            // stored a ticker or address id outside block processing (before its ISSUE, during a
            // reindex) would shift the ids blocks assign and fork the ledger.
            this._apiView.suppressIndexIdCreation = true;
            this._apiView.doQuery = (query, args) => this.poolQuery(query, args);
            // doQueryStrict must also bypass transactionConnection. poolQuery already throws on a
            // query error (no swallow), so it satisfies the strict contract. Without this override,
            // a method that internally calls doQueryStrict (e.g. createReorg) would still adopt an
            // open foreign transaction when invoked on the view - defeating the reorg-path isolation
            // that routes createReorg / the rollback read-phase through this view (REORG-1).
            this._apiView.doQueryStrict = (query, args) => this.poolQuery(query, args);
            // Own both time memos so an API read cannot refill or evict the block loop's
            // caches while a reorg clears them. Without these properties the view inherits
            // the instance's single-entry memos by reference through Object.create.
            this._apiView._blockTimeCache = { block_index: null, block_time: null };
            this._apiView._protocolTimeCache = { block_index: null, block_time: null };
            // clearBlockTimeCache() replaces the parent's memo objects and never reaches
            // the view's own, so a rolled-back height would keep serving the orphaned
            // chain's time to API reads. Each time read first notices the parent's memo
            // was replaced since the last sync and drops the view's copies. Done at read
            // time, not by aliasing, so a read already in flight still fills its own memo.
            const parent = this;
            const view = this._apiView;
            let seenBlock = parent._blockTimeCache;
            let seenProtocol = parent._protocolTimeCache;
            const syncWithParent = () => {
                if(parent._blockTimeCache === seenBlock && parent._protocolTimeCache === seenProtocol) return;
                seenBlock = parent._blockTimeCache;
                seenProtocol = parent._protocolTimeCache;
                view._blockTimeCache = { block_index: null, block_time: null };
                view._protocolTimeCache = { block_index: null, block_time: null };
            };
            for(const method of ['getRawBlockTime', 'getBlockTime']){
                const inherited = parent[method];
                if(typeof inherited !== 'function') continue;
                view[method] = function(...args){
                    syncWithParent();
                    return inherited.apply(this, args);
                };
            }
        }
        return this._apiView;
    },

    // Stage a hub push (already durably written via enqueueHubPushTx inside the open block
    // transaction) for an immediate live delivery attempt AFTER the block commits. XChainIndexer
    // installs a fresh _stagedHubPushes array at the start of each block and drains it post-commit
    // (mirroring rollback.js's post-commit retraction delivery). A rollback simply never drains the
    // array (it is replaced at the next block start), and the durable rows were rolled back with the
    // transaction, so nothing phantom survives. Inert (no-op) when no array is installed.
    stageHubPush(entry){
        if(Array.isArray(this._stagedHubPushes)) this._stagedHubPushes.push(entry);
    },

    // Return the staged hub pushes for this block and clear the buffer, so a post-commit drain
    // consumes each entry exactly once. Returns [] when nothing was staged.
    takeStagedHubPushes(){
        let staged = Array.isArray(this._stagedHubPushes) ? this._stagedHubPushes : [];
        this._stagedHubPushes = Array.isArray(this._stagedHubPushes) ? [] : this._stagedHubPushes;
        return staged;
    },

};
