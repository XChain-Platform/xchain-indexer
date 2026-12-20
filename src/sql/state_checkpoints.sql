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

CREATE TABLE state_checkpoints (
    id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, -- mirror cursor (matches hub id)
    chain                VARCHAR(10)  NOT NULL,                    -- checkpointed chain: BTC/LTC/DOGE
    network              VARCHAR(20)  NOT NULL,                    -- mainnet/testnet/regtest
    block_index          BIGINT UNSIGNED NOT NULL,                 -- checkpointed height on `chain`
    block_hash           VARCHAR(64)  NOT NULL,                    -- chain block hash at block_index
    ledger_hash          VARCHAR(64)  NOT NULL,                    -- indexer blocks.ledger_hash (chained)
    actions_hash         VARCHAR(64)  NOT NULL,                    -- indexer blocks.actions_hash (chained)
    contract_hash        VARCHAR(64)  NOT NULL,                    -- indexer blocks.contract_hash (chained)
    checkpoint_seq       BIGINT UNSIGNED NOT NULL,                 -- monotonic per (chain, network)
    snapshot_block       BIGINT UNSIGNED NOT NULL,                 -- BTC block selecting the oracle_publish set
    supersedes_from      BIGINT UNSIGNED DEFAULT NULL,             -- first checkpointed height replaced by a retroactive rules replay
    rules_digest         CHAR(64) DEFAULT NULL,                    -- digest of the rules map that caused the replay
    state_root           CHAR(64),                                 -- SPV light-client state_root; NULL pre CHECKPOINT_COMMITMENT flag-day
    state_root_version   TINYINT UNSIGNED,                         -- merkle.js STATE_ROOT_VERSION the state_root was computed under
    block_merkle_root    CHAR(64),                                 -- SPV per-block content Merkle root (§5); NULL pre-flag-day
    block_merkle_version TINYINT UNSIGNED,                         -- merkle.js BLOCK_MERKLE_VERSION
    validator_signatures TEXT         NOT NULL,                    -- JSON [{pubkey,sig}], 2f+1 over the XCHECKPOINT canonical (incl. roots post-flag-day)
    created_at           DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Hub-mirrored (hub_db_sync), like capability_snapshots: INSERT-IGNORE apply,
    -- never retracted. Append-only: a reorged height is superseded by a NEW row
    -- with a higher checkpoint_seq (readers take MAX(checkpoint_seq) per height).
    -- The hub-side anchor_txid audit column is NOT mirrored.
    -- Split-brain fence, mirrored from the hub. The key is
    -- (chain, network, checkpoint_seq), NOT the older wider
    -- (chain, network, block_index, checkpoint_seq): checkpoint_seq is derived
    -- deterministically from snapshot_block, so two BTC-tip-skewed leaders cannot
    -- mint divergent payloads under one seq. The wider key admitted BOTH rows of a
    -- same-seq split-brain whenever their block_index differed, which is exactly the
    -- fork the fence exists to stop, and it survived here on the side most readers
    -- actually query. Keeping the hub and the mirror on the same key is what makes
    -- "MAX(checkpoint_seq) resolves one row" true wherever it is read.
    UNIQUE KEY uq_chain_seq (chain, network, checkpoint_seq),
    KEY idx_checkpoint_seq (chain, network, checkpoint_seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;

-- getMirroredStateCheckpointCandidates runs inside the block loop and ranges on
-- (chain, network, block_index >= ?). Neither key above has block_index after its
-- equality prefix, so without this index each call reads and filesorts every row for
-- the chain. Non-unique and outside the fence: the fence stays uq_chain_seq alone.
-- Standalone so reconcileTableIndexes heals it onto an existing table at boot. A
-- separate _HubMirror schema is built from the explorer's hub-mirror twin instead.
CREATE INDEX idx_chain_block ON state_checkpoints (chain, network, block_index);

-- getMirroredStateCheckpointCandidatesAfterAnchor (src/db/anchors/checkpoint_anchor_axis.js)
-- ranges on (chain, network, snapshot_block > ?) inside the block loop for a DOGE- or
-- LTC-origin bridge escrow checkpoint. Same reasoning and shape as idx_chain_block above.
CREATE INDEX idx_chain_snapshot ON state_checkpoints (chain, network, snapshot_block);
