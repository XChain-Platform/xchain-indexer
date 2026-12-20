--********************************************************************
--
-- Copyright © 2025-2026 Dankest, LLC
-- Based on XChain Platform by Dankest, LLC - https://dankest.llc
--
-- SPDX-License-Identifier: AGPL-3.0-or-later
--
--********************************************************************

CREATE TABLE anchor_root_rows (
    network     VARCHAR(20)      NOT NULL,
    row_root    CHAR(64)         CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    leaf_index  INT UNSIGNED     NOT NULL,
    kind        VARCHAR(32)      CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    row_key     VARCHAR(512)     NOT NULL,
    row_json    LONGTEXT         NOT NULL,
    leaf_hash   CHAR(64)         CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (network, row_root, leaf_index),
    KEY idx_anchor_root_row_key (network, kind, row_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci;
