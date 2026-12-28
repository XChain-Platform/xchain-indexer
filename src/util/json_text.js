/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 *
 * Readers for a value parsed from JSON in a message: its text, its number and its JSON. The
 * ATTEST batch wire defines them, because that directory requires nothing outside itself; every
 * other reader takes them from here, so there is one definition.
 *
 ********************************************************************/

'use strict';

const { textOf, numberOf, jsonOf } = require('../actions/attest/attest_batch_wire/primitives.js');

module.exports = { textOf, numberOf, jsonOf };
