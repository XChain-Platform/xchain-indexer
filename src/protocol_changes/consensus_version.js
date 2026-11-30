/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * The compiled consensus-version pin, the value isEnabled() ranks every
 * time-table row against. Its own part file so the registry can register it
 * as the row protocol_changes.CONSENSUS_VERSION without requiring the entry.
 *
 ********************************************************************/

'use strict';

// This compile-time pin is a consensus input; never derive it from runtime metadata.
// It must equal the package version, and pin or registry changes require review together
// so the distinct 0.1.0 and 0.2.0 registry tiers preserve their ordinal ordering.

// Version-only train bumps must leave the enabled rule set unchanged.
// New consensus rules register at their shipping platform version and arm through explicit
// per-network activation arguments, never implicitly through a package-version bump.
const CONSENSUS_VERSION = '0.28.1';

module.exports = { CONSENSUS_VERSION };
