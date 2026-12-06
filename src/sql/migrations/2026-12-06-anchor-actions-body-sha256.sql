-- xchain:migration mode=auto
-- Migration: persist the signed digest for archive chunk reassembly.
ALTER TABLE anchor_actions
  ADD COLUMN IF NOT EXISTS body_sha256 VARCHAR(64) DEFAULT NULL AFTER block_index_doge;
