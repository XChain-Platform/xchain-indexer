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

DROP TABLE IF EXISTS stats_dispenser;
CREATE TABLE stats_dispenser (
    dispenser_action_index BIGINT UNSIGNED NOT NULL PRIMARY KEY, -- dispenser creation action
    status                 VARCHAR(40) NOT NULL,                  -- current dispenser status
    tries                  INT UNSIGNED NOT NULL DEFAULT 0,      -- dispense attempts
    valid                  INT UNSIGNED NOT NULL DEFAULT 0,      -- valid dispense attempts
    last_time              BIGINT UNSIGNED NULL,                 -- time of the newest dispense
    stock_num              DECIMAL(65,18) NULL,                  -- exact available stock
    lot_num                DECIMAL(65,18) NULL,                  -- exact native-coin lot price
    updated_block          BIGINT UNSIGNED NOT NULL DEFAULT 0    -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX status    ON stats_dispenser (status, dispenser_action_index);
CREATE INDEX valid     ON stats_dispenser (valid, dispenser_action_index);
CREATE INDEX tries     ON stats_dispenser (tries, dispenser_action_index);
CREATE INDEX stock_num ON stats_dispenser (stock_num, dispenser_action_index);
CREATE INDEX lot_num   ON stats_dispenser (lot_num, dispenser_action_index);
