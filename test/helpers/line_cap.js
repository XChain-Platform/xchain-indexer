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
 * Caps process-output lines while preserving a deterministic marker.
 *
 ********************************************************************/

'use strict';

const MAX_LINE = 512;

function capText(text, max = MAX_LINE){
    if(text.length <= max) return text;
    return text.split('\n').map((line) => (line.length <= max ? line :
        line.slice(0, max) + '...[' + (line.length - max) + ' more characters]')).join('\n');
}

module.exports = { MAX_LINE, capText };
