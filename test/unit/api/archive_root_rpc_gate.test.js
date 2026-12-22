'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const fs = require('fs');
const path = require('path');

// The by-root archive read answers the same question as getarchiveanchor, so it
// takes the same federation key gate rather than serving the head to anonymous callers.
describe('archive anchor by-root read key gate @regression @tier1', function () {
    const source = fs.readFileSync(path.join(__dirname, '../../../src/api.js'), 'utf8');
    const block = source.slice(source.indexOf('const FEDERATION_READ_METHODS = new Set(['));
    const members = block.slice(0, block.indexOf(']);'));

    it('lists getarchiveanchorbyroot beside getarchiveanchor in the federation read set', function () {
        assert.match(members, /'getarchiveanchor',/);
        assert.match(members, /'getarchiveanchorbyroot',/);
    });
});
