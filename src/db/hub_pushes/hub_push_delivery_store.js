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

const DEFERRED = 'deferred';
const BACKED_OFF = 'backed_off';

function candidateAddress(candidate){
    return typeof candidate === 'string' ? candidate : candidate && candidate.address;
}

// Keep the earliest hold deadline so a row waiting on several held hubs comes due when the
// first hold ends; a long hold on one hub never delays the retry of another.
function earliestDeadline(currentMs, untilMs){
    if(!untilMs) return currentMs;
    return currentMs ? Math.min(currentMs, untilMs) : untilMs;
}

class HubPushDeliveryStore {

    static get DEFERRED(){ return DEFERRED; }
    static get BACKED_OFF(){ return BACKED_OFF; }

    // Narrow a selector status to the candidates that may receive write keys: a gethubs-learned
    // address is never one, and a configured address joins only when it is itself a candidate,
    // so the delivery set never grows past the selector's own candidates.
    static configuredCandidates(status){
        if(!status || !Array.isArray(status.candidates)) return null;
        if(!Array.isArray(status.trusted)) return status.candidates;
        return status.candidates.filter(candidate => status.trusted.includes(candidateAddress(candidate)));
    }

    constructor(queue, selector){
        this.queue = queue;
        this.indexerDb = queue.indexerDb;
        this.hubClient = queue.hubClient;
        this.hubSelector = selector || queue.indexer.hubSelector || queue.indexer.selector ||
            (this.hubClient && (this.hubClient.selector || this.hubClient.hubSelector)) || null;
    }

    candidateAddresses(){
        if(!this.hubSelector) return [];
        let status = (typeof this.hubSelector.status === 'function')
            ? this.hubSelector.status() : this.hubSelector;
        if((status && (status.pinned === true || status.mode === 'pinned')) ||
           this.hubSelector.pinned === true ||
           (typeof this.hubSelector.isPinned === 'function' && this.hubSelector.isPinned()))
            return [];
        let candidates = HubPushDeliveryStore.configuredCandidates(status);
        if(!Array.isArray(candidates) && Array.isArray(this.hubSelector.candidates))
            candidates = this.hubSelector.candidates;
        if(!Array.isArray(candidates)) return [];
        return [...new Set(candidates.map(candidateAddress)
            .filter(address => typeof address === 'string' && address.length > 0))];
    }

    clientForAddress(address){
        let base = this.hubClient;
        let client = Object.create(base);
        client.hubUrl = address;
        client.call = (method, params, apiKeyOverride, urlOverride) =>
            base.call(method, params, apiKeyOverride, urlOverride || address);
        return client;
    }

    parseDeliveredTo(value){
        if(value == null) return new Set();
        if(Buffer.isBuffer(value)) value = value.toString('utf8');
        if(typeof value === 'string'){
            try { value = JSON.parse(value); }
            catch (err) { return new Set(); }
        }
        if(!Array.isArray(value)) return new Set();
        return new Set(value.filter(address => typeof address === 'string'));
    }

    async getDeliveredTo(rowId){
        let rows = await this.indexerDb.poolQuery(
            'SELECT delivered_to FROM pending_hub_pushes WHERE id = ?', [rowId]);
        return this.parseDeliveredTo(rows && rows[0] && rows[0].delivered_to);
    }

    async markDelivered(rowId, address){
        await this.indexerDb.poolQuery(
            `UPDATE pending_hub_pushes
                SET delivered_to = JSON_ARRAY_APPEND(
                    COALESCE(delivered_to, JSON_ARRAY()), '$', ?)
              WHERE id = ?
                AND NOT JSON_CONTAINS(
                    COALESCE(delivered_to, JSON_ARRAY()), JSON_QUOTE(?), '$')`,
            [address, rowId, address]
        );
    }

    // Settle a row after a LIVE post-commit send reached `address`. With no unpinned
    // candidates the row is done; otherwise record that hub and drop the row only once
    // every candidate has it, so the drain still fans it out to the rest.
    async settleLiveDelivery(rowId, address){
        let candidates = this.candidateAddresses();
        if(candidates.length === 0){
            await this.indexerDb.markHubPushDelivered(rowId);
            return;
        }
        if(typeof address === 'string' && address.length > 0)
            await this.markDelivered(rowId, address);
        let deliveredTo = await this.getDeliveredTo(rowId);
        if(candidates.every(candidate => deliveredTo.has(candidate)))
            await this.indexerDb.markHubPushDelivered(rowId);
    }

    async attempt(row, candidates){
        let parsed = await this.queue.parseHubPushPayload(row);
        if(parsed === null) return BACKED_OFF;

        let deliveredTo = await this.getDeliveredTo(row.id);
        let firstError = null;
        let deferredUntilMs = 0;
        for(let address of candidates){
            if(this.queue.paused) return false;
            if(deliveredTo.has(address)) continue;
            let heldUntilMs = typeof this.queue.hubAddressHeldUntil === 'function'
                ? this.queue.hubAddressHeldUntil(address) : 0;
            if(heldUntilMs){
                deferredUntilMs = earliestDeadline(deferredUntilMs, heldUntilMs);
                continue;
            }
            try {
                let delivered = await this.queue.deliverHubPush(
                    row, parsed.payload, this.clientForAddress(address));
                if(!delivered) return BACKED_OFF;
                await this.markDelivered(row.id, address);
                deliveredTo.add(address);
                getLogger().info('HubPushQueue: delivered ' + row.push_type + ' row ' + row.id +
                    ' to ' + address);
            } catch (err){
                if(err && err.rateLimited){
                    deferredUntilMs = earliestDeadline(deferredUntilMs,
                        this.queue.holdHubAddress(address, row, err));
                } else if(!firstError) firstError = err;
            }
        }

        if(candidates.every(address => deliveredTo.has(address))){
            await this.indexerDb.markHubPushDelivered(row.id);
            return true;
        }
        if(firstError){
            let attemptNo = (Number(row.attempts) || 0) + 1;
            await this.queue.recordHubPushFailure(row, firstError, attemptNo);
            return BACKED_OFF;
        } else if(deferredUntilMs){
            await this.queue.deferHubPush(row, deferredUntilMs);
            return DEFERRED;
        }
        return false;
    }
}

module.exports = HubPushDeliveryStore;
