-- ********************************************************************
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
-- ********************************************************************

CREATE TABLE cross_chain_matches (
    id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, -- mirror cursor (matches hub id)
    match_id             VARCHAR(80)  NOT NULL,                   -- deterministic hash of both order refs + snapshot_block
    snapshot_block       BIGINT UNSIGNED NOT NULL,                -- BTC-anchored block; selects the cross_chain validator set
    network              VARCHAR(20)  NOT NULL,                    -- mainnet/testnet/regtest; signed into the canonical so a match can never settle off-network
    a_chain              VARCHAR(10)  NOT NULL,                    -- canonical-lower side; payout addr = A's receive addr on B's chain
    a_action_index       BIGINT UNSIGNED NOT NULL,
    a_kind               VARCHAR(10)  NOT NULL DEFAULT 'swap',     -- 'swap' (full, single-fill) | 'order' (partial-fillable)
    a_tick               VARCHAR(255),
    a_amount             VARCHAR(250) NOT NULL,                    -- FILL amount settled in THIS match (== full offer for a swap)
    a_filled_before      VARCHAR(250) NOT NULL DEFAULT '0',       -- A's cumulative committed fill BEFORE this match
    a_ownership          TINYINT(1)   NOT NULL DEFAULT 0,
    a_payout_addr        VARCHAR(255) NOT NULL,
    a_payout_legs        TEXT,                                     -- A-order royalty split (JSON [{to,bps}], a_chain encoding; NULL = none); signed into the canonical at/above CROSS_CHAIN_ROYALTY
    b_chain              VARCHAR(10)  NOT NULL,
    b_action_index       BIGINT UNSIGNED NOT NULL,
    b_kind               VARCHAR(10)  NOT NULL DEFAULT 'swap',
    b_tick               VARCHAR(255),
    b_amount             VARCHAR(250) NOT NULL,                    -- FILL amount settled in THIS match
    b_filled_before      VARCHAR(250) NOT NULL DEFAULT '0',
    b_ownership          TINYINT(1)   NOT NULL DEFAULT 0,
    b_payout_addr        VARCHAR(255) NOT NULL,
    b_payout_legs        TEXT,                                     -- B-order royalty split (JSON [{to,bps}], b_chain encoding; NULL = none); signed into the canonical at/above CROSS_CHAIN_ROYALTY
    effective_time       BIGINT UNSIGNED NOT NULL,                -- wall-clock instant the indexer applies at (shared clock)
    finalizing_view      INT          NOT NULL DEFAULT 0,         -- PBFT view the round finalized at; signed into the EQUIV canonical (WI-2 bump 2) so the indexer rebuilds the exact view
    -- ADMISSION HEIGHTS, one per chain in the row's read set (a_chain OR b_chain), mirrored
    -- from the hub (xchain-hub/src/sql/cross_chain_matches.sql) and INSIDE the signed
    -- canonical. Readable at block B on chain C iff admit_block_<c> <= B above the consumer
    -- activation. NULL is the LEGACY row and binds by effective_time <= t(B) at EVERY
    -- height, so every consuming select is
    -- (admit_block_<c> IS NULL AND effective_time <= ?) OR (admit_block_<c> IS NOT NULL AND admit_block_<c> <= ?)
    -- and NEVER a bare `admit_block_<c> <= ?`, which evaluates to NULL for legacy rows,
    -- silently drops them and is a silent consensus change (mirrorBindClause). Added by
    -- migrations/2026-09-16-admission-height.sql. Placed AFTER finalizing_view, one column
    -- later than the hub, because the 2026-07-17 migration anchored finalizing_view on
    -- effective_time and a column inserted between them would leave that anchor stale
    -- (the column-parity guard compares every migration's anchor against this file).
    admit_block_btc      BIGINT UNSIGNED DEFAULT NULL,
    admit_block_ltc      BIGINT UNSIGNED DEFAULT NULL,
    admit_block_doge     BIGINT UNSIGNED DEFAULT NULL,
    validator_signatures TEXT         NOT NULL,                   -- JSON [{pubkey,sig}]; 2f+1 over the canonical match
    status               VARCHAR(20)  NOT NULL DEFAULT 'finalized',
    batch_root           VARCHAR(64),
    anchor_txid          VARCHAR(64),
    a_push_generation    BIGINT       NOT NULL DEFAULT 0,          -- A-leg source-chain reorg fence (item 5308); mirrored from the hub
    b_push_generation    BIGINT       NOT NULL DEFAULT 0,          -- B-leg source-chain reorg fence (item 5308); mirrored from the hub
    created_at           DATETIME DEFAULT CURRENT_TIMESTAMP,
    btc_chain_id         CHAR(64),                                 -- hash of BTC block 1 on the writing hub's chain; NULL accepted by every mirror; transport, not consensus (never in a canonical)
    UNIQUE KEY uq_match_id (match_id),
    KEY idx_effective (effective_time),
    KEY idx_a_ref (a_chain, a_action_index),
    KEY idx_b_ref (b_chain, b_action_index),
    KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;
