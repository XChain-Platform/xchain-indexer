-- xchain:migration mode=auto
-- Store the quorum-signed fields carried by ANCHOR v4 checkpoint sections.
ALTER TABLE anchor_actions
    ALGORITHM=INPLACE,
    LOCK=NONE,
    ADD COLUMN IF NOT EXISTS supersedes_from BIGINT UNSIGNED DEFAULT NULL AFTER block_merkle_version,
    ADD COLUMN IF NOT EXISTS rules_digest CHAR(64) DEFAULT NULL AFTER supersedes_from;
