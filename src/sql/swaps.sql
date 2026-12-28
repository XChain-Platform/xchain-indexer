--********************************************************************
--
-- Copyright © 2025-2026 Dankest, LLC
-- Based on XChain Platform by Dankest, LLC - https://dankest.llc
--
-- SPDX-License-Identifier: AGPL-3.0-or-later
--
-- This file is part of XChain Platform. Licensed under the GNU Affero
-- General Public License v3.0 or later; see LICENSE.md. A commercial
-- license (without AGPL source-disclosure terms) is available -
-- contact legal@dankest.llc.
--
--********************************************************************

DROP TABLE IF EXISTS swaps;
CREATE TABLE swaps (
    action_index     BIGINT UNSIGNED NOT NULL, -- Unique action index
    give_coin_id     BIGINT UNSIGNED,          -- id of record in index_coins table
    give_tick_id     BIGINT UNSIGNED,          -- id of record in index_tickers table
    give_amount      VARCHAR(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci,             -- Amount of GIVE_TICK in swap
    get_coin_id      BIGINT UNSIGNED,          -- id of record in index_coins table
    get_tick_id      BIGINT UNSIGNED,          -- id of record in index_tickers table
    get_amount       VARCHAR(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci,             -- Amount of GET_TICK in swap
    get_address_id   BIGINT UNSIGNED,          -- id of record in index_addresses table
    give_ownership   TINYINT(1) NOT NULL DEFAULT 0, -- 1 = swap escrows GIVE_TICK ownership instead of a balance amount
    get_ownership    TINYINT(1) NOT NULL DEFAULT 0, -- 1 = swap requires matcher to currently own GET_TICK and transfer it
    expiration       BIGINT UNSIGNED,          -- unix timestamp of swap expiration date/time
    allow_list       BIGINT UNSIGNED,          -- action_index of a list from the lists table
    block_list       BIGINT UNSIGNED,          -- action_index of a list from the lists table
    memo_id          BIGINT UNSIGNED,          -- id of record in index_memos table
    status_id        BIGINT UNSIGNED,          -- id of record in index_statuses table (status of open swap tx)
    payout_legs      TEXT                      -- programmable policy: JSON [{to,bps}] royalty/fee split of seller proceeds, applied at match (NULL = none)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE UNIQUE INDEX action_index   ON swaps (action_index);
CREATE        INDEX give_coin_id   ON swaps (give_coin_id);
CREATE        INDEX give_tick_id   ON swaps (give_tick_id);
CREATE        INDEX get_coin_id    ON swaps (get_coin_id);
CREATE        INDEX get_tick_id    ON swaps (get_tick_id);
CREATE        INDEX allow_list     ON swaps (allow_list);
CREATE        INDEX block_list     ON swaps (block_list);
CREATE        INDEX get_address_id ON swaps (get_address_id);
CREATE        INDEX memo_id        ON swaps (memo_id);
CREATE        INDEX status_id      ON swaps (status_id);
CREATE        INDEX give_ownership ON swaps (give_ownership);
CREATE        INDEX get_ownership  ON swaps (get_ownership);
CREATE        INDEX match_book     ON swaps (get_coin_id, get_tick_id, give_coin_id, give_tick_id, action_index);
