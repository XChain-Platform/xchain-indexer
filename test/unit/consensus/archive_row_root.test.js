const assert = require('assert');
const vectors = require('../../fixtures/anchor_row_root.json');

function body(count){
    const out = {};
    for(const [kind, row] of vectors.rows.slice(0, count)){
        if(!out[kind]) out[kind] = [];
        out[kind].push(row);
    }
    return out;
}

function checks(M){
    const leaves = M.archiveRowLeaves(body(8)).map(M.toHex);
    assert.deepStrictEqual(leaves, vectors.leaves);
    for(const count of [1, 2, 3, 5, 8]){
        const proof = M.archiveRowProof(body(count), count - 1);
        const [kind, row] = vectors.rows[count - 1];
        assert.strictEqual(M.archiveRowRoot(body(count)), vectors.roots[count]);
        assert.deepStrictEqual(proof, vectors.proofs[count]);
        assert.strictEqual(M.verifyArchiveRowProof(vectors.roots[count], count,
            kind, JSON.stringify(row), proof.index, proof.siblings), true);
    }
}

const M = require('../../../src/consensus/merkle.js');

describe('archive row Merkle root vectors @regression @tier1', function(){
    it('matches leaves, padded roots and proofs at the frozen row counts', function(){
        checks(M);
    });

    it('rejects a forged row, an out-of-range index and the wrong proof depth', function(){
        const proof = M.archiveRowProof(body(5), 4);
        const [kind, row] = vectors.rows[4];
        assert.strictEqual(M.verifyArchiveRowProof(vectors.roots[5], 5,
            kind, JSON.stringify({...row, tick: 'FORGED'}), 4, proof.siblings), false);
        assert.strictEqual(M.verifyArchiveRowProof(vectors.roots[5], 5,
            kind, JSON.stringify(row), 5, proof.siblings), false);
        assert.strictEqual(M.verifyArchiveRowProof(vectors.roots[5], 5,
            kind, JSON.stringify(row), 4, proof.siblings.slice(1)), false);
    });
});
