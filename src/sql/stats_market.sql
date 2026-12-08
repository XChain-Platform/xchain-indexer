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

DROP TABLE IF EXISTS stats_market;
CREATE TABLE stats_market (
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

CREATE INDEX priced        ON stats_market (priced, market_id);
CREATE INDEX active_volume ON stats_market (active, volume_num, market_id);
CREATE INDEX active_change ON stats_market (active, abs_change_num, market_id);
