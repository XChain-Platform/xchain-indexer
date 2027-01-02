// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { siblingCheckout, skipOrFail } = require('../../../../helpers/sibling_checkout.js');
const guard = require('../../../../../bin/check-hub-db-sync-explorer-twins.js');

function parts(root, relative = 'src/hub/hub_db_sync') {
    const files = [];
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
        const name = relative + '/' + entry.name;
        if (entry.isDirectory()) files.push(...parts(root, name));
        else if (entry.name.endsWith('.js')) files.push(name);
    }
    return files.sort();
}

describe('hub mirror client: complete explorer twins @regression @tier1', function () {
    it('compares every indexed file and newly added part in both working trees', function () {
        const indexer = path.resolve(__dirname, '../../../../..');
        const explorer = path.resolve(indexer, '../xchain-explorer');
        const sibling = siblingCheckout(__dirname, explorer);
        // An isolated checkout cannot compare an absent explorer mirror client.
        if(!sibling.usable){
            this.test.title += ' (skipped: ' + sibling.reason + ')';
            return skipOrFail(this, sibling, 'complete explorer mirror client twins');
        }
        const files = new Set([...guard.allHubDbSyncFiles(indexer), ...parts(indexer)]);
        assert.deepStrictEqual(parts(explorer), parts(indexer));
        for (const name of files)
            assert.ok(guard.sameFile(path.join(indexer, name), path.join(explorer, name)), name);
    });
});
