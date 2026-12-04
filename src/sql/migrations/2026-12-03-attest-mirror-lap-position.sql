-- xchain:migration mode=auto
-- Persist the armed ATTEST mirror lap scan position on each block row.

ALTER TABLE blocks
  ADD COLUMN IF NOT EXISTS attest_mirror_lap_start BIGINT UNSIGNED AFTER state_hash_id,
  ADD COLUMN IF NOT EXISTS attest_mirror_lap_rows INT UNSIGNED AFTER attest_mirror_lap_start,
  ADD COLUMN IF NOT EXISTS attest_mirror_lap_after_block BIGINT UNSIGNED AFTER attest_mirror_lap_rows,
  ADD COLUMN IF NOT EXISTS attest_mirror_lap_after_action BIGINT UNSIGNED AFTER attest_mirror_lap_after_block;
