// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const assert = require('assert');

describe('logField @regression @tier1', function(){
    function logField(){
        return require('../../src/util/log_field.js').logField;
    }

    it('bounds a 70000-character field and reports the cut length', function(){
        const value = 'X'.repeat(70000);
        assert.strictEqual(logField()(value), 'X'.repeat(128) + '...[69872 chars truncated]');
    });

    it('escapes CR, LF, tab, ESC and other control bytes', function(){
        assert.strictEqual(logField()('a\r\nb\tc\x1bd\0'), 'a\\r\\nb\\tc\\x1bd\\x00');
    });

    it('handles null, undefined, objects and Buffers without throwing', function(){
        const values = [null, undefined, { value: 1 }, Buffer.from('ok\n\x1b')];
        for(const value of values) assert.doesNotThrow(() => logField()(value));
        assert.strictEqual(logField()(null), 'null');
        assert.strictEqual(logField()(undefined), 'undefined');
        assert.strictEqual(logField()(Buffer.from('ok\n\x1b')), 'ok\\n\\x1b');
        assert.strictEqual(logField()({ value: 1 }), '[object Object]');
    });

    it('does not propagate an object string conversion failure', function(){
        const value = { toString(){ throw new Error('no text'); } };
        assert.doesNotThrow(() => logField()(value));
    });
});
