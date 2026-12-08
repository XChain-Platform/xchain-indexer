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

DROP TABLE IF EXISTS stats_counts;
CREATE TABLE stats_counts (
    scope         VARCHAR(32) NOT NULL,                                             -- counter family namespace
    bucket        VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, -- counter bucket key
    value         DECIMAL(65,18) NOT NULL DEFAULT 0,                               -- exact counter value
    last_index    BIGINT UNSIGNED NOT NULL DEFAULT 0,                              -- newest contributing index
    updated_block BIGINT UNSIGNED NOT NULL DEFAULT 0,                              -- block of the latest refresh
    PRIMARY KEY (scope, bucket)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX scope_value ON stats_counts (scope, value, last_index, bucket);
