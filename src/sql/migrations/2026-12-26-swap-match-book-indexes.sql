-- xchain:migration mode=auto

ALTER TABLE swaps
    ALGORITHM=INPLACE,
    LOCK=NONE,
    ADD INDEX IF NOT EXISTS match_book
        (get_coin_id, get_tick_id, give_coin_id, give_tick_id, action_index);

ALTER TABLE swap_statuses
    ALGORITHM=INPLACE,
    LOCK=NONE,
    ADD INDEX IF NOT EXISTS latest_swap (swap_action_index, action_index, status_id);
