--********************************************************************
--
-- Copyright © 2025-2026 Dankest, LLC
-- Based on XChain Platform by Dankest, LLC - https://dankest.llc
--
-- SPDX-License-Identifier: AGPL-3.0-or-later
--
--********************************************************************

CREATE TABLE anchor_root_rows (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    network    VARCHAR(20) NOT NULL,
    row_root   CHAR(64) NOT NULL,
    kind       VARCHAR(32) NOT NULL,
    row_key    VARCHAR(255) NOT NULL,
    leaf_index INT UNSIGNED NOT NULL,
    leaf_hash  CHAR(64) NOT NULL,
    row_json   LONGTEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_anchor_root_leaf (network, row_root, leaf_index),
    KEY idx_anchor_root_row_key (network, kind, row_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;
