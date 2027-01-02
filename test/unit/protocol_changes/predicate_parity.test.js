'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Compare each surviving predicate with activeAt() at committed boundaries,
// sentinels and unknown networks. Pinned divergences identify predicates that
// cannot become generic activeAt() calls. Replaced rows must have no module.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ProtocolChanges = require('../../../src/protocol_changes.js');
const { TABLE, compareAll, JOINED_GATES } = require('./helpers/predicate_parity.js');
const { SRC, REPLACED_STEMS, REGISTRY_ONLY_STEMS, modulePathFor } = require('../../helpers/gate_modules.js');

const ANCHOR_ARCHIVE_FOLD_TERM = 'anchor_archive_fold_term_activation.ANCHOR_ARCHIVE_FOLD_TERM_ACTIVATION';
const BATCH_AIRDROP_LEG_WEIGHT = 'batch_airdrop_leg_weight_activation.BATCH_AIRDROP_LEG_WEIGHT_ACTIVATION';
const BRIDGE_CHECKPOINT_V3_SECTION = 'bridge_checkpoint_v3_section_activation.BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION';
const TICK_CACHE_NULL_PROTOTYPE = 'tick_cache_null_prototype_activation.TICK_CACHE_NULL_PROTOTYPE_ACTIVATION';
const AIRDROP_NATIVE_FEE_TALLY_ROLLBACK = 'airdrop_native_fee_tally_rollback_activation.AIRDROP_NATIVE_FEE_TALLY_ROLLBACK_ACTIVATION';
const GUARD_EMITTED_HOST_DISCRIMINATOR = 'guard_emitted_host_discriminator_activation.GUARD_EMITTED_HOST_DISCRIMINATOR_ACTIVATION';
const ARCHIVE_V1_REISSUE_REFUSAL = 'archive_v1_reissue_refusal_activation.ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION';
const SAME_TOKEN_OFFER_REFUSAL = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';
const REJECTED_HOLDER_SCAN = 'rejected_holder_scan_activation.REJECTED_HOLDER_SCAN_ACTIVATION';
const REVIVE_DISCRIMINATOR = 'revive_discriminator_activation.REVIVE_DISCRIMINATOR_ACTIVATION';
const SLASH_REVIVE_HISTORICAL_EXEMPTION =
    'slash_revive_historical_exemption_activation.SLASH_REVIVE_HISTORICAL_EXEMPTION_ACTIVATION';

// The rows whose predicate W4 (row 18) and W5 (row 21) replaced with activeAt()
// itself: the callers spell the key at the call site, so there is no predicate
// to compare.
const keyOf = (stem) => ProtocolChanges.rows().map(([k]) => k).find((k) => k.startsWith(stem + '.'));
const REPLACED = new Set(REPLACED_STEMS.map(keyOf));

// The rows born in the registry after W5 with no predicate module at all.
// A stem resolves to its first key, so a second registry-only key of one stem is named here.
const REGISTRY_ONLY = new Set(REGISTRY_ONLY_STEMS.map(keyOf)
    .concat('attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_END'));

// Gate rows the table cannot compare, and why.
const SKIPPED = {
    'launch_validator_set.LAUNCH_VALIDATOR_SET_ACTIVATION':
        'paired with the lift row: isLaunchValidatorSetActive() is true only after activation and before lift',
    'launch_validator_set.LAUNCH_VALIDATOR_SET_LIFT_HEIGHT':
        'paired with the activation row: isLaunchValidatorSetActive() negates this boundary',
    'mainnet_launch_activation.MAINNET_LAUNCH_ACTIVATION':
        'registry-only time row with no predicate: admitsPrelaunch() takes launchActive from its caller, and testnet and regtest never consult it',
    'attest_responsible_widening_activation.ATTEST_RESPONSIBLE_WIDENING_ACTIVATION':
        'no boolean predicate: widenSlots(atBlock, requestBlock, deadlineBlock, network) returns a slot count',
    'train_activation.TRAIN_ACTIVATION':
        'ruleset unit: resolveRuleSet(height, network) returns a version and activeAt() throws unsupported unit; W4 needs a ruleSetAt() reader',
    'oracle_preload_causality_activation.CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION':
        'second row in one carrier module: isContractOracleRefused() is covered by its policy table',
    'anchor_preactivation_status_activation.ANCHOR_PREACTIVATION_STATUS_ACTIVATION':
        'registry-only row read through activeAt() at the parse call site, no predicate module',
    'vm_lint_banned_with_heights.VM_LINT_BANNED_WITH_ACTIVATION':
        'registry-only row read through activeAt() in the deploy lint flags, no predicate module',
    // Each mirror row's value is held to its gate row by activations/activation_constants_parity.test/mirror_rows.test.js.
    'protocol/constants.STAKE_WEIGHTED_QUORUM_ACTIVATION': 'documentation mirror row, no predicate in that file',
    'protocol/constants.EQUIV_HEADER_ACTIVATION': 'documentation mirror row, no predicate in that file',
    'protocol/constants.STATE_COMMITMENT_ACTIVATION': 'documentation mirror row, no predicate in that file',
    'protocol/constants.CHECKPOINT_COMMITMENT_ACTIVATION': 'documentation mirror row, no predicate in that file',
    'protocol/constants.ANCHOR_REWARD_ACTIVATION': 'documentation mirror row, no predicate in that file',
    'protocol/constants.ARCHIVE_REWARD_ACTIVATION': 'documentation mirror row, no predicate in that file',
    'protocol/constants.CROSS_CHAIN_ROYALTY_ACTIVATION': 'documentation mirror row, no predicate in that file',
};

// The predicates measured to differ from activeAt(), with the first differing
// input each, as found 2026-09-15 (the lane report of row 12 carries the same).
const FINDINGS = {};

describe('protocol_changes/predicate_parity: every gate predicate against activeAt() @regression @tier1', function () {
    let results;
    before(function () { results = compareAll(); });

    it('the table names every height, time and epoch row once, or the row is listed as skipped', function () {
        const gateKeys = ProtocolChanges.rows().map(([k]) => k)
            .filter((k) => ['height', 'time', 'epoch', 'ruleset'].includes(ProtocolChanges.registry.unitOf(k)));
        const tabled = TABLE.map(([k]) => k);
        assert.strictEqual(new Set(tabled).size, tabled.length, 'a key is tabled twice');
        assert.ok(tabled.includes('price_fee_batch_landed_activation.PRICE_FEE_BATCH_LANDED_ACTIVATION'),
            'the landed-price barrier predicate has a parity case');
        assert.ok(tabled.includes('price_landed_strict_activation.PRICE_LANDED_STRICT_ACTIVATION'),
            'the strict landed-price barrier predicate has a parity case');
        const covered = new Set(tabled.concat(Object.keys(SKIPPED), [...REPLACED], [...REGISTRY_ONLY]));
        assert.deepStrictEqual(gateKeys.filter((k) => !covered.has(k)), [], 'gate rows with no parity case');
        assert.deepStrictEqual(tabled.filter((k) => !gateKeys.includes(k)), [], 'tabled keys that are not gate rows');
        assert.deepStrictEqual(Object.keys(SKIPPED).filter((k) => tabled.includes(k)), [], 'skipped and tabled');
        assert.deepStrictEqual([...REPLACED].filter((k) => tabled.includes(k) || k === undefined), [], 'replaced and tabled, or replaced with no row');
        assert.deepStrictEqual([...REGISTRY_ONLY].filter((k) => tabled.includes(k) || k === undefined), [], 'registry-only and tabled, or registry-only with no row');
    });

    it('every replaced row is still a registry row and has no module left in src/ to read it through', function () {
        assert.strictEqual(REPLACED.size, 30, 'the W4 census of 20 predicate-only shims plus the 11 predicate-only twins of W5');
        assert.strictEqual(REGISTRY_ONLY.size, 170,
            'the registry-only gate census counts the savepoint cache, capability coverage and later registry-only rows');
        assert.ok(REGISTRY_ONLY.has('xchain_name_reserved_activation.XCHAIN_NAME_RESERVED_ACTIVATION'),
            'the XCHAIN name reservation gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('dispenser_send_legs_activation.DISPENSER_SEND_LEGS_ACTIVATION'),
            'the dispenser SEND legs gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('xchain_fee_mode_all_chains_activation.XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION'),
            'the all-chains XCHAIN fee gate is indexer-only');
        assert.ok(REGISTRY_ONLY.has('contract_work_limit_activation.CONTRACT_WORK_LIMIT_ACTIVATION'),
            'the contract-work limit gate is indexer-only');
        assert.ok(REGISTRY_ONLY.has('contract_bulk_emission_refusal_activation.CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION'),
            'the contract bulk-emission refusal gate is indexer-only');
        assert.ok(REGISTRY_ONLY.has('capability_coverage_fail_closed_activation.CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION'),
            'the capability coverage fail-closed gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('vote_decide_horizon_activation.VOTE_DECIDE_HORIZON_ACTIVATION'),
            'the VOTE early-close length gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('deploy_failed_run_fee_activation.DEPLOY_FAILED_RUN_FEE_ACTIVATION'),
            'the DEPLOY failed-run fee gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('price_landed_median_bound_activation.PRICE_LANDED_MEDIAN_BOUND_ACTIVATION'),
            'the PRICE landed median-bound gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('price_batch_admission_activation.PRICE_BATCH_ADMISSION_ACTIVATION'),
            'the PRICE batch admission gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('ledger_key_merge_activation.LEDGER_KEY_MERGE_ACTIVATION'),
            'the ledger key merge gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('send_required_fields_activation.SEND_REQUIRED_FIELDS_ACTIVATION'),
            'the SEND required-fields gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('sweep_list_sleep_activation.SWEEP_LIST_SLEEP_ACTIVATION'),
            'the SWEEP list and sleep gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('source_payout_list_policy_activation.SOURCE_PAYOUT_LIST_POLICY_ACTIVATION'),
            'the source payout list-policy gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('cross_chain_offers_closed_activation.CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION'),
            'the cross-chain offers-closed gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('attest_responsible_pay_activation.ATTEST_RESPONSIBLE_PAY_ACTIVATION'),
            'the ATTEST responsible-pay gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('bridge_revive_admission.BRIDGE_REVIVE_ADMISSION_ACTIVATION'),
            'the bridge revive admission gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('transaction_payment_activation.TRANSACTION_PAYMENT_ACTIVATION'),
            'the transaction payment activation gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('touched_key_cap_activation.TOUCHED_KEY_CAP_ACTIVATION'),
            'the touched-key cap gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('touched_key_cap_deactivation.TOUCHED_KEY_CAP_DEACTIVATION'),
            'the touched-key cap deactivation gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('malformed_send_bulk_activation.MALFORMED_SEND_BULK_ACTIVATION'),
            'the malformed SEND bulk gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('dispatch_quorum.DISPATCH_SNAPSHOT_BURIAL_ACTIVATION'));
        assert.ok(REGISTRY_ONLY.has('order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION'));
        assert.ok(REGISTRY_ONLY.has('attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION'),
            'the ATTEST chain-response gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('stake_key_proof_activation.STAKE_KEY_PROOF_ACTIVATION'),
            'the signing-key proof gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('attest_mirror_lap_scan_activation.ATTEST_MIRROR_LAP_SCAN_ACTIVATION'),
            'the ATTEST mirror lap-scan gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('tick_normalize_activation.TICK_NORMALIZE_ACTIVATION'),
            'the TICK normalization gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(BATCH_AIRDROP_LEG_WEIGHT), 'the batch-airdrop leg-weight gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(BRIDGE_CHECKPOINT_V3_SECTION), 'the bridge-checkpoint v3 section gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(TICK_CACHE_NULL_PROTOTYPE), 'the null-prototype TICK cache gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(AIRDROP_NATIVE_FEE_TALLY_ROLLBACK), 'the airdrop native-fee tally rollback gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(GUARD_EMITTED_HOST_DISCRIMINATOR), 'the guard emitted-host discriminator gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(ARCHIVE_V1_REISSUE_REFUSAL), 'the archive v1 reissue refusal gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(SAME_TOKEN_OFFER_REFUSAL), 'the same-token offer refusal gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(REJECTED_HOLDER_SCAN), 'the rejected holder-scan gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(REVIVE_DISCRIMINATOR), 'the revive discriminator gate is registry-only');
        assert.ok(REGISTRY_ONLY.has(SLASH_REVIVE_HISTORICAL_EXEMPTION),
            'the slash revive historical-exemption gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('cross_chain_remote_token_activation.CROSS_CHAIN_REMOTE_TOKEN_ACTIVATION'),
            'the cross-chain remote-token gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('vm_lint_destructure_heights.VM_LINT_DESTRUCTURE_ACTIVATION'),
            'the VM lint destructure gate is registry-only');
        assert.ok(REGISTRY_ONLY.has('vm_lint_syntax_depth_heights.VM_LINT_SYNTAX_DEPTH_ACTIVATION'),
            'the VM lint syntax-depth gate is registry-only');
        for (const key of [...REPLACED, ...REGISTRY_ONLY]) {
            assert.ok(['height', 'time', 'constant'].includes(ProtocolChanges.registry.unitOf(key)),
                key + ' is a height, time or constant row');
            const stem = key.slice(0, key.lastIndexOf('.'));
            assert.strictEqual(modulePathFor(stem), null, stem + ' is mapped to a module');
            assert.strictEqual(fs.existsSync(path.join(SRC, stem + '.js')), false, 'src/' + stem + '.js still exists');
        }
    });

    it('every predicate is EQUAL to activeAt() on every sampled input, except the pinned findings', function () {
        const differing = results.filter((r) => r.verdict !== 'EQUAL');
        const report = differing.map((r) => r.key + ' ' + r.verdict + ' at ' + JSON.stringify(r.first)).join('\n');
        assert.deepStrictEqual(differing.map((r) => r.key).sort(), Object.keys(FINDINGS).sort(),
            'the set of differing predicates moved; re-read the findings:\n' + report);
        for (const r of results) assert.ok(r.inputs >= 5, r.key + ' compared only ' + r.inputs + ' inputs');
        assert.strictEqual(results.filter((r) => r.verdict === 'EQUAL').length, TABLE.length - Object.keys(FINDINGS).length,
            'every tabled predicate but the findings compared EQUAL');
        assert.ok(TABLE.length >= 33, 'too few predicates compared');
    });

    it('activeAt() refuses the ruleset row rather than guessing a version', function () {
        assert.throws(() => ProtocolChanges.activeAt('train_activation.TRAIN_ACTIVATION', 'mainnet', null, 0, 0), /unsupported unit ruleset/);
    });

    it('keeps anchor archive folding active from mainnet genesis, armed on each testnet chain at its height and active at regtest genesis', function () {
        // The v0.23.0 cut armed the fold term on each testnet chain: dark at 1 and one block
        // short of the chain's own height (read from the registry), live from it.
        const row = ProtocolChanges.get(ANCHOR_ARCHIVE_FOLD_TERM);
        for (const coin of ['BTC', 'LTC', 'DOGE']) {
            const h = row[coin + ':testnet'];
            assert.ok(Number.isInteger(h) && h > 1 && h < ProtocolChanges.UNARMED, coin + ':testnet is not a sized height: ' + h);
            assert.strictEqual(ProtocolChanges.activeAt(ANCHOR_ARCHIVE_FOLD_TERM, 'testnet', coin, 1, null), false);
            assert.strictEqual(ProtocolChanges.activeAt(ANCHOR_ARCHIVE_FOLD_TERM, 'testnet', coin, h - 1, null), false);
            assert.strictEqual(ProtocolChanges.activeAt(ANCHOR_ARCHIVE_FOLD_TERM, 'testnet', coin, h, null), true);
        }
        assert.strictEqual(ProtocolChanges.activeAt(ANCHOR_ARCHIVE_FOLD_TERM, 'mainnet', 'BTC', 0, null), true);
        assert.strictEqual(ProtocolChanges.activeAt(ANCHOR_ARCHIVE_FOLD_TERM, 'regtest', 'BTC', 0, null), true);
    });
});

describe('protocol_changes/predicate_parity: joined gate boundaries @regression @tier1', function () {
    for (const key of JOINED_GATES) {
        it(key + ' honors public sentinel heights and regtest genesis', function () {
            for (const coin of ['BTC', 'LTC', 'DOGE']) {
                for (const network of ['mainnet', 'testnet']) {
                    const start = ProtocolChanges.get(key)[coin + ':' + network];
                    const boundaries = [[start - 1, false], [start, true], [start + 1, true]];
                    for (const [height, expected] of boundaries) {
                        assert.strictEqual(ProtocolChanges.activeAt(key, network, coin, height, null), expected,
                            key + ' has the wrong boundary on ' + coin + ':' + network + ' at ' + height);
                    }
                }
                assert.strictEqual(ProtocolChanges.activeAt(key, 'regtest', coin, -1, null), false);
                assert.strictEqual(ProtocolChanges.activeAt(key, 'regtest', coin, 0, null), true);
                assert.strictEqual(ProtocolChanges.activeAt(key, 'regtest', coin, 1, null), true);
                assert.strictEqual(ProtocolChanges.activeAt(key, 'unknown', coin, 0, null), false);
            }
            const stem = key.slice(0, key.lastIndexOf('.'));
            if (stem === 'contract_coin_fee_activation') {
                assert.strictEqual(modulePathFor(stem), path.join(SRC, 'consensus/contract_coin_fee.js'));
                assert.ok(TABLE.some(([tabled]) => tabled === key), 'contract fee predicate is not compared');
            } else {
                assert.ok(REGISTRY_ONLY.has(key), key + ' is absent from the registry-only census');
                assert.strictEqual(modulePathFor(stem), null);
            }
        });
    }
});
