-- xchain:migration mode=auto

ALTER TABLE credits
  ALGORITHM=INPLACE,
  LOCK=NONE,
  ADD INDEX IF NOT EXISTS credits_address_action_tick (address_id, action_index, tick_id);

ALTER TABLE debits
  ALGORITHM=INPLACE,
  LOCK=NONE,
  ADD INDEX IF NOT EXISTS debits_address_action_tick (address_id, action_index, tick_id);
