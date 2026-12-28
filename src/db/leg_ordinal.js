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
 * XChain Indexer - Leg ordinal
 *
 * The position sends.leg_ordinal and destroys.leg_ordinal give a leg. The column ends at
 * 65535, and a transaction can carry more legs than that. Legs past the last position share it.
 *
 ********************************************************************/

'use strict';

const MAX_LEG_ORDINAL = 65535;

// The next free position of one action, as an expression inside its own INSERT ... SELECT.
const NEXT_LEG_ORDINAL_SQL = 'CASE WHEN MAX(leg_ordinal) >= ' + MAX_LEG_ORDINAL + ' THEN ' + MAX_LEG_ORDINAL +
    ' ELSE COALESCE(MAX(leg_ordinal) + 1, 0) END';

function legOrdinal(position){
    return Math.min(position, MAX_LEG_ORDINAL);
}

module.exports = { MAX_LEG_ORDINAL, NEXT_LEG_ORDINAL_SQL, legOrdinal };
