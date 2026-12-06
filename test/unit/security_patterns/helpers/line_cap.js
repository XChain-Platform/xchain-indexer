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
 * test/unit/security_patterns/helpers/line_cap.js
 *
 * Caps every line written to stdout and stderr while a sweep runs. Handlers echo wire fields
 * into their status lines, so a hostile 70000-character field becomes one 70000-character
 * line. A CI runner masks secrets in each log line in time quadratic in its length and stops
 * draining the step's pipe meanwhile; a pipe write on Linux is synchronous, so the blocked
 * write stalls the event loop and no mocha timeout can fire.
 *
 ********************************************************************/

'use strict';

const MAX_LINE = 512;

function capText(text, max = MAX_LINE){
    if(text.length <= max) return text;
    return text.split('\n').map((line) => (line.length <= max ? line :
        line.slice(0, max) + '...[' + (line.length - max) + ' more characters]')).join('\n');
}

function capStream(stream, max){
    const write = stream.write;
    stream.write = function(chunk, ...rest){
        const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : null;
        return write.call(this, text === null ? chunk : capText(text, max), ...rest);
    };
    return () => { stream.write = write; };
}

// Runs body with every stdout and stderr line capped at max characters, then restores both.
async function withLineCap(body, max = MAX_LINE){
    const restores = [capStream(process.stdout, max), capStream(process.stderr, max)];
    try { return await body(); } finally {
        for(const restore of restores) restore();
    }
}

module.exports = { MAX_LINE, capText, withLineCap };
