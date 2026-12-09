// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

/** Copy an environment without inherited Git controls, then apply fixture controls. */
function cleanGitEnv(inherited = process.env, fixture = {}) {
    const clean = Object.assign({}, inherited);
    for (const name of Object.keys(clean)) {
        if (name.startsWith('GIT_')) delete clean[name];
    }
    return Object.assign(clean, fixture);
}

module.exports = { cleanGitEnv };
