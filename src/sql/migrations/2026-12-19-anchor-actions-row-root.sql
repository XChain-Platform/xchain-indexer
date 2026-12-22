-- xchain:migration mode=auto
-- Migration: persist the form-2 archive row commitment.
ALTER TABLE anchor_actions
  ADD COLUMN IF NOT EXISTS row_root CHAR(64) DEFAULT NULL AFTER match_count,
  ADD COLUMN IF NOT EXISTS row_count INT UNSIGNED DEFAULT NULL AFTER row_root;
