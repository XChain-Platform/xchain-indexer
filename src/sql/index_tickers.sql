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

DROP TABLE IF EXISTS index_tickers;
CREATE TABLE index_tickers (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    tick        TEXT NOT NULL,
    -- Block at which this id was first assigned (rollback-scoped, same role as the
    -- column on index_addresses). A wire ^<id> ticker reference resolves through
    -- this id, so rollback must delete ids created in orphaned blocks and the
    -- explicit dense counter (db.getNextTickerId) reproduces them on reapply.
    block_index BIGINT NULL,
    -- Indexed form of the historical LOWER(tick)=? name lookup. The explicit
    -- binary collation preserves its case, punctuation and PAD SPACE answers.
    tick_lower  TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
                GENERATED ALWAYS AS (LOWER(tick)) VIRTUAL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE UNIQUE INDEX tick on index_tickers (tick(250));
CREATE INDEX tick_lower on index_tickers (tick_lower(250), id);
-- Secondary index on block_index, mirroring index_addresses.sql. Declared here (not
-- only in the dated migration that added it out of band) so reconcileTableIndexes can
-- parse it and the definition path self-heals: without this line the index exists as a
-- ledger artifact only, and baselining that migration into the definitions would
-- silently drop it for fresh installs while long-lived DBs kept it. Reorg deletes scan
-- by block_index, so the index serves rollback as well as the parity checksum.
CREATE INDEX block_index on index_tickers (block_index);
