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

DROP TABLE IF EXISTS stats_token;
CREATE TABLE stats_token (
    tick_id         BIGINT UNSIGNED NOT NULL PRIMARY KEY,      -- token ticker identifier
    holders         INT UNSIGNED NOT NULL DEFAULT 0,           -- addresses holding a positive balance
    dispenses_valid INT UNSIGNED NOT NULL DEFAULT 0,           -- valid dispense count
    supply_num      DECIMAL(65,18) NOT NULL DEFAULT 0,         -- exact current token supply
    updated_block   BIGINT UNSIGNED NOT NULL DEFAULT 0         -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX holders         ON stats_token (holders, tick_id);
CREATE INDEX dispenses_valid ON stats_token (dispenses_valid, tick_id);
CREATE INDEX supply_num      ON stats_token (supply_num, tick_id);
