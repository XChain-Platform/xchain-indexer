-- xchain:migration mode=auto
-- Drop child-hash indexes unused by the state-tree pruner.

ALTER TABLE state_tree_nodes DROP INDEX IF EXISTS idx_left_hash;
ALTER TABLE state_tree_nodes DROP INDEX IF EXISTS idx_right_hash;
