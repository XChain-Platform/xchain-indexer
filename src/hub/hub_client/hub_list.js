// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const net = require('net');

function unsafeIpv4(hostname){
    let parts = hostname.split('.').map(Number);
    if(parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255))
        return false;
    return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 ||
        (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
        (parts[0] === 169 && parts[1] === 254) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && ((parts[1] === 0 && parts[2] === 0) || parts[1] === 168)) ||
        (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19));
}

function ipv6Groups(hostname){
    let halves = hostname.split('::');
    if(halves.length > 2) return null;
    let left = halves[0] ? halves[0].split(':') : [];
    let right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    let missing = 8 - left.length - right.length;
    if(missing < 0 || (halves.length === 1 && missing !== 0)) return null;
    let groups = left.concat(Array(missing).fill('0'), right).map(value => parseInt(value, 16));
    return groups.length === 8 && groups.every(value => Number.isInteger(value)) ? groups : null;
}

function unsafeHostname(hostname){
    let host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if(host === 'localhost' || host.endsWith('.localhost') || host === 'metadata' ||
       host === 'metadata.google.internal') return true;
    if(net.isIP(host) === 4) return unsafeIpv4(host);
    if(net.isIP(host) !== 6) return false;
    let groups = ipv6Groups(host);
    if(!groups) return true;
    if(groups.slice(0, 7).every(value => value === 0) && groups[7] <= 1) return true;
    if((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xfe00) === 0xfc00) return true;
    if(groups[0] === 0x64 && groups[1] === 0xff9b &&
       groups.slice(2, 6).every(value => value === 0)) return true;
    if(groups.slice(0, 5).every(value => value === 0) && groups[5] === 0xffff){
        let mapped = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
        return unsafeIpv4(mapped.join('.'));
    }
    return false;
}

function parseHubList(result){
    if(result === null || typeof result !== 'object' || !Array.isArray(result.hubs)) return [];

    let origins = [];
    let seen = new Set();

    for(let hub of result.hubs){
        if(hub === null || typeof hub !== 'object' || typeof hub.api_url !== 'string') continue;

        let candidate = hub.api_url.trim();
        let shape = candidate.match(/^https?:\/\/([^/?#]*)(.*)$/i);
        if(!shape || shape[1].includes('@') || (shape[2] !== '' && shape[2] !== '/')) continue;

        let parsed;
        try {
            parsed = new URL(candidate);
        } catch (err) {
            continue;
        }

        if((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
           !parsed.host || parsed.username || parsed.password ||
           parsed.pathname !== '/' || parsed.search || parsed.hash) continue;
        if(unsafeHostname(parsed.hostname)) continue;

        if(!seen.has(parsed.origin)){
            seen.add(parsed.origin);
            origins.push(parsed.origin);
        }
    }

    return origins;
}

module.exports = { parseHubList };
