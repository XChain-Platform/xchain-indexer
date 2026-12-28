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

DROP TABLE IF EXISTS debits;
CREATE TABLE debits (
    action_index BIGINT UNSIGNED NOT NULL, -- Unique action index
    address_id   BIGINT UNSIGNED,          -- id of record in index_addresses table
    tick_id      BIGINT UNSIGNED,          -- id of record in index_tickers table
    amount       VARCHAR(250)               -- AMOUNT of debit
) ENGINE=InnoDB DEFAULT  CHARSET=utf8 COLLATE=utf8_general_ci;

CREATE INDEX action_index ON debits (action_index);
CREATE INDEX address_id   ON debits (address_id);
CREATE INDEX tick_id      ON debits (tick_id);
CREATE INDEX debits_tick_action_amount ON debits (tick_id, action_index, amount);
CREATE INDEX debits_address_tick_amount ON debits (address_id, tick_id, amount);
CREATE INDEX debits_address_action_tick ON debits (address_id, action_index, tick_id);
