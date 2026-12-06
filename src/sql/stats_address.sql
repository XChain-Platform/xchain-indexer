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

DROP TABLE IF EXISTS stats_address;
CREATE TABLE stats_address (
    source_id          BIGINT UNSIGNED NOT NULL PRIMARY KEY, -- source address identifier
    first_action_index BIGINT UNSIGNED NOT NULL,             -- earliest action sent by the address
    first_block_index  BIGINT UNSIGNED NOT NULL,             -- block containing the earliest action
    last_action_index  BIGINT UNSIGNED NOT NULL,             -- latest action sent by the address
    last_block_index   BIGINT UNSIGNED NOT NULL,             -- block containing the latest action
    first_time         BIGINT UNSIGNED NULL,                 -- time of the earliest action block
    last_time          BIGINT UNSIGNED NULL,                 -- time of the latest action block
    updated_block      BIGINT UNSIGNED NOT NULL DEFAULT 0    -- block of the latest refresh
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX first_action_index ON stats_address (first_action_index);
CREATE INDEX last_time          ON stats_address (last_time, source_id);
