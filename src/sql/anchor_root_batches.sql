-- ********************************************************************
--
-- Copyright © 2025-2026 Dankest, LLC
-- Based on XChain Platform by Dankest, LLC - https://dankest.llc
--
-- SPDX-License-Identifier: AGPL-3.0-or-later
--
-- ********************************************************************

CREATE TABLE anchor_root_batches (
    id           BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
    network      VARCHAR(20)      NOT NULL,
    row_root     CHAR(64)         CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    author       CHAR(64)         CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    batch_seq    BIGINT UNSIGNED  NOT NULL,
    row_count    INT UNSIGNED     NOT NULL,
    match_count  INT UNSIGNED     NOT NULL,
    body_json    LONGTEXT         CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    status       ENUM('proposed', 'signed', 'anchored', 'abandoned') NOT NULL,
    anchor_txid  CHAR(64)         CHARACTER SET ascii COLLATE ascii_bin NULL,
    doge_block   BIGINT UNSIGNED  NULL,
    created_at   DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (network, row_root),
    UNIQUE KEY uq_anchor_root_batch_id (id),
    KEY idx_anchor_root_status (network, status, updated_at),
    KEY idx_anchor_root_author_batch (network, author, batch_seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;
