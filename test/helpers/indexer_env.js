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

function restore(key, value){
    if(value === undefined) delete process.env[key];
    else process.env[key] = value;
}

function useIndexerEnv(coin, network){
    let previousCoin;
    let previousNetwork;
    before(function(){
        previousCoin = process.env.INDEXER_COIN;
        previousNetwork = process.env.INDEXER_NETWORK;
        process.env.INDEXER_COIN = coin;
        process.env.INDEXER_NETWORK = network;
    });
    after(function(){
        restore('INDEXER_COIN', previousCoin);
        restore('INDEXER_NETWORK', previousNetwork);
    });
}

module.exports = { useIndexerEnv };
