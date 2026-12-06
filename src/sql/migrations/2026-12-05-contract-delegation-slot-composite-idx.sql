-- xchain:migration mode=auto
-- Add covering slot indexes for the per-block delegation materialization pass.
-- Keep the migration additive so replay output and stored rows are unchanged.

ALTER TABLE contract_delegations
  ADD INDEX IF NOT EXISTS delegation_slot_status
    (target_contract_index, source_id, tick_id, status_id, activation_block, action_index),
  ADD INDEX IF NOT EXISTS delegation_active_window
    (status_id, deactivation_block, activation_block);

ALTER TABLE contract_stakes
  ADD INDEX IF NOT EXISTS contract_stake_slot_status
    (target_contract_index, source_id, tick_id, status_id);

ALTER TABLE contract_unstakes
  ADD INDEX IF NOT EXISTS contract_unstake_slot_status
    (target_contract_index, source_id, tick_id, status_id);
