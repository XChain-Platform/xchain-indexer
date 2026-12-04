'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const http = require('http');
const util = require('util');
const { performance } = require('perf_hooks');
const shipper = require('../../src/observability/logShipper.js');

const { scrubMessage, redactFields, LogShipper } = shipper;

// The two passes the scrubber shipped with, frozen as the reference it may only add to.
const BASELINE_INLINE_SOURCE = String.raw`(?<![A-Za-z0-9_-])((?:["'])?[A-Za-z0-9_-]*(?:pass(?:word|phrase|wd)?|secret|token|api[_-]?key|apikey|authorization|credential|wif|priv(?:ate)?[_-]?key|mnemonic|seed)[A-Za-z0-9_-]*(?:["'])?\s*[:=]\s*)(?:bearer\s+)?("[^"]*"|'[^']*'|\S+)`;
const BASELINE_BEARER_RE = /\bbearer\s+[A-Za-z0-9._~+/-]{8,}={0,2}/gi;
const MARK = 'S3cr3t';
const MAX_ELAPSED_MS = 50;

function baselineScrub(text) {
    return String(text)
        .replace(new RegExp(BASELINE_INLINE_SOURCE, 'gi'), (_m, keyAndSep) => `${keyAndSep}[redacted]`)
        .replace(BASELINE_BEARER_RE, '[redacted]');
}

function keyForms(keyword) {
    const camel = keyword.charAt(0).toUpperCase() + keyword.slice(1);
    return [keyword, keyword.toUpperCase(), camel, `rpc${keyword}`, `db${camel}`, `${keyword}Hash`, `${keyword}s`,
        `HUB_DB_${keyword.toUpperCase()}`, `x-${keyword}`, `${'a'.repeat(33)}${keyword}`, `${'a_'.repeat(9)}${keyword}`,
        `'${keyword}'`, `"${keyword}"`];
}

function grammarLines() {
    const keywords = ['pass', 'passwd', 'password', 'passphrase', 'secret', 'token', 'api_key', 'api-key', 'apikey',
        'authorization', 'credential', 'wif', 'privkey', 'priv_key', 'private-key', 'privatekey', 'mnemonic', 'seed'];
    const values = [`${MARK}Val`, `'${MARK} Val'`, `"${MARK} Val"`, `Bearer ${MARK}Val`, `abc,${MARK}Tail`, `p{${MARK}Tail}`];
    const lines = [];
    for (const keyword of keywords) {
        for (const key of keyForms(keyword)) {
            for (const sep of ['=', ': ', ' = ', ':']) {
                for (const value of values) lines.push(`connect ${key}${sep}${value} done`);
            }
        }
    }
    return lines;
}

function outgoingHeaders() {
    const request = new http.OutgoingMessage();
    request.setHeader('x-api-key', 'KeyCanary1');
    request.setHeader('Authorization', 'Basic cnBjOnJwYw==');
    request.setHeader('Cookie', 'sid=CookieCanary1; b=2');
    return util.inspect(request, { depth: 4 });
}

function bestOfThree(fn) {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
        const started = performance.now();
        fn();
        best = Math.min(best, performance.now() - started);
    }
    return best;
}

function sizedRun(unit, size) {
    return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

// Name each case so the describe body stays a short index of titles.
function pinsBaselineGrammar() {
    assert.strictEqual(shipper.SECRET_INLINE_RE.source, BASELINE_INLINE_SOURCE);
    assert.strictEqual(shipper.SECRET_INLINE_RE.flags, 'gi');
}

function redactsEveryBaselineKeyForm() {
    let covered = 0;
    for (const line of grammarLines()) {
        if (baselineScrub(line).includes(MARK)) continue;
        covered += 1;
        assert.ok(!scrubMessage(line).includes(MARK), `regressed: ${line} -> ${scrubMessage(line)}`);
    }
    assert.ok(covered > 4000, `baseline table covered only ${covered} lines`);
    const live = ['rpcpassword', 'PGPASSWORD', 'dbPassword', 'rpcPassword', 'accessToken', 'clientSecret', 'secretKey',
        'seedPhrase', 'passwordHash', 'tokens', 'privateKeyWif', 'HUB_DB_SECRET', 'mypassword'];
    for (const key of live) {
        for (const sep of ['=', ': ']) {
            const line = `${key}${sep}${MARK}Val`;
            assert.ok(!baselineScrub(line).includes(MARK), `baseline does not redact ${line}`);
            assert.strictEqual(scrubMessage(line), baselineScrub(line));
        }
    }
}

function keepsBaselineCommaBraceOutput() {
    for (const line of ['password=abc,TAIL x=1', 'DB_PASSWORD=p{TAIL} x=1', 'password=x[TAIL]', `password:${' '.repeat(40)}TAIL`]) {
        assert.strictEqual(scrubMessage(line), baselineScrub(line));
        assert.ok(!scrubMessage(line).includes('TAIL'), line);
    }
}

function matchesBaselineOnRandomText() {
    const literal = new RegExp(BASELINE_INLINE_SOURCE, 'gi');
    const fragments = ['pass', 'word', 'Token', 'x', '_', '-', '"', "'", ' ', '=', ':', 'bearer ', 'a', '\n',
        'SECRET', 'api', 'key', 'Bearer\t', '  ', ',', '{', 'mnemonic', 'seed', 'wif', '9'];
    let seed = 12345;
    const next = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let i = 0; i < 20000; i++) {
        let text = '';
        for (let j = 1 + next(30); j > 0; j--) text += fragments[next(fragments.length)];
        const want = text.replace(literal, (_m, keyAndSep) => `${keyAndSep}[redacted]`);
        const got = text.replace(shipper.INLINE_SCAN_RE, (_m, keyAndSep) => `${keyAndSep}[redacted]`);
        assert.strictEqual(got, want, JSON.stringify(text));
    }
}

function closesShippedCredentialShapes() {
    const cases = [
        ['Authorization: Basic cnBjOnJwYw==', 'cnBjOnJwYw'],
        ['Authorization: Basic ZmxlZXR1c2VyOlpxOVBhc3N3b3JkVGFpbA==', 'ZmxlZXR1c2Vy'],
        ['Proxy-Authorization: Basic dTpwdw==', 'dTpwdw'],
        ['headers Authorization,Basic dTpwdw==', 'dTpwdw'],
        ['hdr "Basic ZmxlZXR1c2VyOlpxOVBhc3N3b3Jk"', 'ZmxlZXR1c2Vy'],
        ['headers Authorization,Bearer short9', 'short9'],
        ['GET http://fleetuser:Zq9PassUrl@host/x', 'Zq9PassUrl'],
        ['wss://user:pwWss1@h/x', 'pwWss1'],
        ['mariadb://root:rootpwDb@db:3306/x', 'rootpwDb'],
        ['https://Tok3nOnly@example.test/r', 'Tok3nOnly'],
        ['https://user:p@ssTail@host/x', 'ssTail'],
        ["{ 'x-api-key': [ 'x-api-key', 'plainHeaderSecret' ] }", 'plainHeaderSecret'],
        ["{ 'api-key': [ 'api-key', 'plainApiSecret' ] }", 'plainApiSecret'],
        ["[ 'set-cookie', 'sid=abcCk1; Path=/' ]", 'abcCk1'],
        ["{ 'set-cookie': [ 'sid=abcCk1; Path=/' ] }", 'abcCk1'],
        ["{ 'set-cookie': [\n    'sid=abcCk1; Path=/',\n    'b=abcCk2'\n  ] }", 'abcCk'],
        ["headers: { cookie: 'sid=abcCk1' }", 'abcCk1'],
        ['raw Host,h,Cookie,session=abcCk1; b=abcCk2,Accept,*/*', 'abcCk'],
        ['connect auth=s3cr3tvalue failed', 's3cr3tvalue'],
        ['{"auth":"s3cr3tvalue"}', 's3cr3tvalue'],
        ['basicAuth=s3cr3tvalue proxy_auth=s3cr3tvalue2', 's3cr3tvalue'],
        [outgoingHeaders(), 'Canary1']
    ];
    for (const [line, secret] of cases) {
        assert.ok(baselineScrub(line).includes(secret), `baseline already redacts: ${line}`);
        assert.ok(!scrubMessage(line).includes(secret), `leak: ${line} -> ${scrubMessage(line)}`);
    }
}

function scrubsStringFields() {
    const fields = { detail: 'rpcpassword=FieldSecret1', nested: { list: ['token=FieldSecret2'] }, url: 'https://u:FieldSecret3@h/' };
    assert.doesNotMatch(JSON.stringify(redactFields(fields)), /FieldSecret/);
    const lines = [];
    const sink = { log: (l) => lines.push(l), warn: (l) => lines.push(l), error: (l) => lines.push(l) };
    for (const format of ['text', 'json']) {
        const log = new LogShipper({ service: 't', env: { LOG_FORMAT: format }, console: sink });
        log.info('request failed', fields);
    }
    assert.strictEqual(lines.length, 2);
    for (const line of lines) assert.doesNotMatch(line, /FieldSecret/);
}

function keepsProseReadable() {
    const unchanged = [
        'WARNING: INDEXER_API_KEY is not set and INDEXER_ALLOW_UNAUTHENTICATED=true; write and federation-read methods are UNAUTHENTICATED. Never use this in production.',
        'WARNING: INDEXER_API_KEY is not set; write and federation-read methods will be REJECTED (fail-closed). Set INDEXER_API_KEY for a shared deployment, or INDEXER_ALLOW_UNAUTHENTICATED=true to allow keyless single-host/regtest access.',
        'WARNING: HUB_API_KEY is not set and HUB_ALLOW_UNAUTHENTICATED=true, so write methods (setconfig and the push* consensus inputs) are UNAUTHENTICATED by explicit operator declaration.',
        'NOTE: HUB_ALLOW_UNAUTHENTICATED is set but HUB_API_KEY is also set, so the hub is keyed and the flag has no effect.',
        "WARNING: HUB_SENSITIVE_READ_AUTH=0 with HUB_API_KEY set: getallconfigs (returns every service's connection map) is readable WITHOUT a key.",
        'auth: request matched HUB_API_KEY_PREVIOUS',
        'basic validation failed for block 840000',
        'set cookie, then retry',
        'fields max-key, min-key present',
        'author: alice authority=hub-a authenticated=true oauth: disabled AUTH_MODE=keyed',
        'Unauthorized: signature mismatch',
        'see https://example.test/docs and http://127.0.0.1:8545/ for a@b',
        'tx 9f2c4e7a1b3d5f6e8a0c2e4f6a8b0d2c4e6f8a0b2c4d6e8f0a1b3c5d7e9f1a3b height 840000'
    ];
    for (const line of unchanged) {
        assert.strictEqual(baselineScrub(line), line);
        assert.strictEqual(scrubMessage(line), line);
    }
    const inspected = "{ config: { auth: { username: 'alice', password: 'fleet-password' } } }";
    assert.strictEqual(scrubMessage(inspected), "{ config: { auth: { username: 'alice', password: [redacted] } } }");
    assert.strictEqual(scrubMessage(inspected), baselineScrub(inspected));
}

function scrubsAdversarialStringsLinearly() {
    const log = new LogShipper({ service: 't', env: {}, console: { log() {}, warn() {}, error() {} } });
    const shapes = ['pass', 'x-key', 'auth', 'auth: [', "cookie: '", 'basic ', 'a.', "'x-a", 'Authorization,',
        'password="', "auth: 'x", ' ', 'bearer ', 'https://a'];
    log.info('warmup', { f: 'warmup' });
    for (const size of [16 * 1024, 64 * 1024]) {
        for (const unit of shapes) {
            const text = sizedRun(unit, size);
            const ms = bestOfThree(() => { log.info(text); log.info('m', { f: text }); });
            assert.ok(ms < MAX_ELAPSED_MS, `${JSON.stringify(unit)} x ${size} took ${ms.toFixed(2)} ms`);
        }
        const ending = bestOfThree(() => log.info(`${sizedRun('pass', size - 3)}pa=`));
        assert.ok(ending < MAX_ELAPSED_MS, `pass run ending in = took ${ending.toFixed(2)} ms`);
    }
}

describe('observability log shipper credential scrub rework', function () {
    this.timeout(30000);

    it('pins the baseline key grammar the scrubber builds on', pinsBaselineGrammar);
    it('redacts every key name and value form the baseline grammar redacts', redactsEveryBaselineKeyForm);
    it('keeps the baseline output for key values that end at a comma or brace', keepsBaselineCommaBraceOutput);
    it('matches the baseline inline pass exactly on seeded random text', matchesBaselineOnRandomText);
    it('closes credential shapes the baseline grammar ships', closesShippedCredentialShapes);
    it('scrubs credential text carried in string fields', scrubsStringFields);
    it('leaves posture warnings, auth gate notes and prose readable', keepsProseReadable);
    it('scrubs adversarial 64 KiB strings in linear time on the message and field paths', scrubsAdversarialStringsLinearly);
});
