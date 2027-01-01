/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * The pre-flight's own running total over a fee output that several fees share.
 *
 * On chain every fee of a BATCH, and every leg of an AIRDROP, draws from the one output that pays
 * the fee address. The dry-run judges each of them against the whole output, so its verdicts are
 * corrected here by asking the chain's check again, in order, with a throwaway total.
 *
 ********************************************************************/

'use strict';

const { batchStagedXchainFee } = require('./quote_answers.js');
const { maxPriceAgeSecondsAt } = require('../../utility/price_age/oracle_price_age.js');

const AFTER_REFUSED = 'not judged: an earlier command of this batch is refused for its fee';
const AFTER_UNREAD  = 'not judged: the fee of an earlier command of this batch is not known';

// A function that draws one list of fees from the outputs and answers the first refusal, or null.
// The prices are read once: every fee of one transaction is valued at the same block.
async function feeDrawer(actions, run, outputs){
    let { util, config } = actions, coin = config['COIN'];
    let db = actions.indexerDb.apiView();
    let prices = await util.getFeeOraclePrices(db, coin, run.blockIndex, run.blockTime,
        maxPriceAgeSecondsAt(config, config['NETWORK'], coin, run.blockIndex));
    let check = Object.create(util, { getFeeOraclePrices: { value: async () => prices } });
    let data  = { COIN: coin, BLOCK_INDEX: run.blockIndex, BLOCK_TIME: run.blockTime,
        BATCH_VALUE_LEDGER: { nativeFeeConsumed: '0' } };
    return async (amounts) => {
        for(let amount of amounts){
            let verdict = await check.validateNativeCoinFee(data, { AMOUNT: amount }, db, outputs);
            if(!verdict.valid) return 'invalid: ' + verdict.error;
        }
        return null;
    };
}

// Later commands may lean on a refused one, so after the first refusal nothing is called valid.
async function drawBatch(run, feesOf, draw, feeActions){
    let doubt = null, rows = [];
    for(let [index, row] of run.subCommands.entries()){
        if(row.status === 'valid'){
            let refused = doubt ? null : await draw(feesOf[index]);
            if(doubt || refused) row = Object.assign({}, row, doubt ? { status: null, refused: doubt } : { status: refused });
            if(refused) doubt = AFTER_REFUSED;
        } else if(row.status === null && feeActions.has(row.action)) doubt = doubt || AFTER_UNREAD;
        rows.push(row);
    }
    return rows;
}

/**
 * Corrects a valid run whose fees share `outputs`, and names the whole fee. A run with at most one
 * fee is returned as it came: the dry-run already judged that one against the output.
 */
async function drawFeeOutputs(actions, run, action, outputs, feeActions){
    if(run.status !== 'valid') return run;
    let sum = (amounts) => amounts.reduce((total, amount) => actions.util.bcadd(total, amount, 8), '0');
    let charged = (amounts) => amounts.filter((amount) => actions.util.bcgt(amount, 0));
    if(action === 'BATCH' && Array.isArray(run.subCommands)){
        let batch = batchStagedXchainFee(actions, run, action);
        if(batch.error) return Object.assign({}, run, { status: null, error: batch.error });
        let feesOf = run.batchFees.map((leg) => charged(Array.isArray(leg.xchainFees) ? leg.xchainFees : [leg.xchainFee]));
        let unread = run.subCommands.some((row) => row.status === null && feeActions.has(row.action));
        let fee    = unread ? null : batch.amount;
        if(feesOf.flat().length < 2 && !unread) return Object.assign({}, run, { xchainFee: fee });
        return Object.assign({}, run, { xchainFee: fee,
            subCommands: await drawBatch(run, feesOf, await feeDrawer(actions, run, outputs), feeActions) });
    }
    let legs = charged(Array.isArray(run.nativeFeeLegs) ? run.nativeFeeLegs : []);
    if(legs.length < 2) return run;
    let refused = await (await feeDrawer(actions, run, outputs))(legs);
    return Object.assign({}, run, { xchainFee: sum(legs) }, refused ? { status: refused } : null);
}

module.exports = { drawFeeOutputs };
