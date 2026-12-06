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

DROP TABLE IF EXISTS stats_members;
CREATE TABLE stats_members (
    scope         VARCHAR(32) NOT NULL,                                             -- membership family namespace
    entity_id     BIGINT UNSIGNED NOT NULL,                                        -- member identifier within the scope
    state         VARCHAR(40) NULL,                                                 -- current member state
    buckets       TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,         -- newline-delimited counter memberships
    updated_block BIGINT UNSIGNED NOT NULL DEFAULT 0,                              -- block of the latest refresh
    PRIMARY KEY (scope, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX scope_state ON stats_members (scope, state, entity_id);
