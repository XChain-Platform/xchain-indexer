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
 * XChain Indexer - resolve-only scope for index id creation
 *
 * A read that must resolve an existing ticker or address id without ever assigning a new
 * one runs inside runResolveOnly. The scope rides the caller's own async chain, so it never
 * touches the Database instance: two overlapping reads that settle out of order cannot
 * leave the block loop's suppressIndexIdCreation flag set, and the block loop never sees a
 * suppression it did not ask for. Leaf module: it requires nothing of the indexer, so the
 * action handlers can load it without forming a load-time cycle.
 *
 ********************************************************************/

'use strict';

const { AsyncLocalStorage } = require('async_hooks');

// Present (true) only inside a runResolveOnly call and the async work it starts.
const resolveOnlyStore = new AsyncLocalStorage();

// Run fn with index id creation suppressed for its own async chain only.
// @param {fn}  function  the read to run; its result or rejection is passed through
function runResolveOnly(fn){
    return resolveOnlyStore.run(true, fn);
}

// Whether a create helper running on db must resolve only. The instance flag still covers
// the rollback refresh phase (set under the block lock) and the committed API view (an own
// property of that view); the scope covers every resolve-only read in an action handler.
// @param {db}  object  the Database, a view of it, or a test double
function indexIdCreationSuppressed(db){
    return (db != null && !!db.suppressIndexIdCreation) || resolveOnlyStore.getStore() === true;
}

module.exports = { runResolveOnly, indexIdCreationSuppressed };
