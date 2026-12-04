/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * test/unit/security_patterns/strict_binder_targets.test.js
 *
 * The strict binder judges a stored value only where it maps the bind to its column. Every
 * statement shape a writer uses must map every placeholder, later rows of a multi-row insert
 * and duplicate-key assignments included, or the halt guard passes a value the server refuses.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');

const { StrictBindError, checkStatement, storedTargets } = require('./helpers/strict_binder.js');

const SHAPES = [
    ['INSERT INTO xcalls (id, params_json) VALUES (?, ?), (?, ?)',
        [['id', 0], ['params_json', 1], ['id', 2], ['params_json', 3]]],
    ['INSERT INTO xcalls SET id = ?, params_json = ?', [['id', 0], ['params_json', 1]]],
    ['INSERT INTO xcalls (id, params_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE params_json = ?',
        [['id', 0], ['params_json', 1], ['params_json', 2]]],
];

describe('security pattern: the strict binder maps every stored placeholder @regression', function(){
    for(const [sql, expected] of SHAPES){
        it('maps ' + sql.slice(0, 60), function(){
            const actual = storedTargets(sql);
            assert.deepStrictEqual(actual && actual.targets, expected);
        });
    }

    it('refuses an oversize value in a later row of a multi-row insert', function(){
        const sql = 'INSERT INTO xcalls (id, params_json) VALUES (?, ?), (?, ?)';
        assert.doesNotThrow(() => checkStatement(sql, [1, 'a', 2, 'b']));
        assert.throws(() => checkStatement(sql, [1, 'a', 2, 'x'.repeat(70000)]), StrictBindError);
    });
});
