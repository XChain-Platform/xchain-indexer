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
 * XChain Indexer - Database mixin part: ATTEST mirror lap position
 *
 * Where the armed mirror lap scan (utility/attest_mirror/attest_mirror_lap.js) resumes.
 * The position is written onto the blocks row of the block that produced it, so a reorg
 * that deletes a block row rewinds the scan with it. It is staged in memory, tagged with
 * its block, during the pass and written by createBlock in the same transaction; an
 * abandoned block clears it, and a value staged for any other block is never written.
 *
 ********************************************************************/

'use strict';

const LAP_COLUMNS = ['attest_mirror_lap_start', 'attest_mirror_lap_rows',
                     'attest_mirror_lap_after_block', 'attest_mirror_lap_after_action'];

function present(value){
    return value !== null && value !== undefined;
}

module.exports = {

    // The lap position the previous block left, or null when it left none: the block before
    // the activation, a block whose lap ended, or a missing row. Null opens a fresh lap.
    async getAttestationMirrorLapCursor(blockIndex){
        let rows = await this.doQuery(
            `SELECT ${LAP_COLUMNS.join(', ')} FROM blocks WHERE block_index = ? LIMIT 1`,
            [Number(blockIndex) - 1]);
        let row = rows && rows[0];
        if(!row || !LAP_COLUMNS.every(c => present(row[c]))) return null;
        return {
            lap_start: Number(row.attest_mirror_lap_start),
            lap_rows:  Number(row.attest_mirror_lap_rows),
            after: { block_index: Number(row.attest_mirror_lap_after_block),
                     action_index: Number(row.attest_mirror_lap_after_action) },
        };
    },

    // Hold this block's lap position (null when its lap ended) for createBlock to write.
    stageAttestationMirrorLapCursor(blockIndex, lap){
        this._attestMirrorLapStage = { block_index: Number(blockIndex), lap: lap || null };
    },

    // Write the staged position onto this block's row. Issues no statement when nothing is
    // staged for this block, which is every block below the activation.
    async writeStagedAttestationMirrorLapCursor(blockIndex){
        let staged = this._attestMirrorLapStage;
        this._attestMirrorLapStage = undefined;
        if(!staged || staged.block_index !== Number(blockIndex)) return;
        let lap = staged.lap;
        await this.doQuery(
            `UPDATE blocks SET ${LAP_COLUMNS.map(c => c + ' = ?').join(', ')} WHERE block_index = ?`,
            [lap ? lap.lap_start : null, lap ? lap.lap_rows : null,
             lap ? lap.after.block_index : null, lap ? lap.after.action_index : null, Number(blockIndex)]);
    },

    // Drop a position staged by a block whose transaction is being abandoned.
    clearAttestationMirrorLapCursor(){
        this._attestMirrorLapStage = undefined;
    },

};
