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
 * XChain Indexer - Database: the tick a refused deposit or withdrawal row may carry
 *
 ********************************************************************/

'use strict';

const { isStateCommitmentActive } = require('../consensus/gates/state_commitment_gate.js');

// A refused row with a zero byte in its token name stores NULL, omitting that name from its Merkle leaf.
async function leafTickId(db, tick_id, data){
    if(tick_id === null || data['STATUS'] === 'valid') return tick_id;
    if(!isStateCommitmentActive(data['BLOCK_INDEX'], db.config['NETWORK'], db.config['COIN'])) return tick_id;
    let name = await db.getTicker(tick_id);
    return (name !== null && String(name).includes('\u0000')) ? null : tick_id;
}

module.exports = { leafTickId };
