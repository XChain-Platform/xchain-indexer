-- xchain:migration mode=auto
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
--
-- WHY
-- ---
-- Indexes change plans, never results. blocks.block_time turns every window anchor into
-- one seek:
--   SELECT block_index FROM blocks WHERE block_time >= ?
--   ORDER BY block_time ASC, block_index ASC LIMIT 1
-- contracts.block_index lets the contract family find rows written in a block range,
-- which an action range misses because a deferred chunked DEPLOY writes its row at
-- assembly time under an older action index. createContract in src/db/contracts/index.js
-- stamps the current block_index. The two contract_executions indexes serve the
-- largest-gas seek and the newest call per method. The consensus read
-- getRollcallWindowCut in src/db/blocks/index.js returns the same row with or without
-- them. All four indexes are non-unique, so xchain-sync records them index-only and
-- bumps no schema version.

ALTER TABLE blocks
  ADD INDEX IF NOT EXISTS block_time (block_time, block_index);

ALTER TABLE contracts
  ADD INDEX IF NOT EXISTS block_index (block_index);

ALTER TABLE contract_executions
  ADD INDEX IF NOT EXISTS gas_used (gas_used, action_index),
  ADD INDEX IF NOT EXISTS method_name USING BTREE (method_name(191), action_index);
