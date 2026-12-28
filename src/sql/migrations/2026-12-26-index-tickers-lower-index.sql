-- xchain:migration mode=auto
--
-- Token-name resolution historically used LOWER(tick)=?. Applying LOWER to the
-- stored column forced a full index_tickers scan for every name. This virtual
-- column materializes exactly that expression for an index seek while preserving
-- utf8mb4_bin PAD SPACE comparison, punctuation and case-folding behavior.
--
-- The virtual column is an instant metadata change. The separate online index
-- build is required because MariaDB rejects LOCK=NONE when both operations share
-- one ALTER. The indexer that runs startup migrations still waits for completion,
-- and MariaDB briefly takes metadata locks at the beginning and end of each ALTER.
--
-- Measure on MariaDB 10.11 with:
--   node bin/measure-token-name-index.js
-- It reports ALTER duration and old/new lookup latency at 60,000 and 3,000,000
-- rows, and checks old and new answers over real genesis names and random names.
-- Reference run on MariaDB 13.1.2 over a local socket:
--   rows        ALTER time   old lookup   indexed lookup
--   60,000      152 ms       14.323 ms    0.079 ms
--   3,000,000   3.945 s      1,242.717 ms 0.075 ms
--
-- Manual undo, if this uncommitted migration has been applied to a test database:
--   ALTER
--     TABLE index_tickers ALGORITHM=INPLACE, LOCK=NONE,
--     DROP INDEX IF EXISTS tick_lower;
--   ALTER
--     TABLE index_tickers ALGORITHM=INSTANT, LOCK=NONE,
--     DROP COLUMN IF EXISTS tick_lower;

ALTER TABLE index_tickers
  ALGORITHM=INSTANT,
  LOCK=NONE,
  ADD COLUMN IF NOT EXISTS tick_lower TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
    GENERATED ALWAYS AS (LOWER(tick)) VIRTUAL AFTER block_index;

ALTER TABLE index_tickers
  ALGORITHM=INPLACE,
  LOCK=NONE,
  ADD INDEX IF NOT EXISTS tick_lower (tick_lower(250), id);
