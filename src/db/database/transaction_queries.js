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
 * XChain Indexer - Database class part: transactions and queries
 *
 * Transaction begin, rollback and commit, and the doQuery and doQueryStrict entry points
 * every read and write goes through.
 *
 * A part of the Database class body: db/index.js installs it onto Database.prototype,
 * non-enumerable and in the order the class declared it, so call sites stay
 * this.db.<method>().
 *
 ********************************************************************/

// Strict, as the class body these methods came from was.
'use strict';

const { getLogger } = require('../../observability/index.js');
const statusActionCache = require('../index_tables/status_action_cache.js');

// The recovery reward countdown is lowered inside the block transaction, so an abort
// leaves it below the rows SQL just restored; forcing a re-probe brings it back. The
// method lives on the rewards part, which a borrowed-method context may not carry.
function invalidateSpeculativeRecoveryCount(db){
    if(typeof db.invalidateRecoveryPendingProbe === 'function') db.invalidateRecoveryPendingProbe();
}

module.exports = {

    // Handle beginning a SQL transaction.
    // `opts.acquireTimeoutMs` time-boxes the wait for the transaction mutex and
    // throws TX_LOCK_BUSY instead of queueing; unset (every block-loop and reorg caller)
    // keeps the unbounded wait.
    async beginTransaction(opts){
        await this.acquireTxLock(opts && opts.acquireTimeoutMs);
        if(this.transactionConnection != null){
            // An abandoned transaction never committed, so its recovery decrements are
            // void; reset before the release so a release throw cannot skip it.
            invalidateSpeculativeRecoveryCount(this);
            await this.releaseConnection();
        }
        try {
            this.transactionConnection = await this.getConnection();
            await this.transactionConnection.beginTransaction();
            // Fresh epoch for this transaction (M-16). The block loop reads it via
            // currentTxEpoch() and fences the block promise to it.
            this._txEpoch++;
        } catch(e){
            if(this.transactionConnection != null){
                try { await this.transactionConnection.release(); } catch(_){}
                this.transactionConnection = null;
            }
            this.releaseTxLock();
            this.util.throwError('beginTransaction error=' + e);
        }
    },

    // Handle rolling back a SQL transaction and releasing the connection
    async rollbackTransaction(){
        if(this.transactionConnection != null){
            getLogger().info("rolling back");
            // Fence any zombie of the transaction being rolled back (M-16), BEFORE the
            // ROLLBACK is sent: a write queued behind it on this connection would run in
            // autocommit, so every write from here on must carry a stale epoch.
            this._txEpoch++;
            // The ROLLBACK restores every pending-reward row this transaction marked
            // applied, so its in-memory decrements are void. Reset before any await so
            // neither a rollback() nor a release() throw can skip it.
            invalidateSpeculativeRecoveryCount(this);
            try {
                await this.transactionConnection.rollback();
            } finally {
                await this.transactionConnection.release();
                this.transactionConnection = null;
                // The abort just un-assigned every dense index id this transaction handed
                // out, so the id -> name memos it filled are now lies about ids the next
                // caller will be given. In the finally so a throw out of rollback() cannot
                // skip it.
                this.clearSmtNameCaches();
                statusActionCache.clearPending(this._statusActionIdCache);
                this.releaseTxLock();
            }
        }
    },

    // Handle commiting a SQL transaction and releasing the connection
    async commitTransaction(){
        if(this.transactionConnection != null){
            try {
                await this.transactionConnection.commit();
                statusActionCache.promotePending(this._statusActionIdCache);
                await this.transactionConnection.release();
                this.transactionConnection = null;
                // Fence any zombie of the block that just committed (M-16).
                this._txEpoch++;
                this.releaseTxLock();
                return true;
            } catch (e){
                getLogger().error('Error committing transaction:', e)
                // A failed commit aborts, so its recovery decrements are void too.
                invalidateSpeculativeRecoveryCount(this);
                try {
                    await this.transactionConnection.rollback();
                } finally {
                    await this.transactionConnection.release();
                    this.transactionConnection = null;
                    this._txEpoch++;
                    // A failed commit aborts, so its id assignments are gone too.
                    this.clearSmtNameCaches();
                    statusActionCache.clearPending(this._statusActionIdCache);
                    this.releaseTxLock();
                }
                this.util.throwError('commitTransaction error=' + e);
            }
        }
        return false;
    },

    // Handle running a query and returning the results
    async doQuery(query, args){
        this.assertTxNotFenced();
        let results = [];
        if(!this.util.isNull(query)){
            // Normalize args: convert any boxed primitives (e.g. mathjs BigNumber) to plain values.
            // Skip Buffers - the mariadb driver inserts them as binary into BLOB columns; calling
            // .toString() on them would UTF-8-decode the bytes and replace invalid sequences with
            // U+FFFD, corrupting binary payloads (e.g. FILE raw_data ciphertext).
            if(Array.isArray(args)){
                for(let i = 0; i < args.length; i++){
                    if(args[i] !== null && args[i] !== undefined && typeof args[i] === 'object' && !Buffer.isBuffer(args[i]))
                        args[i] = args[i].toString();
                }
            }
            let tx = this.transactionConnection != null;
            let db = await this.getConnection();
            // A teardown can begin during that await; re-check so no statement reaches the driver after it.
            try { this.assertTxNotFenced(); } catch(e){ if(!tx) await db.release(); throw e; }
            try {
                results = await db.query(query, args);
                // Keep background queries from extending the block watchdog window.
                if(tx)
                    this._blockProgressAt = Date.now();
            } catch (error){
                this.util.logError('Error running database query :', error);
                // Inside a transaction, re-throw so the block-level catch triggers a rollback
                // This prevents silent data loss from failed writes within an ACID transaction
                if(tx)
                    throw error;
            }
            // Release the connection if we are not in the middle of a ACID transaction
            if(!tx)
                await db.release();
        }
        return results;
    },

    // Like doQuery, but a query error ALWAYS throws, transactional or not.
    // For consensus-input reads: doQuery collapses a non-transactional query
    // error into [], indistinguishable from a genuinely empty result, so a
    // transient DB fault becomes "no data" on this node only and can fork the
    // ledger (M-17: the hub-DB price read). Callers inside block processing
    // let the throw roll back and retry the block.
    async doQueryStrict(query, args){
        this.assertTxNotFenced();
        let results = [];
        if(!this.util.isNull(query)){
            if(Array.isArray(args)){
                for(let i = 0; i < args.length; i++){
                    if(args[i] !== null && args[i] !== undefined && typeof args[i] === 'object' && !Buffer.isBuffer(args[i]))
                        args[i] = args[i].toString();
                }
            }
            let tx = this.transactionConnection != null;
            let db = await this.getConnection();
            // A teardown can begin during that await; re-check so no statement reaches the driver after it.
            try { this.assertTxNotFenced(); } catch(e){ if(!tx) await db.release(); throw e; }
            try {
                results = await db.query(query, args);
                // Keep background queries from extending the block watchdog window.
                if(tx)
                    this._blockProgressAt = Date.now();
            } catch (error){
                this.util.logError('Error running database query :', error);
                throw error;
            } finally {
                if(!tx)
                    await db.release();
            }
        }
        return results;
    },

};
