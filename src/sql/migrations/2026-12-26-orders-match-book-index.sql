-- xchain:migration mode=auto
-- Additive and idempotent. Startup fills every existing row with the exact JavaScript
-- price key before schema readiness; replayed and newly created orders write it directly.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS match_price_key VARCHAR(320) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER payout_legs,
  ADD INDEX IF NOT EXISTS match_book
    (get_coin_id, get_tick_id, give_coin_id, give_tick_id, match_price_key DESC, action_index ASC);

ALTER TABLE order_statuses
  ADD INDEX IF NOT EXISTS latest_order (order_action_index, action_index, status_id);
