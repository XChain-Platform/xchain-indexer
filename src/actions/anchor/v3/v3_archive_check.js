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
 ********************************************************************/

'use strict';

const gateRegistry = require('../../../consensus/gate_registry');
const validate = require('../validate.js');
const { bodyDigestGateReason, bodyDigestMatches } = require('../archive/body_digest.js');

const ZERO_HASH = '0'.repeat(64);
const ROW_ROOT_GATE = 'anchor_row_root_activation.ANCHOR_ROW_ROOT_ACTIVATION';
const ANCHOR_ROOT_MAX_ROWS = 10000;

function wholeNumber(value){
    if(!/^\d+$/.test(String(value == null ? '' : value))) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
}

function rootArchiveReason(handler, archive, data){
    const rowCount = wholeNumber(archive.ROW_COUNT);
    const matchCount = wholeNumber(archive.MATCH_COUNT);
    const batchSeq = wholeNumber(archive.MATCH_BATCH_SEQ);
    if(batchSeq === null || rowCount === null || rowCount < 1 ||
       rowCount > ANCHOR_ROOT_MAX_ROWS || matchCount === null || matchCount > rowCount ||
       !/^[0-9a-f]{64}$/.test(String(archive.ROW_ROOT || '')))
        return 'invalid: ARCHIVE_COUNT';

    const dogeActive = gateRegistry.activeAt(
        ROW_ROOT_GATE, handler.config.NETWORK, handler.config.COIN,
        Number(data.BLOCK_INDEX), null);
    const btcActive = gateRegistry.activeAt(
        ROW_ROOT_GATE, handler.config.NETWORK, 'BTC',
        Number(data.SNAPSHOT_BLOCK), null);
    return dogeActive && btcActive ? null : 'invalid: ARCHIVE_COUNT';
}

function archiveShapeReason(handler, archive){
    const head = Object.assign({
        CHAIN: 'BTC',
        NETWORK: handler.config.NETWORK,
        BLOCK_INDEX_CHECKPOINTED: '0',
        CHECKPOINT_SEQ: '0',
        SNAPSHOT_BLOCK: '0',
        BLOCK_HASH: ZERO_HASH,
        LEDGER_HASH: ZERO_HASH,
        ACTIONS_HASH: ZERO_HASH,
        CONTRACT_HASH: ZERO_HASH
    }, archive);
    return validate.validateHeadShape(handler.config, head, null);
}

function foldArchiveReason(handler, archive, data, wrapper = data){
    if(archive === null) return null;
    if(archive.ROW_ROOT !== undefined) return rootArchiveReason(handler, archive, data);

    const shapeReason = archiveShapeReason(handler, archive);
    if(shapeReason) return shapeReason;
    const gateReason = bodyDigestGateReason(archive, handler.config.NETWORK, wrapper.SNAPSHOT_BLOCK);
    if(gateReason || Number(archive.TOTAL_CHUNKS) !== 1) return gateReason;

    const crc = handler.archiveCrc(archive.ARCHIVE_B64);
    if(crc === null) return 'invalid: ARCHIVE_B64 (not gzip)';
    if(crc !== archive.BATCH_CRC32) return 'invalid: BATCH_CRC32 (archive mismatch)';
    if(!bodyDigestMatches(archive.ARCHIVE_B64, archive.BODY_SHA256))
        return 'invalid: BODY_SHA256 (archive mismatch)';

    const countCheckActive = gateRegistry.activeAt(
        'archive_match_count_activation.ARCHIVE_MATCH_COUNT_ACTIVATION',
        handler.config.NETWORK, handler.config.COIN, Number(data.BLOCK_INDEX), null
    );
    if(countCheckActive && handler.archiveMatchCount(archive.ARCHIVE_B64) !== Number(archive.MATCH_COUNT))
        return 'invalid: MATCH_COUNT (archive mismatch)';
    return null;
}

module.exports = { ANCHOR_ROOT_MAX_ROWS, ROW_ROOT_GATE, foldArchiveReason };
