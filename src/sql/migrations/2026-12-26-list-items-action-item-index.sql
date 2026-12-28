-- Copyright © 2025-2026 Dankest, LLC
-- SPDX-License-Identifier: AGPL-3.0-or-later
-- xchain:migration mode=auto

-- Contract-emitted token policy checks probe one address within one resolved list.
-- Keep that lookup independent of the list's 10,000-member maximum on aged installs.
ALTER TABLE list_items
  ADD INDEX IF NOT EXISTS action_item (action_index, item_id);
