-- xchain:migration mode=auto
-- Migration: bound chunked DEPLOY assembly seeks by status and position.
--
-- WHY
-- ---
-- Keep duplicate and invalid carrier rows out of the assembly read. The index binds the
-- source, code hash, valid status and chunk position before selecting the lowest action.

ALTER TABLE deploy_chunks
  ADD INDEX IF NOT EXISTS source_hash_status_chunk
    (source_id, code_hash, status_id, chunk_index, action_index);
