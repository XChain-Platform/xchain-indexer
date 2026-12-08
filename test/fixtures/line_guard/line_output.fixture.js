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
 * Emits controlled stdout lines for the line-length guard tests.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');

describe('line-length guard child fixture', function(){
    it('writes the requested stdout line', function(){
        const output = process.env.XCHAIN_LINE_GUARD_FIXTURE_OUTPUT;
        if(output === 'stderr'){
            process.stderr.write('x'.repeat(20000) + '\n');
        } else if(output === 'split'){
            process.stdout.write('x'.repeat(5000));
            process.stdout.write('x'.repeat(15000) + '\n');
        } else {
            const size = output === 'long' ? 20000 : 40;
            process.stdout.write('x'.repeat(size) + '\n');
        }
        assert.ok(true);
    });
});
