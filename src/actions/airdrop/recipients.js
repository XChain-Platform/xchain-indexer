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
 * XChain Platform Action - AIRDROP: recipients
 *
 * Who a leg's LIST reaches, and which of them the TICK's own allow and
 * block lists admit.
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry');
const { collectTickHolders } = require('../../utility/list_tick/airdrop_holders.js');
const { touchedKeyCapActive, MAX_TOUCHED_KEYS_PER_TX } = require('../../consensus/gates/touched_key_cap.js');

const LIST_TICK_COIN_GATE = 'list_tick_coin_activation.LIST_TICK_COIN_ACTIVATION';

// Installed onto Airdrop.prototype by index.js; each method runs with `this` bound to the
// handler, exactly as the class method it was.
module.exports = {

    // Above the touched-key gate, judge and expand every leg before any is recorded and keep the
    // verdicts on ctx.expanded for the leg loop. Legs that together reach more recipients than
    // the cap refuse the whole action, recorded as one leg. Returns the legs to process.
    async capAirdropRecipients(airdrops, data, ctx){
        ctx.expanded = null;
        if(!touchedKeyCapActive(this.config, data['BLOCK_INDEX']))
            return airdrops;
        let legs = [];
        let reached = 0;
        for(let info of airdrops){
            let tokenInfo;
            ({ data, tokenInfo } = this.setAirdropLegFields(info, data, ctx.origError, ctx.ticks));
            let leg = await this.validateAirdropLeg(data, tokenInfo, data, ctx.origError, ctx.lookupBudget);
            let recipients = await this.expandAirdropRecipients(leg.type, leg.list, data, leg.error);
            legs.push({ leg, recipients });
            reached += recipients.size;
            if(reached > MAX_TOUCHED_KEYS_PER_TX){
                ctx.origError = 'invalid: AIRDROP (too many recipients)';
                return airdrops.slice(0, 1);
            }
        }
        ctx.expanded = legs;
        return airdrops;
    },

    // One leg's verdict and recipients: the pre-pass's when it ran, else judged here in leg order
    async judgeAirdropLeg(idx, airdrop, tokenInfo, data, error, ctx){
        if(ctx.expanded)
            return ctx.expanded[idx];
        let leg = await this.validateAirdropLeg(airdrop, tokenInfo, data, error, ctx.lookupBudget);
        let recipients = await this.expandAirdropRecipients(leg.type, leg.list, data, leg.error);
        return { leg, recipients };
    },

    // The addresses a leg's LIST reaches: every current holder of each listed tick for a TICK
    // LIST, exactly the listed addresses for an ADDRESS LIST, none when the leg already failed
    async expandAirdropRecipients(type, list, data, error){
        // Set of addresses that will receive this AIRDROP. A Set, not an array: membership is
        // tested once per holder and a list can carry thousands of addresses (see mapper.js),
        // so an array made dedup O(n^2) on the synchronous per-block path. Set over a plain
        // object (the dividend/index.js and callback.js idiom) because insertion order is guaranteed,
        // keeping the credit order below deterministic for consensus.
        let recipients = new Set();

        // TICK LIST: expand to all current holders of each listed tick.
        if(!error && this.listTypes.indexOf(type)!=-1){
            if(type==1)
                recipients = await collectTickHolders(list, {
                    active: gateRegistry.activeAt(LIST_TICK_COIN_GATE, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null),
                    coin: this.config['COIN'],
                    coins: this.config['COINS'],
                    getTickerId: tick => this.indexerDb.getTickerId(tick),
                    getHolders: tick => this.indexerDb.getHolders(tick, data['BLOCK_INDEX'], data['ACTION_INDEX']),
                });
        }

        // ADDRESS LIST: recipients are exactly the listed addresses.
        if(!error && type==2)
            recipients = new Set(list);

        return recipients;
    },

    // Build out array of recipient addresses that are allowed to receive the airdrop
    // Fetch TICK's allow/block lists ONCE before the recipient loop, then check membership in
    // memory via Sets.
    // Resolve both the token's list pointers and list members at this action's
    // BLOCK_INDEX, unlike readTickListPolicy's TOKEN_GATE_LIST_AT_BLOCK-gated SOURCE read.
    // Keep any alignment of those replay scopes behind its own activation gate.
    // Probe each recipient in O(1) instead of scanning the list for every recipient. The
    // approved set is unchanged by this: membership is the only thing asked of the two
    // lists, so their own order never mattered. Determinism rides on `recipients`
    // iteration order, which Sets preserve, and therefore on the insertion order of
    // `approved` and of the credits built from it downstream; an empty list stays truthy
    // as a Set exactly as it was as an array, so an empty ALLOW_LIST still approves
    // nobody.
    async approveAirdropRecipients(recipients, tokenInfo, data){
        let approved = new Set();
        let hasAllowList = tokenInfo && !this.util.isNull(tokenInfo['ALLOW_LIST']) && this.util.isNumeric(tokenInfo['ALLOW_LIST']);
        let hasBlockList = tokenInfo && !this.util.isNull(tokenInfo['BLOCK_LIST']) && this.util.isNumeric(tokenInfo['BLOCK_LIST']);
        let allowMembers = hasAllowList ? await this.indexerDb.getList(tokenInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let blockMembers = hasBlockList ? await this.indexerDb.getList(tokenInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;
        let recipientAllowList = Array.isArray(allowMembers) ? new Set(allowMembers) : null;
        let recipientBlockList = Array.isArray(blockMembers) ? new Set(blockMembers) : null;

        // Verify airdrop is allowed to recipient (allow/block lists)
        for(let address of recipients){
            if(approved.has(address))
                continue;
            let allowed = true;
            // False if we have an ALLOW_LIST and address is NOT on it
            if(allowed && recipientAllowList && !recipientAllowList.has(address))
                allowed = false;
            // False if we have a BLOCK_LIST and address IS on it
            if(allowed && recipientBlockList && recipientBlockList.has(address))
                allowed = false;
            if(allowed)
                approved.add(address);
        }
        return approved;
    }
};
