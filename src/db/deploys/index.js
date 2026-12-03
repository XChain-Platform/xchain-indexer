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
 * XChain Indexer - Database mixin: deploys
 * 
 * The queries over the deploys table family in src/sql/. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const { fitColumnText } = require('../column_text.js');
const { MAX_DEPLOY_CHUNKS } = require('../../protocol/constants.js');

const DEPLOY_CHUNK_CODE_HASH_CHARS = 64;

module.exports = {

    // Record one DEPLOY v4 carrier (a base64 slice of a chunked contract's source). Upsert keyed
    // on the action_index (the rollback key) - mirrors createContract. Every chunk is stored
    // with its status (valid/invalid) so the explorer can surface it; the DEPLOY assembler
    // (getDeployChunksForAssembly) reads only the VALID rows.
    async recordDeployChunk(data){
        data             = this.normalizeDataValues(data);
        let status_id    = await this.createStatus(data['STATUS']);
        let source_id    = await this.getAddressId(data['SOURCE']);
        let action_index = data['ACTION_INDEX'];
        let code_hash    = data['CODE_HASH'];
        let chunk_index  = Number(data['CHUNK_INDEX']);
        let total_chunks = Number(data['TOTAL_CHUNKS']);
        let code_part    = data['CODE_PART'];
        let block_index  = data['BLOCK_INDEX'];
        if(data['STATUS'] !== 'valid'){
            code_hash = fitColumnText(code_hash ?? '', DEPLOY_CHUNK_CODE_HASH_CHARS, true);
            code_part = code_part ?? '';
        }
        let query   = "SELECT action_index FROM deploy_chunks WHERE action_index=? LIMIT 1";
        let results = await this.doQuery(query, [action_index]);
        if(results.length > 0){
            query = `UPDATE deploy_chunks SET
                        source_id=?, code_hash=?, chunk_index=?, total_chunks=?, code_part=?, block_index=?, status_id=?
                     WHERE action_index=?`;
        } else {
            query = `INSERT INTO deploy_chunks
                        (source_id, code_hash, chunk_index, total_chunks, code_part, block_index, status_id, action_index)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
        }
        await this.doQuery(query, [source_id, code_hash, chunk_index, total_chunks, code_part, block_index, status_id, action_index]);
    },

    // Gather one VALID winner per chunk position, bounded by MAX_DEPLOY_CHUNKS. The first
    // seek preserves the legacy lowest-position, lowest-action winner, including the verdict
    // produced when position zero is absent or its total is invalid. Later seeks take the
    // lowest action_index at each required position. Duplicate and invalid carriers therefore
    // cannot make one assembly return an unbounded set of code_part values.
    async getDeployChunksForAssembly(source, codeHash, beforeActionIndex){
        let source_id = await this.getAddressId(source);
        if(source_id === null) return [];
        let status_id = await this.getStatusId('valid');
        if(status_id === null) return [];
        let firstQuery = `SELECT chunk_index, total_chunks, code_part, action_index
                          FROM deploy_chunks
                          WHERE source_id=? AND code_hash=? AND status_id=? AND action_index < ?
                          ORDER BY chunk_index ASC, action_index ASC LIMIT 1`;
        let rows = await this.doQuery(firstQuery, [source_id, codeHash, status_id, beforeActionIndex]);
        if(rows.length === 0) return [];

        let first = rows[0];
        let total = Number(first.total_chunks);
        if(Number(first.chunk_index) !== 0 || total < 1 || total > MAX_DEPLOY_CHUNKS)
            return [first];

        let winners = [first];
        let positionQuery = `SELECT chunk_index, total_chunks, code_part, action_index
                             FROM deploy_chunks
                             WHERE source_id=? AND code_hash=? AND status_id=? AND chunk_index=?
                               AND action_index < ?
                             ORDER BY action_index ASC LIMIT 1`;
        for(let position = 1; position < total; position++){
            let winner = await this.doQuery(positionQuery,
                [source_id, codeHash, status_id, position, beforeActionIndex]);
            if(winner.length === 0) break;
            winners.push(winner[0]);
        }
        return winners;
    },

};
