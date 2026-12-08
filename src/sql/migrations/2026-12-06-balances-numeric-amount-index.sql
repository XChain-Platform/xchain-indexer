-- xchain:migration mode=manual
-- Migration: add a numeric balance projection and holder-rank index.
--
-- Balance amounts are stored as canonical decimal strings. The virtual numeric
-- projection lets holder and rich-list reads use numeric range and order semantics
-- directly from a secondary index without storing a second copy in each base row.
-- The address suffix preserves deterministic ordering when amounts tie.
--
-- mode=manual: balances can hold a mainnet-wide row set, and building the generated
-- column index must be rehearsed and scheduled by an operator instead of running in
-- the indexer startup path. Both clauses are additive and idempotent so a schema
-- already reconciled from balances.sql can safely ledger the same end state.

ALTER TABLE balances
  ADD COLUMN IF NOT EXISTS amount_num DECIMAL(65,18)
    GENERATED ALWAYS AS (CAST(amount AS DECIMAL(65,18))) VIRTUAL AFTER amount,
  ADD INDEX IF NOT EXISTS balances_tick_amount_address (tick_id, amount_num, address_id);
