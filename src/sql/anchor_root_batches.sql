--********************************************************************
--
-- Copyright © 2025-2026 Dankest, LLC
-- Based on XChain Platform by Dankest, LLC - https://dankest.llc
--
-- SPDX-License-Identifier: AGPL-3.0-or-later
--
--********************************************************************

CREATE TABLE anchor_root_batches (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    network     VARCHAR(20) NOT NULL,
    row_root    CHAR(64) NOT NULL,
    author      VARCHAR(128) NOT NULL,
    batch_seq   BIGINT UNSIGNED NOT NULL,
    row_count   INT UNSIGNED NOT NULL,
    match_count INT UNSIGNED NOT NULL,
    body_json   LONGTEXT NOT NULL,
    status      ENUM('proposed','signed','anchored','abandoned') NOT NULL,
    anchor_txid CHAR(64) DEFAULT NULL,
    doge_block  BIGINT UNSIGNED DEFAULT NULL,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_anchor_root_batch (network, row_root),
    KEY idx_anchor_root_status (network, status, doge_block)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;
