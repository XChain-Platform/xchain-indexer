/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 *
 * Schema objects whose dated migration must remain operator-applied.
 *
 ********************************************************************/

'use strict';

const { getLogger } = require('../../../observability/index.js');
const { recordShapeDrift } = require('../../shared.js');

const MANUAL_MIGRATION_OBJECTS = Object.freeze({
    balances: Object.freeze({
        indexes: Object.freeze({
            balances_tick_amount_address: '2026-12-06-balances-numeric-amount-index.sql',
        }),
    }),
});

function manualMigrationOwner(table, kind, name){
    const tableObjects = MANUAL_MIGRATION_OBJECTS[String(table).toLowerCase()];
    const objects = tableObjects && tableObjects[kind];
    const key = String(name).toLowerCase();
    return objects && Object.prototype.hasOwnProperty.call(objects, key)
        ? objects[key] : null;
}

function deferManualObject(store, table, kind, name, subject){
    const owner = manualMigrationOwner(table, kind, name);
    if(!owner) return false;
    getLogger().warn('Schema drift on ' + subject + ' is missing live but owned by manual migration ' +
        owner + '. SKIPPING boot add; apply it deliberately with node src/db/migration/migrate.js --file ' + owner + '.');
    const driftKind = kind === 'columns' ? 'manualColumns' : 'manualIndexes';
    recordShapeDrift(store, table, driftKind, [{ name, migration: owner }]);
    return true;
}

module.exports = { deferManualObject, manualMigrationOwner };
