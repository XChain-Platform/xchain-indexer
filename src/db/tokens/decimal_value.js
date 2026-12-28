// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const { normalizeDataValues } = require('../database/normalize');

// Match the token writer's historical conversion, including absent values.
function storedDecimals(util, data){
    return !util.isNull(data.DECIMALS) && util.isNumeric(data.DECIMALS)
        ? parseInt(data.DECIMALS) : 0;
}

function invalidDecimals(self, data){
    const stored = normalizeDataValues.call(self, data);
    return !Number.isInteger(storedDecimals(self.util, stored));
}

function checkedDecimals(db, data){
    const decimals = storedDecimals(db.util, data);
    if(!Number.isInteger(decimals))
        throw new Error('createToken: DECIMALS does not parse to an integer');
    return decimals;
}

module.exports = { invalidDecimals, checkedDecimals };
