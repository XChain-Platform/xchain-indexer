// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const { getLogger } = require('../../observability/index.js');

// Deliver one push over the wire for its push_type. This is the dispatch table
// alone, so the caller's success/failure
// bookkeeping stays in one place. Returns false when the row was already
// terminally recorded here (unknown push_type, never sent to the hub); errors
// from hubClient propagate to the caller's try/catch unchanged.
async function deliverHubPush(queue, row, payload, client){
    client = client || queue.hubClient;
    if(row.push_type === 'price_round'){
        await client.pushPriceRound(payload);
    } else if(row.push_type === 'oracle_price'){
        await client.pushOraclePrice(payload);
    } else if(row.push_type === 'price_batch'){
        // PRICE v0: a signed window of rounds, delivered to pushpricebatch.
        await client.pushPriceBatch(payload);
    } else if(row.push_type === 'attest_batch'){
        // ATTEST v5: a signed window of finalized attestation responses parsed off
        // the DOGE rail, delivered to pushattestbatch.
        await client.pushAttestBatch(payload);
    } else if(row.push_type === 'price_retraction'){
        // Reorg retraction written ahead by src/rollback/commit.js inside the rollback
        // transaction, drained here when its post-commit delivery did not succeed.
        // pushpricereorg is idempotent over a replayed range. A deferred drain bounds the
        // delete to the CLOSED range [action_index, last_action_index] so a row re-published
        // at A' inside the original open-ended range is not wiped. Old queued rows (no
        // last_action_index) fall back to open-ended via undefined. retraction_generation
        // fences the delete to push_generation <= it; absent on old queued rows.
        // batches names the retracted PRICE batch round windows; rows staged before it
        // existed carry none and keep the four-argument call.
        let args = [payload.coin, payload.action_index, payload.last_action_index, payload.retraction_generation];
        if(Array.isArray(payload.batches)) args.push(payload.batches);
        await client.retractPriceRange(...args);
    } else if(row.push_type === 'xcall_retraction'){
        // Reorg XCALL relay retraction written ahead by src/rollback/commit.js, drained here
        // when its post-commit delivery did not succeed. retractXcallRange is idempotent over a replayed range; closed-range bounded + gen-fenced.
        await client.retractXcallRange(
            payload.coin, payload.action_index, payload.last_action_index, payload.retraction_generation);
    } else if(row.push_type === 'attest_batch_retraction'){
        // Reorg ATTEST batch-link retraction written ahead by src/rollback/commit.js, drained
        // here when its post-commit delivery did not succeed. Keyed on ONE batch rather than on an action range (the hub clears a
        // link column, never a row), and idempotent: the hub answers a retraction that
        // matches no link with an accepted no-op, so a replayed drain is free.
        await client.retractAttestBatch(payload.coin, payload);
    } else if(row.push_type === 'match_retraction'){
        // Reorg DEX cross-chain match retraction written ahead by src/rollback/commit.js,
        // drained here when its post-commit delivery did not succeed. retractMatchRange is idempotent over a replayed range; closed-range bounded + gen-fenced.
        await client.retractMatchRange(
            payload.coin, payload.action_index, payload.last_action_index, payload.retraction_generation);
    } else if(row.push_type === 'bridge_retraction'){
        // Reorg bridge transfer retraction written ahead by src/rollback/commit.js, drained
        // here when its post-commit delivery did not succeed. retractBridgeRange is idempotent over a replayed range; closed-range bounded + gen-fenced.
        await client.retractBridgeRange(
            payload.coin, payload.action_index, payload.last_action_index, payload.retraction_generation);
    } else {
        getLogger().warn('HubPushQueue: row ' + row.id + ' has unknown push_type "' +
            row.push_type + '", marking failed');
        await queue.indexerDb.recordHubPushAttempt(row.id, 'unknown push_type', 1);
        return false;
    }
    return true;
}

module.exports = deliverHubPush;
