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
 * XChain Indexer - the HTTP middleware stack.
 *
 * Mounts, in this order: Helmet, CORS, the caller rate limit, the JSON body
 * parser, the per-element batch surcharge, the default-off observability layer
 * with the poll-freshness gauge, and the API-key gate. Everything read from the environment arrives through the
 * apiContext() object src/api.js builds at boot.
 *
 ********************************************************************/

const bodyParser    = require('body-parser');
const helmet        = require('helmet');
const cors          = require('cors');
// Note: express-rate-limit is mounted per authenticated key or client IP below.
// The indexer API is intended to be internal-only (hub +
// xchain-node managed deployments), but the stock xchain-node topology can
// publish the port on all host interfaces, so a generous limiter keeps an
// anonymous loop off GET /status and the ungated JSON-RPC reads (each of which
// costs pooled DB round-trips) without affecting the handful of legitimate
// hub/explorer callers (see sibling services: decoder, encoder, explorer, hub).
const crypto        = require('crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { installObservability, getLogger } = require('../observability'); // default-off /metrics + structured log shim
const { installIndexerMetrics } = require('./indexer_metrics');  // poll-freshness heartbeat gauge
const { parseCorsOrigin } = require('./cors_origin.js');
const { apiKeyGate, apiKeyMatches } = require('./auth_gate');
const FixedWindowStore = require('./rate_limit_store.js');

const JSON_RPC_MAX_BATCH = 100;

// Wire-size ceiling for a JSON request body. The explorer's preflight and
// feequote proxy forward up to 390,000 characters of params (the protocol
// envelope payload ceiling). JSON escaping inflates that on the wire: a
// newline, quote, backslash or tab doubles, and any other control character
// becomes a 6-byte \u00XX escape. The worst legal case is 390,000 * 6 =
// 2,340,000 bytes plus the JSON-RPC wrapper, so the limit sits above that and
// the indexer, not the HTTP hop, gives the verdict on every legal action.
const JSON_BODY_LIMIT_BYTES = 2.5 * 1024 * 1024;

function isRpcObject(v){
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// An id-less element is a JSON-RPC notification the router answers with nothing,
// so a batch of only those (or {}) would come back as 200 []. Require the
// request shape the spec names: an object with a string method (the router
// itself answers a wrong jsonrpc version with an envelope that carries the id).
function isRpcRequest(v){
    return isRpcObject(v) && typeof v.method === 'string';
}

function jsonRpcBatchGuard(req, res, next){
    // A null body, an empty batch, or a batch element that is not a request object
    // would make the router throw or answer 200 [], so reject it here as
    // structured JSON.
    if(req.body === null || (Array.isArray(req.body) && (req.body.length === 0 || !req.body.every(isRpcRequest)))){
        return res.status(400).json({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid Request: a batch must be a non-empty array of request objects' }
        });
    }
    // Bound batch fan-out before the router dispatches any element.
    if(!Array.isArray(req.body) || req.body.length <= JSON_RPC_MAX_BATCH)
        return next();
    return res.status(413).json({
        jsonrpc: '2.0',
        id: null,
        error: {
            code: -32600,
            message: 'Invalid Request: batch exceeds ' + JSON_RPC_MAX_BATCH + ' elements'
        }
    });
}

function rewriteRemaining(res, extra){
    for(const name of ['RateLimit-Remaining', 'X-RateLimit-Remaining']){
        const current = res.getHeader(name);
        if(current === undefined) continue;
        const left = parseInt(String(current));
        if(Number.isFinite(left)) res.setHeader(name, String(Math.max(0, left - extra)));
    }
    const combined = res.getHeader('RateLimit');
    if(typeof combined === 'string')
        res.setHeader('RateLimit', combined.replace(/remaining=(\d+)/, (match, left) =>
            'remaining=' + Math.max(0, parseInt(left) - extra)));
}

function batchSurcharge(options){
    return function chargeBatchElements(req, res, next){
        const extra = Array.isArray(req.body) ? req.body.length - 1 : 0;
        if(extra <= 0) return next();
        const result = options.store.incrementBy(options.keyGenerator(req), extra);
        const limit = typeof options.limit === 'function' ? options.limit(req) : options.limit;
        rewriteRemaining(res, extra);
        if(result.totalHits > limit)
            return options.handler(req, res, next, { statusCode: 429 });
        return next();
    };
}

function rateLimitRefusal(req, res, next, options){
    return res.status(options.statusCode).json({
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Too many requests, please try again later.' },
        id: null
    });
}

function buildRateLimitOptions(CONFIG_ENV, INDEXER_API_KEY){
    const ipLimit = parseInt(CONFIG_ENV.INDEXER_RATE_LIMIT_RPM) || 600;
    const keyedLimit = parseInt(CONFIG_ENV.INDEXER_RATE_LIMIT_KEYED_RPM) || ipLimit;
    const validKey = req => apiKeyMatches(req.headers['x-api-key'] || '', INDEXER_API_KEY);
    return {
        windowMs: 60 * 1000,
        limit: req => validKey(req) ? keyedLimit : ipLimit,
        keyGenerator: req => {
            const provided = req.headers['x-api-key'] || '';
            if(!validKey(req)) return ipKeyGenerator(req.ip);
            const digest = crypto.createHash('sha256').update(String(provided)).digest('hex').slice(0, 32);
            return 'key:' + digest;
        },
        standardHeaders: true,
        legacyHeaders: false,
        store: new FixedWindowStore(),
        handler: rateLimitRefusal
    };
}

// The whole stack, in mount order. The gate goes last so a gated call is refused
// only after the security headers, the rate limit and the body parse have run.
function installMiddleware(app, ctx){
    installSecurityLayers(app, ctx);
    installObservabilityLayers(app, ctx);
    app.use(apiKeyGate(ctx));
}

function classifyRpcError(err){
    if(err && err.type === 'entity.too.large')
        return { status: 413, code: -32600, message: 'Request body too large' };
    if(err && err.type === 'entity.parse.failed')
        return { status: 400, code: -32700, message: 'Parse error' };
    const status = err && Number(err.status || err.statusCode);
    if(status >= 400 && status < 500)
        return { status, code: -32600, message: 'Invalid Request' };
    return { status: 500, code: -32603, message: 'Internal error' };
}

// Mounted after every route so parser and application errors use one JSON-RPC
// envelope and Express never emits its HTML stack-trace response.
function rpcErrorHandler(err, req, res, next){
    if(res.headersSent) return next(err);
    const failure = classifyRpcError(err);
    if(failure.status >= 500)
        getLogger().error('[api] JSON-RPC request failed: ' + (err && err.message));
    else
        getLogger().warn('[api] rejected request body: ' + ((err && err.type) || 'request_error') + ' (' + failure.status + ')');
    return res.status(failure.status).json({
        jsonrpc: '2.0',
        error: { code: failure.code, message: failure.message },
        id: null
    });
}

function installSecurityLayers(app, { CONFIG_ENV, INDEXER_API_KEY }){
    // Use Helmet to increase security
    app.use(helmet());

    // Allow CORS (restricted to the configured allowlist, defaults to localhost).
    // CORS_ORIGIN is comma-separated, not a single origin: handing `cors` the raw
    // string makes it echo that string verbatim to every caller, a multi-value
    // header no browser accepts, so every listed origin is blocked while the
    // header reads as configured. See src/api/cors_origin.js.
    app.use(cors({
        origin: parseCorsOrigin(CONFIG_ENV.CORS_ORIGIN || 'http://localhost'),
        methods: ['POST']
    }));

    // Keyed or per-IP rate limit, mounted ahead of the body parser so a malformed (400) or
    // oversize (413) POST is counted and eventually refused like any other request,
    // generous by default (the real callers are a handful of
    // hub/explorer processes). Authenticated callers receive independent budgets,
    // while an invalid or missing key stays in the client IP bucket. This bounds
    // an anonymous flood against GET /status and
    // the ungated JSON-RPC read methods, both of which cost pooled DB round-trips.
    // A JSON-RPC batch is charged once per element after parsing, so this budget
    // counts dispatched calls rather than HTTP envelopes.
    // The default refusal is a text/html string. Answer with the same JSON-RPC
    // envelope as every other refusal; the limiter sets the Retry-After and
    // RateLimit headers before calling the handler.
    const rateLimitOptions = buildRateLimitOptions(CONFIG_ENV, INDEXER_API_KEY);
    app.use(rateLimit(rateLimitOptions));

    // Allow JSON requests. inflate: false makes body-parser answer 415 to any
    // Content-Encoding body without running a decompressor, so the Brotli and gzip
    // decoders of the Node runtime are never reachable from a request body.
    //
    // The limit must sit above the largest action the explorer's preflight and
    // feequote proxy forward (390,000 characters of params, mirroring the
    // protocol envelope payload ceiling) AS JSON-ESCAPED on the wire, plus the
    // wrapper, so no HTTP hop refuses an action the indexer would have judged.
    // See JSON_BODY_LIMIT_BYTES. Anything larger is still refused with 413.
    app.use(bodyParser.json({ inflate: false, limit: JSON_BODY_LIMIT_BYTES }));
    app.use(jsonRpcBatchGuard);
    app.use(batchSurcharge(rateLimitOptions));
}

function installObservabilityLayers(app, { indexer, CONFIG_ENV, INDEXER_NETWORK }){
    // Prometheus /metrics plus a structured log shim, both DEFAULT OFF.
    // Nothing is registered and no timer starts unless METRICS_ENABLED (and, for
    // log shipping, LOG_SHIP_ENABLED + LOG_SHIP_URL) are set. The coin/network
    // labels let one Prometheus scrape distinguish the per-chain indexers.
    // See src/observability/README.md.
    let indexerVersion = '';
    try { indexerVersion = require('../../package.json').version; } catch { /* version label is cosmetic */ }
    const observability = installObservability(app, {
        service: 'xchain-indexer',
        version: indexerVersion,
        coin:    CONFIG_ENV.INDEXER_COIN || '',
        network: INDEXER_NETWORK || ''
    });

    // Poll-freshness heartbeat (item 9bee49e8). Commit recency lives in the
    // /status JSON only, so a wedged block poller leaves no trace on the scrape
    // and is undetectable if /status polling itself regresses. No-ops when
    // metrics are off (registry null unless METRICS_ENABLED).
    installIndexerMetrics(observability, indexer);
}

module.exports = { installMiddleware, rpcErrorHandler, jsonRpcBatchGuard, JSON_RPC_MAX_BATCH, JSON_BODY_LIMIT_BYTES };
