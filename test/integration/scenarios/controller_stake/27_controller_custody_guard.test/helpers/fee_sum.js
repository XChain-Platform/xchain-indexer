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

// Fees carry eight decimals, so they are added as whole units and stay exact.
function sumMeteredFees(executions) {
    const units = executions.reduce(function (sum, row) {
        return sum + Math.round(Number(row.metered_fee) * 1e8);
    }, 0);
    return units / 1e8;
}

module.exports = { sumMeteredFees };
