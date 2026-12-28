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
 * Shared builder for system-injected EXECUTE contexts.
 *
 * Five injector sites synthesize an EXECUTE with no transaction of its own
 * (actions/attest response + expiry callbacks, actions/vote poll-finalize callback,
 * actions/xcall result callback, and actions/xexec, the mirror-driven cross-chain
 * call on the target chain). Each used to hand-roll the identity tuple, and
 * two of them omitted TX_HASH: a contract that emitted ATTEST/XCALL from
 * inside such a callback got a request_id from the VM (which tolerates a
 * missing txHash), was charged gas, and then had the emission hard-rejected
 * by the indexer's TX_HASH check, stranding the contract on an id that never
 * resolves. This module is the single place the tuple is built, so a new
 * site cannot regress the class; execute.js additionally hard-asserts (post
 * flag-day) that every injected context carries a TX_HASH.
 *
 * Synthetic TX_HASH derivation is consensus: sha256 of the colon-delimited
 * preimage `TAG:NETWORK:CHAIN:UNIQUE_ID`, byte-identical to the original
 * inline xcall.js 'XCALLCB' synthesis it generalizes. The hash namespaces
 * everything the callback itself emits (ATTEST request_ids, XCALL call_ids,
 * emit.execute subtrees) collision-free per trigger.
 *
 ********************************************************************/

'use strict';

const crypto = require('crypto');

// protocol_changes.js gate: below the activation the two historically-broken
// sites keep omitting TX_HASH (legacy behavior, so a from-genesis mainnet
// replay stays byte-identical); at/above it every injected context carries a
// real or synthesized TX_HASH and execute.js hard-asserts the invariant.
const SYNTH_EXEC_TX_HASH = 'SYNTH_EXEC_TX_HASH';

// Per-site synthesis tags. One tag per injector, so ids derived inside a
// callback can never collide across trigger kinds even for equal unique ids.
// 'XCALLCB' predates this module and MUST stay byte-identical (live consensus).
const SYNTH_TAGS = {
    ATTEST_EXPIRE_CALLBACK: 'ATTESTEXPCB',
    // The hub-mirror-applied ATTEST v1 response. It has no transaction of its own
    // (that is the whole point of the mirror), so both the synthesized v1 action's
    // TX_HASH and the callback EXECUTE it injects derive from this tag. A tag
    // distinct from ATTESTEXPCB is load-bearing: one request can only ever take one
    // of the two paths, but the ids a callback derives must not depend on which,
    // and a shared tag would make an expiry and a mirror apply for the same
    // request_id collide on identical ids.
    ATTEST_MIRROR_RESPONSE: 'ATTESTMIRROR',
    VOTE_CALLBACK:          'VOTECB',
    XCALL_CALLBACK:         'XCALLCB',
    // The hub-mirror-driven cross-chain execution on the TARGET chain (actions/xexec),
    // distinct from XCALLCB, the result callback back on the source chain. 'XCALL'
    // predates this module and MUST stay byte-identical (live consensus).
    XCALL_EXEC:             'XCALL',
};

// The context key that marks a framework-injected callback, and the gate under which
// such a callback runs with its argument array intact instead of a '|' join and split.
const FRAMEWORK_CALLBACK  = 'IS_FRAMEWORK_CALLBACK';
const CALLBACK_ARGS_EXACT = 'CALLBACK_ARGS_EXACT';

/**
 * Deterministic synthetic TX_HASH for an injected execution with no real
 * on-chain transaction behind it.
 *
 * @param {string} tag      one of SYNTH_TAGS (site namespace)
 * @param {string} network  config NETWORK (mainnet/testnet/regtest)
 * @param {string} chain    config CHAIN (BTC/LTC/DOGE)
 * @param {string} uniqueId per-trigger unique id (request_id, call_id, poll action_index)
 * @returns {string} 64-hex sha256
 */
function synthesizeTxHash(tag, network, chain, uniqueId){
    return crypto.createHash('sha256')
        .update(String(tag) + ':' + String(network) + ':' + String(chain) + ':' + String(uniqueId))
        .digest('hex');
}

/**
 * Build the emissionData/executionData context for a system-injected callback
 * EXECUTE. Every injector site MUST build its context here.
 *
 * @param {object} opts
 * @param {string} opts.chain          config CHAIN
 * @param {string} [opts.sourceChain]  chain that names SOURCE/FEE_PAYER when the caller is
 *        a contract on ANOTHER chain (cross-chain execution); defaults to opts.chain.
 *        TX_HASH synthesis always namespaces by opts.chain
 * @param {string} [opts.network]      config NETWORK (required when synthesizing)
 * @param {number|string} opts.contractIndex  contract action_index (SOURCE/FEE_PAYER = contract address)
 * @param {number} opts.actionIndex    pre-created action index for the injected EXECUTE
 * @param {number} opts.blockIndex     injecting block
 * @param {number} [opts.blockTime]    injecting block time
 * @param {number} opts.emitter        EMITTER action_index (the triggering action)
 * @param {string} [opts.txHash]       real TX_HASH when the trigger rode an on-chain tx
 * @param {string} [opts.synthTag]     SYNTH_TAGS entry for synthesis when no real hash exists
 * @param {string|number} [opts.synthId] per-trigger unique id for synthesis
 * @param {boolean} [opts.includeTxHash=true] false reproduces the pre-flag-day
 *        legacy context (no TX_HASH key); callers gate this on SYNTH_EXEC_TX_HASH
 * @param {object} [opts.extra]        site-specific fields merged verbatim
 *        (TX_INDEX/TX_VOUT, CALL_DEPTH, VM_GAS_LIMIT, CROSS_HOPS, ...)
 * @param {boolean} [opts.callback=false] true for an ATTEST, XCALL or binding VOTE
 *        callback, whose arguments the framework built as an array; EXECUTE runs
 *        that array as is from CALLBACK_ARGS_EXACT on (actions/execute/validate.js)
 * @returns {object} the context object to pass to actionExecute.parse
 */
function buildInjectedExecContext(opts){
    const o = opts || {};
    for(const key of ['chain', 'contractIndex', 'actionIndex', 'blockIndex', 'emitter']){
        if(o[key] === undefined || o[key] === null)
            throw new Error('buildInjectedExecContext: missing required field ' + key);
    }

    const includeTxHash = (o.includeTxHash === undefined) ? true : Boolean(o.includeTxHash);
    let txHash = null;
    if(includeTxHash){
        if(o.txHash){
            txHash = o.txHash;
        } else if(o.synthTag && o.network && o.synthId !== undefined && o.synthId !== null && o.synthId !== ''){
            txHash = synthesizeTxHash(o.synthTag, o.network, o.chain, o.synthId);
        } else {
            // Fail loudly at the injector, not three layers down when the
            // callback's own emission is hard-rejected for a missing TX_HASH.
            throw new Error('buildInjectedExecContext: TX_HASH required but neither txHash nor (synthTag+network+synthId) provided');
        }
    }

    // Address the caller on its own chain; only a cross-chain execution differs from opts.chain.
    const sourceChain = (o.sourceChain === undefined || o.sourceChain === null) ? o.chain : o.sourceChain;
    const source = 'C:' + sourceChain + ':' + o.contractIndex;
    const context = {
        ACTION_INDEX: o.actionIndex,
        SOURCE:       source,
        FEE_PAYER:    source,
        BLOCK_INDEX:  o.blockIndex,
        BLOCK_TIME:   o.blockTime,
        FORMAT:       0,
        IS_EMISSION:  true,
        EMITTER:      o.emitter,
        // Top-level issuance budget for this injected execution's whole emission subtree
        // (EMISSION_ISSUANCE_LIMITS), consumed in issue.js. An injected callback has
        // no transaction of its own to draw from, and it IS a root execution, so it gets a
        // fresh budget rather than inheriting one - the same scope a real transaction has.
        // Built here rather than at each injector site for the reason this module
        // exists: a new site must not be able to omit it and reopen the hole.
        ISSUANCE_LIMIT_LEDGER: { topLevel: 0 },
        EMISSION_LIMIT_LEDGER: { count: 0 },
        ...(o.extra || {}),
    };
    if(txHash) context.TX_HASH = txHash;
    // Only an injector sets this, never the wire: a user-broadcast EXECUTE keeps its
    // '|'-delimited argument semantics. The key is read in actions/execute/validate.js
    // and never stored or carried into a nested emission's context.
    if(o.callback) context[FRAMEWORK_CALLBACK] = true;
    return context;
}

module.exports = { buildInjectedExecContext, synthesizeTxHash, SYNTH_EXEC_TX_HASH, SYNTH_TAGS,
                   FRAMEWORK_CALLBACK, CALLBACK_ARGS_EXACT };
