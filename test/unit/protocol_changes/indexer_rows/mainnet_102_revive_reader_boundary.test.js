// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const { mirrorUpsertSql } = require('../../../../src/hub/hub_db_sync/row_upserts.js');

const COLUMNS = [
    'transfer_id', 'status', 'push_generation', 'snapshot_block', 'admit_block_doge',
];

function updatesAdmission(snapshotBlock) {
    const sql = mirrorUpsertSql('bridge_transfers', COLUMNS, '', 'mainnet', snapshotBlock);
    const update = sql.split(' ON DUPLICATE KEY UPDATE ')[1];
    return update.includes('`admit_block_doge` = IF(');
}

describe('1.0.2 bridge revive reader boundary @regression @tier1', function () {
    it('keeps admission columns immutable below BTC 981500', function () {
        assert.strictEqual(updatesAdmission(981499), false);
    });

    it('carries admission columns on revives at BTC 981500', function () {
        assert.strictEqual(updatesAdmission(981500), true);
    });
});
