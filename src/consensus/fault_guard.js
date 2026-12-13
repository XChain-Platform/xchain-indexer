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
 *********************************************************************/

'use strict';

const DB_CONNECTION_UNAVAILABLE = 'DB_CONNECTION_UNAVAILABLE';
// createLedgerChangeRecord refused a row whose address resolved to no id.
const LEDGER_ADDRESS_UNRESOLVED = 'LEDGER_ADDRESS_UNRESOLVED';
// A price read's stamp window is missing from this node's stored blocks.
const PRICE_CLOCK_WINDOW_UNAVAILABLE = 'PRICE_CLOCK_WINDOW_UNAVAILABLE';

/**
 * Re-throw errors that are infrastructure faults, never contract outcomes.
 *
 * Several action handlers wrap their VM/state/emission apply block in a catch
 * that rolls back to a savepoint and records a consensus verdict (a denied
 * guard, a 'failed'/'error' status, a deleted contract, a dropped callback).
 * That is correct ONLY for a deterministic, contract-caused failure. An
 * infrastructure fault handled the same way commits a validator-local,
 * non-deterministic verdict into the block hash and forks the chain, because
 * a healthy peer records the opposite outcome. These fault classes must instead
 * HALT block processing so the whole block rolls back and retries (the host
 * assert and the UTXO tracker outage are commented at their checks below):
 *
 *   1. A VM host fault (HostFaultError, code 'EXECUTOR_UNAVAILABLE'): the
 *      out-of-process executor cannot run ANY contract on this machine. Its
 *      docstring (xchain-vm/src/errors.js) states it is not a contract outcome
 *      and callers must halt and retry. XChainIndexer.js and the controller-
 *      guard direct VM call already honour this; the emission catches did not.
 *
 *   2. A MariaDB driver-level fault: contract logic never produces a numeric
 *      `errno`, so any errno is an infrastructure error. A missing table or
 *      column on a forward path means this node lacks schema its peers use.
 *      It must halt rather than record a node-local verdict. Rollback-only
 *      schema-gap tolerance stays local to the delete or probe that needs it.
 *
 *   3. The price-barrier deferral (code 'PRICE_BARRIER_DEFERRED'): this
 *      block skipped the hub price-mirror barrier and then read the mirror
 *      anyway, so its read is uncovered on THIS node only. The assertion's
 *      contract is a rollback plus a retry with the barrier enforced, which a
 *      swallowing catch cancels.
 *
 *   4. A connection-acquisition outage (code 'DB_CONNECTION_UNAVAILABLE'):
 *      contract logic never ran, while a healthy peer could acquire its
 *      connection. Recording a verdict would make the outage part of state.
 *
 *   5. An unresolved ledger address (code 'LEDGER_ADDRESS_UNRESOLVED'): a
 *      credit, debit or escrow for an address that resolved to no id. It means
 *      node-local index state went wrong, so the block must retry, not settle.
 *
 * A genuine deterministic contract failure (a reverted emission, an
 * insufficient-balance emit.send) carries no errno and is NOT re-thrown, so
 * verdict semantics for non-fault inputs are unchanged.
 *
 * @param {*} e caught error
 */
function rethrowIfInfraFault(e){
    if(e && e.code === 'EXECUTOR_UNAVAILABLE') throw e;
    // Host assert: an injected execution context missing TX_HASH after the
    // SYNTH_EXEC_TX_HASH flag-day is a regressed injector site (host bug), never a
    // contract outcome; swallowing it as a callback verdict would commit the very
    // stranding the assert exists to prevent. Deterministic on every node running
    // the same code, so halting is loud, not forking.
    if(e && e.code === 'EXEC_CONTEXT_TX_HASH_MISSING') throw e;
    // Price-barrier deferral: db.assertPriceBarrierNotSkipped() fires when this
    // block skipped the hub price-mirror barrier and then read the mirror anyway. It is a
    // node-local coverage verdict, not a contract outcome, and its whole contract is that
    // the block rolls back and retries with the barrier enforced. Swallowing it commits an
    // uncovered-mirror verdict that healthy peers do not reach (a prior incident recorded
    // every XCALL execution injected on a transaction-less block as result_status='error').
    if(e && e.code === 'PRICE_BARRIER_DEFERRED') throw e;
    // Remote-token barrier deferral: the same node-local coverage verdict for the admitted
    // remote-token pin read (db.assertRemoteTokenBarrierNotSkipped()), retried the same way.
    if(e && e.code === 'REMOTE_TOKEN_BARRIER_DEFERRED') throw e;
    // Capability proof deferral: db.assertCapabilityProofNotHeld() fires when a quorum read
    // keys on a snapshot whose rows are still held for their proof. A verdict computed from
    // the partial set is node-local, so the block rolls back and waits for the proof.
    if(e && e.code === 'CAPABILITY_PROOF_DEFERRED') throw e;
    // UTXO tracker gave no answer (unreachable, non-2xx, unreadable, unconfigured): a
    // node-local fault whose healthy peers got an answer, so a verdict here would fork.
    if(e && e.code === 'UTXO_TRACKER_UNAVAILABLE') throw e;
    // Connection acquisition failed locally, so no deterministic contract verdict exists.
    if(e && e.code === DB_CONNECTION_UNAVAILABLE) throw e;
    if(e && e.code === LEDGER_ADDRESS_UNRESOLVED) throw e;
    // Peers holding the window price the read, so a verdict without it would be node-local.
    if(e && e.code === PRICE_CLOCK_WINDOW_UNAVAILABLE) throw e;
    if(e && typeof e.errno === 'number') throw e;
}

module.exports = { DB_CONNECTION_UNAVAILABLE, LEDGER_ADDRESS_UNRESOLVED, PRICE_CLOCK_WINDOW_UNAVAILABLE,
                   rethrowIfInfraFault };
