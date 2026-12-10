-- xchain:migration mode=auto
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

CREATE TABLE IF NOT EXISTS stats_counts (
    scope         VARCHAR(32) NOT NULL,                                             -- counter family namespace
    bucket        VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, -- counter bucket key
    value         DECIMAL(65,18) NOT NULL DEFAULT 0,                               -- exact counter value
    last_index    BIGINT UNSIGNED NOT NULL DEFAULT 0,                              -- newest contributing index
    updated_block BIGINT UNSIGNED NOT NULL DEFAULT 0,                              -- block of the latest refresh
    PRIMARY KEY (scope, bucket)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX IF NOT EXISTS scope_value ON stats_counts (scope, value, last_index, bucket);

CREATE TABLE IF NOT EXISTS stats_members (
    scope         VARCHAR(32) NOT NULL,                                             -- membership family namespace
    entity_id     BIGINT UNSIGNED NOT NULL,                                        -- member identifier within the scope
    state         VARCHAR(40) NULL,                                                 -- current member state
    buckets       TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,         -- newline-delimited counter memberships
    updated_block BIGINT UNSIGNED NOT NULL DEFAULT 0,                              -- block of the latest refresh
    PRIMARY KEY (scope, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX IF NOT EXISTS scope_state ON stats_members (scope, state, entity_id);

CREATE TABLE IF NOT EXISTS stats_token (
    tick_id         BIGINT UNSIGNED NOT NULL PRIMARY KEY,      -- token ticker identifier
    holders         INT UNSIGNED NOT NULL DEFAULT 0,           -- addresses holding a positive balance
    dispenses_valid INT UNSIGNED NOT NULL DEFAULT 0,           -- valid dispense count
    supply_num      DECIMAL(65,18) NOT NULL DEFAULT 0,         -- exact current token supply
    updated_block   BIGINT UNSIGNED NOT NULL DEFAULT 0         -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX IF NOT EXISTS holders         ON stats_token (holders, tick_id);
CREATE INDEX IF NOT EXISTS dispenses_valid ON stats_token (dispenses_valid, tick_id);
CREATE INDEX IF NOT EXISTS supply_num      ON stats_token (supply_num, tick_id);

CREATE TABLE IF NOT EXISTS stats_address (
    source_id          BIGINT UNSIGNED NOT NULL PRIMARY KEY, -- source address identifier
    first_action_index BIGINT UNSIGNED NOT NULL,             -- earliest action sent by the address
    first_block_index  BIGINT UNSIGNED NOT NULL,             -- block containing the earliest action
    last_action_index  BIGINT UNSIGNED NOT NULL,             -- latest action sent by the address
    last_block_index   BIGINT UNSIGNED NOT NULL,             -- block containing the latest action
    first_time         BIGINT UNSIGNED NULL,                 -- time of the earliest action block
    last_time          BIGINT UNSIGNED NULL,                 -- time of the latest action block
    updated_block      BIGINT UNSIGNED NOT NULL DEFAULT 0    -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX IF NOT EXISTS first_action_index ON stats_address (first_action_index);
CREATE INDEX IF NOT EXISTS last_time          ON stats_address (last_time, source_id);

CREATE TABLE IF NOT EXISTS stats_dispenser (
    dispenser_action_index BIGINT UNSIGNED NOT NULL PRIMARY KEY, -- dispenser creation action
    status                 VARCHAR(40) NOT NULL,                  -- current dispenser status
    tries                  INT UNSIGNED NOT NULL DEFAULT 0,      -- dispense attempts
    valid                  INT UNSIGNED NOT NULL DEFAULT 0,      -- valid dispense attempts
    last_time              BIGINT UNSIGNED NULL,                 -- time of the newest dispense
    stock_num              DECIMAL(65,18) NULL,                  -- exact available stock
    lot_num                DECIMAL(65,18) NULL,                  -- exact native-coin lot price
    updated_block          BIGINT UNSIGNED NOT NULL DEFAULT 0    -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX IF NOT EXISTS status    ON stats_dispenser (status, dispenser_action_index);
CREATE INDEX IF NOT EXISTS valid     ON stats_dispenser (valid, dispenser_action_index);
CREATE INDEX IF NOT EXISTS tries     ON stats_dispenser (tries, dispenser_action_index);
CREATE INDEX IF NOT EXISTS stock_num ON stats_dispenser (stock_num, dispenser_action_index);
CREATE INDEX IF NOT EXISTS lot_num   ON stats_dispenser (lot_num, dispenser_action_index);

CREATE TABLE IF NOT EXISTS stats_market (
    market_id         INT UNSIGNED NOT NULL PRIMARY KEY,       -- market identifier
    priced            TINYINT(1) NOT NULL DEFAULT 0,           -- whether the market has a price
    active            TINYINT(1) NOT NULL DEFAULT 0,           -- whether the market is active
    price_num         DECIMAL(65,18) NOT NULL DEFAULT 0,       -- exact latest price
    volume_num        DECIMAL(65,18) NOT NULL DEFAULT 0,       -- exact window volume
    change_num        DECIMAL(65,18) NOT NULL DEFAULT 0,       -- exact signed price change
    abs_change_num    DECIMAL(65,18) NOT NULL DEFAULT 0,       -- exact absolute price change
    native_volume_num DECIMAL(65,18) NULL,                     -- exact volume in native coin
    updated_block     BIGINT UNSIGNED NOT NULL DEFAULT 0       -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX IF NOT EXISTS priced        ON stats_market (priced, market_id);
CREATE INDEX IF NOT EXISTS active_volume ON stats_market (active, volume_num, market_id);
CREATE INDEX IF NOT EXISTS active_change ON stats_market (active, abs_change_num, market_id);
