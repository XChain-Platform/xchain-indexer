-- xchain:migration mode=auto

ALTER TABLE coinpay_statuses
  ALGORITHM=INPLACE,
  LOCK=NONE,
  ADD INDEX IF NOT EXISTS coinpay_action_action (coinpay_action_index, action_index),
  ADD INDEX IF NOT EXISTS status_action (status_id, action_index),
  DROP INDEX IF EXISTS status_id;
