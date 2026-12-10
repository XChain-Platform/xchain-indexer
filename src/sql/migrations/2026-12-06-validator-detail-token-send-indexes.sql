-- xchain:migration mode=auto
-- Add lookup indexes for validator key history, token send feeds and the
-- explorer's broadcast message prefix search.
-- The migration is additive and does not change stored rows or query results.

ALTER TABLE broadcasts
  ADD INDEX IF NOT EXISTS message (message(191));

ALTER TABLE contract_delegation_rotations
  ADD INDEX IF NOT EXISTS prev_signing_pubkey_id (prev_signing_pubkey_id),
  ADD INDEX IF NOT EXISTS new_signing_pubkey_id (new_signing_pubkey_id);

ALTER TABLE sends
  ADD INDEX IF NOT EXISTS tick_action (tick_id, action_index);
