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
 * Plain-data form of a host value handed to the contract VM.
 *
 * The VM worker reads its options over a JSON channel, so a mathjs bignumber has always
 * reached a contract as {"mathjs":"BigNumber","value":"5.5"}. The VM refuses, as a host
 * fault, any option that still holds a function when the native depth rule is on, and a
 * bignumber holds its constructor. Converting here, by the channel's own encoding, gives
 * the worker the same bytes and the VM nothing to refuse.
 *
 ********************************************************************/

'use strict';

/**
 * Copy a value into the form the VM worker receives it in.
 * @param {*} value  a VM option; the input is never changed
 * @returns {*} the plain copy, or null / undefined as given
 */
function vmPlainData(value){
    if(value === null || value === undefined) return value;
    return JSON.parse(JSON.stringify(value));
}

module.exports = { vmPlainData };
