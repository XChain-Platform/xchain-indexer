/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 *
 * Which anchor_actions rows are supersession marker bundle sections.
 *
 * Wire byte 4 names two shapes: a retired per-chain checkpoint and the bundle whose
 * sections carry supersession markers. The retired wire carried no light-client roots
 * and a marker section cannot parse without them, so state_root tells the stored rows
 * apart without a height. A network whose marker gate is unarmed reads neither.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry.js');

const SUPERSESSION_MARKER_GATE =
    'anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION';
const MARKER_SECTION_VERSION = 4;
const MARKER_SECTION_SQL = `(a.version = ${MARKER_SECTION_VERSION} AND a.state_root IS NOT NULL)`;

// Does this network arm the marker gate at any real BTC height?
function markerSectionsArmed(network){
    return gateRegistry.activeAt(SUPERSESSION_MARKER_GATE, String(network || ''), 'BTC',
        gateRegistry.UNARMED - 1, null);
}

// Widen a version filter to marker sections on a network that arms them.
function withMarkerSections(versionSql, network){
    return markerSectionsArmed(network) ? `(${versionSql} OR ${MARKER_SECTION_SQL})` : versionSql;
}

module.exports = {
    SUPERSESSION_MARKER_GATE, MARKER_SECTION_VERSION, MARKER_SECTION_SQL, markerSectionsArmed, withMarkerSections
};
