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
 *********************************************************************/

'use strict';

const PLACES = 18;
const SCALE = 10n ** 18n;
const DECIMAL = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

function scaled(value, quantize){
    if(typeof value === 'bigint') return value * SCALE;
    const source = String(value);
    const match = DECIMAL.exec(source);
    if(!match) throw new TypeError('Invalid decimal: ' + source);

    const sign = match[1] === '-' ? -1n : 1n;
    const fraction = match[3] || '';
    const exponent = BigInt(match[4] || '0');
    const shift = BigInt(PLACES - fraction.length) + exponent;
    let digits = BigInt((match[2] + fraction).replace(/^0+(?=\d)/, ''));

    if(shift >= 0n){
        if(shift > 100000n) throw new RangeError('Decimal exponent is too large');
        digits *= 10n ** shift;
    } else {
        const places = -shift;
        if(places > 100000n) throw new RangeError('Decimal exponent is too small');
        const divisor = 10n ** places;
        const remainder = digits % divisor;
        if(remainder !== 0n && !quantize) throw new RangeError('Decimal has more than 18 places');
        digits = digits / divisor + (quantize && remainder * 2n >= divisor ? 1n : 0n);
    }
    return sign * digits;
}

function format(value){
    const negative = value < 0n;
    const absolute = negative ? -value : value;
    const digits = absolute.toString().padStart(PLACES + 1, '0');
    const whole = digits.slice(0, -PLACES);
    const fraction = digits.slice(-PLACES);
    return (negative && absolute !== 0n ? '-' : '') + whole + '.' + fraction;
}

function toFixed18(value){
    return format(scaled(value));
}

function quantize18(value){
    return format(scaled(value, true));
}

function add(left, right){
    return format(scaled(left) + scaled(right));
}

function sub(left, right){
    return format(scaled(left) - scaled(right));
}

function cmp(left, right){
    const difference = scaled(left) - scaled(right);
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function isPositive(value){
    return scaled(value) > 0n;
}

module.exports = { toFixed18, quantize18, add, sub, cmp, isPositive };
