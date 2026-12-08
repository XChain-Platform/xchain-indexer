#!/usr/bin/env node
/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 *
 * A7: BELOW-THE-FLAG REPLAY EQUIVALENCE for BATCH_ISSUANCE_LIMITS.
 *
 * WHY THIS EXISTS. BATCH_ISSUANCE_LIMITS carries a loosening (the dotted-TICK
 * exemption) AND several tightenings (the 250-command cap, the batch-cumulative
 * fee/settlement ledger, the caret-dot TICK rejection, the ticker-intern gating,
 * the aggregate gas pre-check, and - since a319226 - a one-payment-one-fill tally
 * on the ORDINARY non-batch dispense path). If ANY of that leaks below the gate,
 * a from-genesis replay reaches verdicts the live fleet never wrote, in both
 * directions at once, and the ledger forks. Acceptance test A7 is the evidence
 * that nothing leaks. It is the last gate before the operator may arm the flag on
 * mainnet, so it may not be a code-reading argument: it has to be driven.
 *
 * ------------------------------------------------------------------------------
 * THE OPERATIONALIZATION, AND WHY IT IS NOT THE LITERAL WORDING
 *
 * A7 as written says "blocks before the flag instant replay byte-identical on a
 * pre-flag chain". There is no such chain to point at. On regtest and testnet the
 * flag is GENESIS-ACTIVE (protocol_changes.js registers 0/0 for both), so those
 * chains have no pre-flag region at all, and mainnet is UNARMED at the house
 * sentinel 9999999999, so its ENTIRE history is pre-flag and there is nothing to
 * diff a boundary against. Diffing across a height is therefore not available on
 * any chain that exists.
 *
 * What A7 actually has to establish is one property, and it can be stated without
 * a boundary: BELOW THE GATE, THE NEW CODE MUST COMMIT EXACTLY WHAT THE OLD CODE
 * COMMITTED. So this tool builds the comparison the boundary would have given:
 *
 *   side OLD  - the code as it stood on the parent of the commit that first wrote
 *               BATCH_ISSUANCE_LIMITS into src/protocol_changes.js, the last commit
 *               before any of this work existed, extracted from git and run
 *               unmodified. The ref is derived from history at run time, so a
 *               rewritten SHA cannot strand the default.
 *   side OFF  - the code at HEAD, with BATCH_ISSUANCE_LIMITS pinned to the UNARMED
 *               sentinel on every network, i.e. a block below the flag instant.
 *   side ON   - the code at HEAD with the flag as regtest actually ships it
 *               (genesis-active). This is the NEGATIVE CONTROL, not evidence.
 *
 * All three index the SAME decoder corpus from genesis into three separate
 * databases. OLD vs OFF must be byte-identical, table for table and hash for hash.
 * That is the same statement a height boundary would make, over strictly more
 * transactions than any real boundary block would contain.
 *
 * WHY THE GATE IS FORCED BY MOVING THE INSTANT AND NOT BY STUBBING isEnabled: the
 * pre-flag condition IS "the instant has not arrived". Rewriting the registered
 * activation times to the sentinel makes the REAL isEnabled evaluate the REAL gate
 * and answer false the same way it answers false on mainnet today. A stubbed
 * isEnabled would prove that a stub returns false.
 *
 * ------------------------------------------------------------------------------
 * WHY A PURPOSE-BUILT CORPUS AND NOT A RUNNING CHAIN
 *
 * A comparison over inert data proves nothing: if no transaction in the corpus is
 * one the change was designed to affect, the two sides agree trivially. So the
 * corpus is built out of exactly the adversarial shapes the acceptance run put on
 * the BTC regtest chain, plus the shapes the newly-widened dispense scope needs:
 *
 *   1. 1 undotted + 50 dotted ISSUEs in one BATCH   (A1: the headline loosening)
 *   2. a 251-command BATCH                          (A2: the cap)
 *   3. an exactly-250-command BATCH                 (A2: the cap NOT tripped)
 *   4. two undotted ISSUEs in one BATCH             (A2: the pre-existing limit)
 *   5. a lone caret-dot ISSUE  ^<id>.<n>            (A3)
 *   6. a dotted ISSUE with no parent                (the free ticker intern)
 *   7. a single-ISSUE BATCH from a gasless source   (the aggregate gas pre-check)
 *   8. TWO dispensers behind ONE paid address       (row 19: ordinary-path tally)
 *   9. a SEND that triggers a dispenser, overpaid   (row 18/20: get_amount)
 *  10. 3 ORDERs paying ONE ORDER's native-coin fee  (the native fee tally)
 *  11. the same 3 ORDERs paying three ORDERs' worth (N commands' worth funds N)
 *  12. 3 Mode B DISPENSERs on ONE oracle fee output   (the oracle fee tally in validateOracleFee)
 *  13. 2 Mode B DISPENSERs on TWO opens' worth        (the oracle fee tally drains)
 *
 * Shapes 8 and 9 are ORDINARY, non-batch transactions: the flag does not
 * gate only BATCH behavior, so a comparison over batch shapes alone would
 * leave the newly-gated ordinary dispense path entirely unmeasured and pass anyway.
 * Shapes 10/11 run on the NATIVE fee lane in the same corpus: an output paying
 * FEE_DESTINATION is what flips detectFeePaymentMode, so one BTC regtest chain
 * exercises both the XCHAIN-balance lane and the native-coin lane.
 *
 * Shapes 12/13 reach validateOracleFee's PER-ORACLE tally, which every earlier run
 * of this tool named as the one gated site it did not touch. A Mode B DISPENSER
 * (ORACLE_ADDRESS set) owes the oracle operator a real native-coin output at open
 * time, so N opens referencing one oracle in one batch is the same
 * one-value-satisfies-N shape shapes 10/11 put on the native fee lane, against a
 * different pool. Shape 12's third sub-command names a SECOND oracle that is paid
 * nothing, so the run distinguishes the tally's verdict (`insufficient oracle fee`)
 * from a blanket rejection (`missing oracle fee output`) by error string.
 *
 * Each of those has a WITNESS assertion (below) pinning what the OLD side actually
 * did with it, so a corpus that silently stopped exercising the change cannot pass
 * by agreeing about nothing.
 *
 * ------------------------------------------------------------------------------
 * NEGATIVE CONTROLS (the house standard: a comparison that would pass even if the
 * gate did nothing is worthless)
 *
 *   N1. GATE STATE IS PROVEN, NOT ASSUMED. Each side reports the activation times
 *       its OWN ProtocolChanges instance registered. OLD must not know the flag at
 *       all (undefined - proof we really ran pre-flag code), or on a near ref must
 *       register it at ON's regtest instant; OFF must read the sentinel; ON must read 0.
 *   N2. THE HARNESS DETECTS DIVERGENCE. Side ON (OFF on a near ref) is compared
 *       against OLD with the same comparator. It MUST differ, and it must differ in the tables the
 *       change is supposed to move. A run where ON matches OLD means the corpus
 *       stopped reaching the gated code and the OLD-vs-OFF pass is vacuous, so
 *       that is reported as a FAILURE of this tool, not a pass.
 *   N3. THE WITNESSES. Specific verdicts on the OLD side (e.g. the 51-ISSUE batch
 *       is `invalid: ISSUE (limit)`, two dispensers both fill off one payment) are
 *       asserted individually, so "identical" cannot be satisfied by two sides
 *       that both did nothing.
 *   N4. HARNESS PARITY. The launcher/db-connection/equivalence/seeder files are
 *       overlaid from the working tree onto the old tree, so both sides run one
 *       harness, and every relative require they make must resolve in the old
 *       tree before any database work starts. The runtime dependencies in package.json are compared instead,
 *       since the old tree borrows HEAD's node_modules; if they moved, the diff
 *       would confound dependencies with product and the tool refuses to run.
 *
 * ------------------------------------------------------------------------------
 * WHAT IT DOES NOT COVER - read this before quoting a green run.
 *
 * ONE of the per-output fee tally's consumers is absent from the corpus, and it is not an oversight:
 *
 *   - COINPAY's settlement-value tally, which is STRUCTURALLY unreachable inside a
 *     BATCH today: the decoder gates payment-output capture on the raw data
 *     starting with `COINPAY|`, false for a `BATCH|...` transaction, so
 *     COIN_AMOUNT / COIN_DESTINATION never reach the indexer (spec row 21). There
 *     is no wire path to exercise, and manufacturing one here would test a shape
 *     the fleet cannot produce.
 *
 * And one property of a covered site is out of this harness's reach, stated so it
 * is not mistaken for coverage:
 *
 *   - `oracleFeeConsumed` is keyed BY ORACLE ADDRESS so one exhausted output cannot
 *     invalidate a sub-command paying a DIFFERENT oracle. Witnessing that positively
 *     needs one transaction carrying an adequate output for EACH of two oracles.
 *     That was IMPOSSIBLE here until spec row 49: indexer-launcher.js did not apply
 *     output_fanout.collapseOutputFanout the way XChainIndexer.start does, so a
 *     data-bearing transaction with two outputs executed once PER OUTPUT, a harness
 *     artifact rather than product behavior. The launcher now collapses like
 *     production and decoder-seeder.js can emit a full output set, so the positive
 *     witness is CONSTRUCTIBLE and simply is not built yet; do not read the wording
 *     below as a standing impossibility. Shape 12 still pins the weaker thing: the
 *     unpaid oracle's sub-command fails with the MISSING-output string on every
 *     side, while only the flag-ON side produces the tally's INSUFFICIENT string,
 *     so the two verdicts cannot be confused.
 *
 * PRICE v1 oracle rows are seeded directly into `oracle_prices`, not published as
 * PRICE v1 actions in the corpus, and that is the faithful shape rather than a
 * shortcut: `oracle_prices` is a HUB-MIRRORED table (src/sql/oracle_prices.sql,
 * populated by hub_db_sync). The indexer never writes it, so a PRICE v1 action in
 * the corpus would land in `prices` and leave the row validateOracleFee reads
 * absent. Same reason price_snapshots is seeded rather than mined.
 *
 * The summary at the end of every run restates this, so a green run cannot be
 * quoted as covering more than it does.
 *
 * ------------------------------------------------------------------------------
 * NEAR-REF MODE
 *
 * An --old-ref that already registers BATCH_ISSUANCE_LIMITS (a commit just before
 * a change under review, rather than one before the gate existed) runs gated code
 * genesis-active on regtest, so OLD behaves like ON and differs from OFF by
 * design. The tool reads OLD's own gate report and switches pairing: OLD must
 * equal ON in the hash chain, every table and the batch verdict list, and OFF
 * becomes the control that must differ. The OLD witnesses that assert pre-gate
 * behaviour are printed as SKIP with the reason. This proves the range under test
 * commits what OLD committed with the gate ON, not below-the-flag equivalence.
 * The chosen mode is printed on one `# mode:` line; --mode forces either one.
 *
 * READ-ONLY WITH RESPECT TO THE REPOSITORY. The old tree is materialized with
 * `git archive` (no worktree metadata, no index, no ref writes) into a temp dir.
 * The tool writes only to its own throwaway databases.
 *
 * USAGE
 *   node bin/verify-batch-limits-replay-equivalence.js
 *   node bin/verify-batch-limits-replay-equivalence.js --old-ref <commit> --keep
 *   node bin/verify-batch-limits-replay-equivalence.js --old-ref <commit> --mode near-ref
 *
 * --mode is auto (the default), pre-gate or near-ref; auto follows OLD's gate report.
 *
 * Without --old-ref the old side is derived from history, which needs a clone
 * that is not shallow past the flag's introduction.
 *
 * Needs a MariaDB the test user may CREATE schemas on:
 *   TEST_DB_HOST TEST_DB_PORT TEST_DB_USER TEST_DB_PASS (fall back to .env
 *   INDEXER_DB_* exactly like test/integration/setup/db-connection.js), and
 *   TEST_DB_NS (default xchain_test_a7) for the throwaway schema prefix.
 *
 * EXIT: 0 every assertion holds, 1 an assertion failed, 2 cannot run.
 *
 *********************************************************************/

'use strict';

const path  = require('path');
const fs    = require('fs');
const os    = require('os');
const crypto = require('crypto');
const { execSync, execFileSync, spawnSync } = require('child_process');

const REPO       = path.resolve(__dirname, '..');
const GATE       = 'BATCH_ISSUANCE_LIMITS';
const UNARMED    = 9999999999;      // the house UNARMED sentinel (protocol_changes.js)
const SIDE_MARK  = '###A7-SIDE###'; // child -> parent report line

// ---------------------------------------------------------------------------
// CHILD MODE: index the shared decoder corpus with ONE side's code.
// ---------------------------------------------------------------------------

// Count failed checks; the entry dispatch sits at the end of the file so every
// module-level binding is initialised before main() reaches its first check.
let failures = 0;

async function runSide() {
    const root = process.env.A7_SIDE_ROOT;      // repo root this side runs from
    const gate = process.env.A7_SIDE_GATE;      // 'natural' | 'off'

    // Move the registered activation instant instead of stubbing the gate: below the
    // flag, isEnabled answers false BECAUSE the instant has not arrived, and that is
    // the code path a pre-flag block takes. Patched on the prototype before
    // initIndexer constructs the instance, and only for THIS flag - every sibling
    // gate keeps whatever the tree under test registers for it.
    if (gate === 'off') {
        const PC = require(path.join(root, 'src', 'protocol_changes.js'));
        const realAddChange = PC.prototype.addChange;
        PC.prototype.addChange = function (name, version, mt, tt, rt, mb, tb, rb) {
            if (name === GATE) { mt = tt = rt = UNARMED; mb = tb = rb = 0; }
            return realAddChange.call(this, name, version, mt, tt, rt, mb, tb, rb);
        };
    }

    // Each side runs its OWN tree's launcher, so the OLD side is driven by the
    // harness that shipped with it. Harness parity is proven separately (N4), which
    // is what lets the two runs be compared as a product difference.
    const launcher = require(path.join(root, 'test', 'integration', 'setup', 'indexer-launcher.js'));
    const indexer  = await launcher.initIndexer();

    // N1: report the gate exactly as THIS side's ProtocolChanges registered it.
    const change = indexer.protocolChanges.changes ? indexer.protocolChanges.changes[GATE] : undefined;
    const gateReport = change
        ? { registered: true, mainnet_time: Number(change.mainnet_time),
            testnet_time: Number(change.testnet_time), regtest_time: Number(change.regtest_time) }
        : { registered: false };

    // The native fee lane needs finalized oracle prices. Seeded here, after the side's
    // own verifyTables, so all three sides get byte-identical price_snapshots rows from
    // one code path rather than from three DB writes the parent has to keep in step.
    await seedPrices(indexer.indexerDb);

    const t0 = Date.now();
    const blocks = await launcher.processBlocks(indexer);
    const ms = Date.now() - t0;
    await launcher.destroyIndexer(indexer);

    console.log(SIDE_MARK + JSON.stringify({ blocks, ms, gate: gateReport }));
    process.exit(0);
}

// ---------------------------------------------------------------------------
// PARENT
// ---------------------------------------------------------------------------

function check(ok, label, detail) {
    console.log((ok ? '  PASS  ' : '  FAIL  ') + label + (detail ? '\n          ' + detail : ''));
    if (!ok) failures++;
    return ok;
}
// Print a check this mode does not grade, with the reason, so a pass never hides it.
let skips = 0;
function skip(label, why) {
    console.log('  SKIP  ' + label + '\n          ' + why);
    skips++;
}
function info(msg) { console.log('  ....  ' + msg); }
function section(title) { console.log('\n== ' + title + ' ' + '='.repeat(Math.max(0, 68 - title.length))); }

function parseArgs(a = process.argv.slice(2)) {
    const o = { oldRef: null, keep: false, mode: 'auto' };
    for (let i = 0; i < a.length; i++) {
        switch (a[i]) {
            case '--old-ref': o.oldRef = a[++i]; break;
            case '--keep':    o.keep = true; break;
            case '--workdir': o.workdir = a[++i]; break;
            case '--mode':    o.mode = a[++i]; break;
            case '--help': case '-h':
                console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]);
                process.exit(0);
                break;
            default: console.error('unknown arg: ' + a[i]); process.exit(64);
        }
    }
    if (!MODES.includes(o.mode)) { console.error('unknown --mode: ' + o.mode + ' (' + MODES.join(', ') + ')'); process.exit(64); }
    return o;
}

// --- modes ------------------------------------------------------------------

// A pre-gate OLD must equal OFF. A near ref already runs the gated code, so
// OLD must equal ON and OFF becomes the control (see NEAR-REF MODE above).
const MODES = ['auto', 'pre-gate', 'near-ref'];

// Pick the mode from the gate report the OLD side's own ProtocolChanges gave,
// unless one is forced.
function chooseMode(oldGate, forced = 'auto') {
    if (!MODES.includes(forced)) throw new Error('unknown mode: ' + forced);
    if (forced !== 'auto') return forced;
    return oldGate && oldGate.registered ? 'near-ref' : 'pre-gate';
}

// Name the side OLD must equal, the side that must differ from OLD, and the
// labels each mode prints. The pre-gate labels are the ones this tool always printed.
function selectPairing(mode) {
    if (mode === 'near-ref') return {
        mode, baseline: 'ON', control: 'OFF',
        sideLabels: { OFF: 'HEAD, flag UNARMED (control)', ON: 'HEAD, flag genesis-active' },
        summary: 'near-ref (OLD already registers ' + GATE + '): OLD is paired with ON, OFF is the control',
        a7Title: 'A7: OLD vs HEAD-with-the-flag-genesis-active',
        controlTitle: 'N2 negative control: the SAME comparator against the flag UNARMED',
        controlName: 'the flag UNARMED',
        controlMoves: 'unarming the gate moves committed state (so a pass above is not vacuous)',
    };
    return {
        mode: 'pre-gate', baseline: 'OFF', control: 'ON',
        sideLabels: { OFF: 'HEAD, flag UNARMED', ON: 'HEAD, flag genesis-active (control)' },
        summary: 'pre-gate (OLD predates ' + GATE + '): OLD is paired with OFF, ON is the control',
        a7Title: 'A7: OLD vs HEAD-with-the-flag-unarmed',
        controlTitle: 'N2 negative control: the SAME comparator against the flag ON',
        controlName: 'the flag ON',
        controlMoves: 'flipping the gate ON moves committed state (so a pass above is not vacuous)',
    };
}

// Return the N1 checks for `mode`. A near ref must register the gate at the
// regtest instant ON does, or OLD-equals-ON is not the comparison being made.
function gateStateChecks(reports, mode) {
    const { OLD, OFF, ON } = reports;
    const oldCheck = mode === 'near-ref'
        ? { ok: OLD.gate.registered === true && OLD.gate.regtest_time === ON.gate.regtest_time,
            label: 'OLD already registers ' + GATE + ' at the regtest instant ON does (near-ref)',
            detail: 'OLD=' + JSON.stringify(OLD.gate) + ' ON=' + JSON.stringify(ON.gate) }
        : { ok: OLD.gate.registered === false, label: 'OLD does not know ' + GATE + ' at all',
            detail: OLD.gate.registered ? 'the old ref already registers the flag; --old-ref is wrong' : '' };
    return [
        oldCheck,
        { ok: OFF.gate.registered === true && OFF.gate.regtest_time === UNARMED && OFF.gate.mainnet_time === UNARMED,
          label: 'OFF registers ' + GATE + ' at the UNARMED sentinel on every network', detail: JSON.stringify(OFF.gate) },
        { ok: ON.gate.registered === true && ON.gate.regtest_time === 0,
          label: 'ON registers ' + GATE + ' genesis-active on regtest (as shipped)', detail: JSON.stringify(ON.gate) },
        { ok: OLD.blocks === OFF.blocks && OFF.blocks === ON.blocks,
          label: 'all three sides processed the same block count',
          detail: 'OLD=' + OLD.blocks + ' OFF=' + OFF.blocks + ' ON=' + ON.blocks },
    ];
}

// Split the OLD witness checks into those graded in `mode` and those skipped.
function partitionWitnessChecks(mode, checks) {
    if (mode !== 'near-ref') return { live: checks, skipped: [] };
    return { live: checks.filter(c => !c.preGateOnly), skipped: checks.filter(c => c.preGateOnly) };
}

// --- corpus -----------------------------------------------------------------
//
// The addresses the integration tier already uses. They are REAL base58check testnet
// P2PKH addresses and have to be: utility.isCryptoAddress base58check-decodes and
// checks the version byte against the coin bundle, so an invented 34-character string
// is rejected wherever an address is validated (ORACLE_ADDRESS is one such field).
const A1 = 'mq7tVfobimRUPxPNnyd5mKn11SVmTiLxtu';   // issuer / dispenser owner, funded with gas
const A2 = 'n4nbVcRRR5sEHyp2VYuLUvCyDmQmBoonoK';   // counterparty, funded with gas
const A3 = 'mvuKWKvgzrkxh8QgNZ91vMBZUKN5BFYmo3';   // dispenser payment collector (TWO dispensers)
const A4 = 'mwGujTXFXMLN2YXqo4mQK4DcKy31DUcwoi';   // deliberately holds NO gas (aggregate gas pre-check)
const A5 = 'mzBc4XEFSdzCDcTxAgf6EZXgsZWpztRhef';   // second collector (get_amount attribution)
const ORACLE_A = 'mqmJDcs5nXFHrj9q7a2G5sBVmjcQTDdUZp';  // PRICE v1 oracle the paid output goes to
const ORACLE_B = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';  // a SECOND oracle, deliberately never paid

const T0    = 1700000000;
const STEP  = 60;    // tight spacing: keeps every block inside one oracle price's staleness window
const GAS_B = 99;    // gas preamble block (seedGas convention: first block - 1)

const PARENT = 'PARENT';   // the parent tick the 50 children hang off
const DTOK   = 'DTOK';     // dispenser GIVE tick
const BETA   = 'BETA';     // dispenser GET tick

// Dispenser expiration, far enough out that processExpirations never closes one of
// these inside the corpus's ~17 minutes of block time.
const FAR = T0 + 86400 * 30;

// A Mode B (oracle-priced) DISPENSER open, the ONE shape that reaches
// utility.validateOracleFee. Mode B is what ORACLE_ADDRESS being set means: the oracle
// operator prices the token in FIAT_CODE and is paid a usage fee up front, so FIAT_CODE
// is required and FIAT_AMOUNT must stay empty (dispenser.js ~171-179).
// GET_ADDRESS is the SOURCE itself, which is always permitted (owner self-opening) and
// so keeps the third-party ADDRESS opt-in of shape 8 out of this shape entirely.
// DISPENSER|0|GIVE_COIN|GIVE_TICK|GIVE_AMOUNT|GIVE_OWNERSHIP|GIVE_ESCROW|GET_COIN|GET_TICK|
//            GET_AMOUNT|GET_ADDRESS|FIAT_CODE|FIAT_AMOUNT|ORACLE_ADDRESS|EXPIRATION|
//            ALLOW_LIST|BLOCK_LIST|MEMO
const MODE_B_ESCROW = '50';
function modeBDispenser(oracle) {
    return `DISPENSER|0|BTC|${DTOK}|1||${MODE_B_ESCROW}|BTC||0|${A1}|USD||${oracle}|${FAR}|||`;
}

function batchOf(commands) { return 'BATCH|0|' + commands.join(';'); }

function corpus() {
    const t = n => T0 + (n - 100) * STEP;
    const blocks = [];

    // 100: the three ticks. PARENT is the namespace the children need; DTOK/BETA
    // are the dispenser pair (token-for-token, so no native coin is involved).
    blocks.push({ block: 100, time: t(100), txs: [
        { source: A1, data: `ISSUE|0|${PARENT}|1000000|100000|0|batch parent` },
        { source: A1, data: `ISSUE|0|${DTOK}|1000000|100000|0|dispenser give` },
        { source: A2, data: `ISSUE|0|${BETA}|1000000|100000|0|dispenser get` },
    ] });

    // 101: supply.
    blocks.push({ block: 101, time: t(101), txs: [
        { source: A1, data: `MINT|0|${PARENT}|100000` },
        { source: A1, data: `MINT|0|${DTOK}|100000` },
        { source: A2, data: `MINT|0|${BETA}|100000` },
    ] });

    // 102: SHAPE 1 - one undotted parent plus 50 dotted children in ONE BATCH.
    // Below the flag all 51 count as ISSUE against actionLimits.ISSUE = 1, so the
    // whole batch is one invalid record. Above it, 50 are exempt and all 51 land.
    {
        const cmds = [`ISSUE|0|${PARENT}|1000000|100000|0|reissue parent`];
        for (let i = 1; i <= 50; i++) cmds.push(`ISSUE|0|${PARENT}.${i}|1000|100|0|child ${i}`);
        blocks.push({ block: 102, time: t(102), txs: [{ source: A1, data: batchOf(cmds) }] });
    }

    // 103: SHAPE 2 - 251 commands. Below the flag there is no cap and all 251 run;
    // above it the batch is one `invalid: COMMAND (limit)` record.
    {
        const cmds = [];
        for (let i = 0; i < 251; i++) cmds.push(`SEND|0|${PARENT}|1|${A2}`);
        blocks.push({ block: 103, time: t(103), txs: [{ source: A1, data: batchOf(cmds) }] });
    }

    // 104: SHAPE 3 - exactly 250 commands. The cap is NOT tripped, so this one must
    // behave identically on ALL THREE sides; it is what keeps the negative control
    // honest about being targeted rather than a blanket difference.
    {
        const cmds = [];
        for (let i = 0; i < 250; i++) cmds.push(`SEND|0|${PARENT}|1|${A2}`);
        blocks.push({ block: 104, time: t(104), txs: [{ source: A1, data: batchOf(cmds) }] });
    }

    // 105: SHAPE 4 - two undotted ISSUEs. The pre-existing per-action limit rejects
    // this above AND below the flag: another all-three-sides-agree control.
    blocks.push({ block: 105, time: t(105), txs: [{ source: A1, data: batchOf([
        'ISSUE|0|UNDOT1|1000|100|0|a', 'ISSUE|0|UNDOT2|1000|100|0|b',
    ]) }] });

    // 106: SHAPE 5 - the caret-dot escape. `^<id>.<n>` passes every guard
    // below the flag because the caret-id check is isNumeric over the tail; above it
    // issue.js rejects it as `invalid: TICK (caret dot)`. The id must reference a tick
    // A1 OWNS or the ISSUE dies on the ownership guard before the escape is reached:
    // index_tickers assigns 1=XCHAIN (gas preamble) and 2=PARENT (block 100), densely
    // and deterministically, so ^2 is PARENT. The witness below pins the verdict, so a
    // corpus change that moved the id would fail loudly rather than silently stop
    // testing the escape.
    blocks.push({ block: 106, time: t(106), txs: [
        { source: A1, data: 'ISSUE|0|^2.5|1000|100|0|caret dot' },
    ] });

    // 107: SHAPE 6 - a dotted ISSUE whose parent does not exist. Invalid on every
    // side, but below the flag getTokenInfo still INTERNS the unseen names into
    // index_tickers for free; above it the intern is suppressed. The
    // verdict is identical and the SIDE EFFECT is not, which is precisely the class
    // of leak a verdict-only comparison would miss.
    blocks.push({ block: 107, time: t(107), txs: [
        { source: A1, data: 'ISSUE|0|NOPARENT.7|1000|100|0|orphan child' },
    ] });

    // 108: SHAPE 7 - a single-ISSUE BATCH from an address holding no gas at all.
    // Below the flag the batch is valid and its one sub-command fails for funds;
    // above it the aggregate pre-check collapses it to `invalid: GAS (insufficient)`
    // and no sub-command runs (so the tick is never interned either).
    blocks.push({ block: 108, time: t(108), txs: [
        { source: A4, data: batchOf(['ISSUE|0|BROKE|1000|100|0|no gas']) },
    ] });

    // 109: SHAPE 8 setup - TWO dispensers behind ONE paid address (A3). Anyone may
    // open a second dispenser at an address they control, so this is the ordinary
    // -path one-payment-N-settlements shape, reachable with no batch at all.
    // Field layout as in modeBDispenser above (GIVE_OWNERSHIP sits between GIVE_AMOUNT
    // and GIVE_ESCROW); these two are Mode A, so FIAT_CODE and ORACLE_ADDRESS stay empty.
    // The collectors must first opt in to third-party dispensers (ADDRESS option 2) or
    // both dispensers die on `invalid: GET_ADDRESS (dispenser not permitted)`; same
    // in-block ordering the existing scenario 03/13 corpora use.
    blocks.push({ block: 109, time: t(109), txs: [
        { source: A3, data: 'ADDRESS|0|||2|' },
        { source: A5, data: 'ADDRESS|0|||2|' },
        { source: A1, data: `DISPENSER|0|BTC|${DTOK}|10|0|50|BTC|${BETA}|1|${A3}||||${FAR}|||` },
        { source: A1, data: `DISPENSER|0|BTC|${DTOK}|10|0|50|BTC|${BETA}|1|${A3}||||${FAR}|||` },
    ] });

    // 110: SHAPE 8 - one payment, two dispensers. Below the flag each dispenser
    // prices itself against the same untouched amount and both fill; above it the
    // local tally drains the payment and the second sees nothing left.
    blocks.push({ block: 110, time: t(110), txs: [
        { source: A2, destination: A3, data: `SEND|0|${BETA}|1|${A3}` },
    ] });

    // 111: SHAPE 9 setup - a dispenser whose escrow caps it at TWO fills, behind its
    // own collector so the block-110 pair cannot interfere.
    blocks.push({ block: 111, time: t(111), txs: [
        { source: A1, data: `DISPENSER|0|BTC|${DTOK}|10|0|20|BTC|${BETA}|1|${A5}||||${FAR}|||` },
    ] });

    // 112: SHAPE 9 - overpay it. The buyer sends 5 BETA at 1 BETA per fill but only
    // 2 fills of escrow remain, so 3 BETA of the payment buys nothing. Below the
    // flag the dispense row records the WHOLE payment as get_amount; above it, the
    // attributed cost.
    blocks.push({ block: 112, time: t(112), txs: [
        { source: A2, destination: A5, data: `SEND|0|${BETA}|5|${A5}` },
    ] });

    // 113: SHAPE 10 - the one-fee-for-N batch, the per-output fee tally's headline invariant, on the NATIVE
    // fee lane. The transaction's only output pays FEE_DESTINATION, which is what flips
    // detectFeePaymentMode to 'native', and it carries exactly ONE ORDER's worth of fee.
    // Below the flag nothing decrements TX_OUTPUTS between sub-commands, so all three
    // ORDERs judge the same untouched output and all three are valid: one command's fee
    // paid for N. Above it the ledger drains at expectedNative and the second and third
    // see an exhausted pool.
    // ORDER|0|GIVE_COIN|GIVE_TICK|GIVE_AMOUNT|GIVE_ESCROW|GET_COIN|GET_TICK|GET_AMOUNT|GET_ESCROW|DESTINATION|EXPIRATION|...
    {
        const order = `ORDER|0|BTC|${PARENT}|10|0|BTC|${BETA}|20|0|${A1}|${ORDER_EXP}|||`;
        blocks.push({ block: 113, time: t(113), txs: [
            { source: A1, destination: FEE_DEST, amount: ONE_ORDER_FEE, data: batchOf([order, order, order]) },
        ] });
        // 114: the other half of the same invariant - N commands' worth yields N valid,
        // identically on both sides. It is the control that stops shape 10 from passing
        // for the trivial reason that the native lane rejects everything.
        blocks.push({ block: 114, time: t(114), txs: [
            { source: A1, destination: FEE_DEST, amount: THREE_ORDER_FEE, data: batchOf([order, order, order]) },
        ] });
    }

    // 115: SHAPE 12 - the oracle-fee half of the per-output fee tally, the site every earlier run of this
    // tool named as unreached. THREE Mode B DISPENSER opens in one BATCH: the first two
    // name ORACLE_A, the third names ORACLE_B. The transaction's single output pays
    // ORACLE_A exactly ONE open's worth of oracle fee and pays ORACLE_B nothing.
    //
    // Below the flag nothing decrements the oracle's output between sub-commands, so
    // both ORACLE_A opens judge the same untouched 0.5 and BOTH are valid: one oracle
    // fee bought two dispensers. Above it the per-address tally drains at expectedFee
    // and the second open sees an exhausted pool.
    //
    // The ORACLE_B command is the string discriminator: it is rejected for a MISSING
    // output on every side, so the flag-ON divergence cannot be read as "the gate just
    // rejects Mode B dispensers".
    {
        const openA = modeBDispenser(ORACLE_A);
        const openB = modeBDispenser(ORACLE_B);
        blocks.push({ block: 115, time: t(115), txs: [
            { source: A1, destination: ORACLE_A, amount: ONE_ORACLE_FEE,
              data: batchOf([openA, openA, openB]) },
        ] });
        // 116: SHAPE 13 - the other half of the same invariant, and the same control
        // shape 11 is for shape 10: TWO opens paying TWO opens' worth must leave BOTH
        // valid on every side. Without it, shape 12 would pass for the trivial reason
        // that the flag rejects the second Mode B open no matter what was paid.
        blocks.push({ block: 116, time: t(116), txs: [
            { source: A1, destination: ORACLE_A, amount: TWO_ORACLE_FEE,
              data: batchOf([openA, openA]) },
        ] });
    }

    return blocks;
}
const LAST_BLOCK = 116;

// BTC regtest FEE_DESTINATION (configs/BTC.js). An output to it is what makes
// detectFeePaymentMode answer 'native' on a chain that otherwise falls back to the
// XCHAIN balance lane, which is how one corpus exercises BOTH fee lanes.
const FEE_DEST = 'mfeesX6rLE6V3WPg9tsbL2fHNS7E4rDAim';
// The ORDERs must actually OWE a fee, or the native lane is never entered and shape 10
// passes for the wrong reason. The unified expiration fee is free for the first
// UNIFIED_EXPIRATION_FEE_FREE_DAYS (90), so a 30-day order costs nothing; 200 days puts
// 110 chargeable days x GAS_SCHEDULE.EXPIRATION_PER_DAY (550) x GAS_PRICE (0.00001)
// = 0.605 XCHAIN on each one. The witness asserts payment_mode 1 so a schedule change
// that silently zeroed this would fail rather than pass vacuously.
const ORDER_EXP = T0 + 86400 * 200;

// One ORDER's native-coin fee, and three of them.
//
// With XCHAIN/USD and BTC/USD both seeded at 1, computeNativeFeeBand's expectedNative
// collapses to the XCHAIN fee itself, so these are just the ORDER's own expiration fee
// (0.605 XCHAIN at ORDER_EXP). Pinned as constants rather than computed
// here because a tool that re-derives the number it is testing agrees with itself; the
// witness assertions check the OBSERVED verdicts, so a schedule change breaks this
// loudly instead of quietly weakening the test.
const ONE_ORDER_FEE   = '0.60500000';
const THREE_ORDER_FEE = '1.81500000';

// The PRICE v1 oracle rows shapes 12/13 price themselves against, and the fee that
// falls out of them. computeOracleFee is
//     oraclePrice * GIVE_ESCROW / coinFiatPrice * feeFraction
// so 1.00 USD per DTOK, 50 DTOK escrowed, BTC/USD seeded at 1 and a 1% oracle fee give
// exactly 0.5 per open - three orders of magnitude above BTC's 546-satoshi dust floor,
// below which validateOracleFee requires no output at all and touches no tally.
// Both oracles get a row: ORACLE_B must fail shape 12 on its MISSING OUTPUT, not on
// "no effective oracle price", or the discriminator that separates the tally's verdict
// from a blanket rejection would not be testing what it claims.
const ORACLE_VALUE    = '1.00000000';   // USD per DTOK
const ORACLE_FEE_RATE = '0.01000000';   // 1% of projected proceeds
const ONE_ORACLE_FEE  = '0.50000000';
const TWO_ORACLE_FEE  = '1.00000000';

// Two finalized oracle rounds, seeded identically on every side. reference_block 0 so
// the (non-time-keyed, BTC-is-the-reference-chain) selection always finds them, and a
// block_timestamp inside the 1800s staleness window of every block that reads them.
const PRICE_ROUNDS = [
    { round: 1, pair: 'BTC/USD',    price: '1.00000000' },
    { round: 2, pair: 'XCHAIN/USD', price: '1.00000000' },
];
async function seedPrices(db) {
    for (const r of PRICE_ROUNDS)
        await db.doQuery(
            'INSERT INTO price_snapshots (round_number, coin_pair, price, reference_block, reference_chain, ' +
            'block_timestamp, validator_count, consensus_round, consensus_proof, status) ' +
            "VALUES (?, ?, ?, 0, 'BTC', ?, 1, 1, '', 'finalized')",
            [r.round, r.pair, r.price, T0]);

    // The two user oracles shapes 12/13 reference. `oracle_prices` is a HUB-MIRRORED
    // table (src/sql/oracle_prices.sql, filled by hub_db_sync): the indexer READS it on
    // the consensus path and never writes it, so publishing PRICE v1 actions in the
    // corpus would land rows in `prices` and leave this table empty. Seeding it is what
    // a hub-connected node actually presents to validateOracleFee, and it is seeded from
    // this ONE code path so all three sides get byte-identical rows.
    //
    // effective_at is T0, before every block in the corpus, so the 24h activation delay
    // is already served when the first block that reads it is processed. action_index is
    // only a tiebreaker within this table; it names no action in the indexer's ledger.
    let oracleActionIndex = 0;
    for (const oracle of [ORACLE_A, ORACLE_B])
        await db.doQuery(
            'INSERT INTO oracle_prices (source_address, source_chain, coin, tick, fiat, value, fee, ' +
            'memo, block_time, effective_at, action_index) ' +
            "VALUES (?, 'BTC', 'BTC', ?, 'USD', ?, ?, '', ?, ?, ?)",
            [oracle, DTOK, ORACLE_VALUE, ORACLE_FEE_RATE, T0, T0, ++oracleActionIndex]);
}

// --- old tree ---------------------------------------------------------------

// Materialize `ref` into a directory with `git archive`: a pure read of the object
// store, so nothing about the shared index, the worktree list or any ref changes.
// node_modules is symlinked from the live repo (the ref's runtime dependencies
// must match HEAD's, verified by harnessParity).
function materializeOldTree(ref, dir) {
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    execSync('git archive ' + JSON.stringify(ref) + ' | tar -x -C ' + JSON.stringify(dir), { cwd: REPO });
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
    return dir;
}

function sha256File(p) {
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// Run one read-only git command in `cwd` and return its stdout.
function runGit(args, cwd) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// Name the parent of the oldest commit that wrote GATE into protocol_changes.js.
// Returns null when history cannot answer, such as a shallow clone.
function deriveOldRef(repo, git = runGit) {
    let intro;
    try {
        const out = git(['log', '--reverse', '--format=%H', '-S', GATE, '--', 'src/protocol_changes.js'], repo);
        intro = out.split('\n').map(s => s.trim()).filter(Boolean)[0];
    } catch (e) { return null; }
    if (!intro) return null;
    try { return git(['rev-parse', '--verify', '--quiet', intro + '^'], repo).trim() || null; }
    catch (e) { return null; }
}

// List the test scaffolding copied from the working tree onto the old tree.
const HARNESS_OVERLAY = [
    'test/integration/setup/indexer-launcher.js',
    'test/integration/setup/db-connection.js',
    'test/integration/setup/equivalence.js',
    'test/integration/setup/decoder-seeder.js',
];

// Read package.json's runtime dependencies from `root`, or null when it is absent.
function runtimeDependencies(root) {
    const p = path.join(root, 'package.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8')).dependencies || {};
}

// List the dependency names whose declared version differs between two maps.
function movedDependencies(a, b) {
    const names = Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).sort();
    return names.filter(n => a[n] !== b[n]).map(n => n + ' ' + (b[n] || 'absent') + ' -> ' + (a[n] || 'absent'));
}

// List the relative requires of the overlaid harness that do not resolve in `oldRoot`.
function unresolvedHarnessRequires(oldRoot) {
    const missing = [];
    for (const rel of HARNESS_OVERLAY) {
        const file = path.join(oldRoot, rel);
        if (!fs.existsSync(file)) continue;
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
            try { require.resolve(path.resolve(path.dirname(file), m[1])); }
            catch (e) { missing.push(rel + ' -> ' + m[1]); }
        }
    }
    return missing;
}

// Overlay the harness onto `oldRoot` and compare runtime dependencies.
// Returns one { ok, label, detail } per check; an identical file overlays as a no-op.
function harnessParity(repo, oldRoot) {
    const results = [];
    for (const rel of HARNESS_OVERLAY) {
        const a = path.join(repo, rel), b = path.join(oldRoot, rel);
        if (!fs.existsSync(a)) {
            results.push({ ok: false, label: 'harness file present to overlay: ' + rel, detail: 'missing from the working tree' });
            continue;
        }
        fs.mkdirSync(path.dirname(b), { recursive: true });
        fs.copyFileSync(a, b);
        const same = sha256File(a) === sha256File(b);
        results.push({ ok: same, label: 'harness overlaid onto the old tree: ' + rel,
            detail: same ? '' : 'copy did not take; the two sides would run different harnesses' });
    }
    const unresolved = unresolvedHarnessRequires(oldRoot);
    results.push({ ok: unresolved.length === 0, label: 'overlaid harness resolves its relative requires in the old tree',
        detail: unresolved.length ? 'the old src lacks modules the harness loads: ' + unresolved.join(', ') : '' });
    const head = runtimeDependencies(repo), old = runtimeDependencies(oldRoot);
    if (!head || !old) {
        results.push({ ok: false, label: 'package.json present in both trees',
            detail: 'missing from the ' + (head ? 'old tree' : 'working tree') });
        return results;
    }
    const moved = movedDependencies(head, old);
    results.push({ ok: moved.length === 0, label: 'runtime dependencies identical in both trees: package.json',
        detail: moved.length ? 'the old src would run on node_modules it was never installed against: ' + moved.join(', ') : '' });
    return results;
}

// --- db ---------------------------------------------------------------------

function dbParams() {
    const envVars = {};
    const envPath = path.join(REPO, '.env');
    if (fs.existsSync(envPath))
        for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
            const m = line.match(/^\s*([\w]+)\s*=\s*(.*)$/);
            if (m) envVars[m[1]] = m[2].trim();
        }
    return {
        host: process.env.TEST_DB_HOST || envVars.INDEXER_DB_HOST || '127.0.0.1',
        port: parseInt(process.env.TEST_DB_PORT || envVars.INDEXER_DB_PORT || '3306'),
        user: process.env.TEST_DB_USER || envVars.INDEXER_DB_USER || 'root',
        pass: process.env.TEST_DB_PASS || envVars.INDEXER_DB_PASS || '',
    };
}

async function connect(p, database) {
    const mariadb = require('mariadb');
    return mariadb.createConnection({
        host: p.host, port: p.port, user: p.user, password: p.pass,
        database, insertIdAsNumber: true, multipleStatements: true, connectTimeout: 10000,
    });
}

function queryFnFor(conn) { return (sql, args) => conn.query(sql, args); }

// --- comparison -------------------------------------------------------------

// Table-level diff over the SAME canonical snapshots assertCapturedStatesEqual
// consumes, so a difference this reports is a difference that comparator fails on.
function diffStates(stateA, stateB) {
    const tables = Array.from(new Set(Object.keys(stateA).concat(Object.keys(stateB)))).sort();
    const out = [];
    for (const t of tables) {
        const a = stateA[t] || [], b = stateB[t] || [];
        if (a.length === b.length && a.every((r, i) => r === b[i])) continue;
        const setA = new Set(a), setB = new Set(b);
        out.push({ table: t, aRows: a.length, bRows: b.length,
                   onlyA: a.filter(r => !setB.has(r)).length,
                   onlyB: b.filter(r => !setA.has(r)).length });
    }
    return out;
}

// --- witnesses --------------------------------------------------------------

async function batchVerdicts(q) {
    const rows = await q(
        'SELECT b.action_index, s.status FROM batches b ' +
        'LEFT JOIN index_statuses s ON s.id = b.status_id ORDER BY b.action_index');
    return rows.map(r => String(r.status));
}
async function tickExists(q, tick) {
    const rows = await q('SELECT id FROM index_tickers WHERE tick = ?', [tick]);
    return rows.length > 0;
}
// ISSUE verdicts in one block, addressed by BLOCK rather than by TICK: a caret-form
// ISSUE can land with a NULL tick_id (a known defect), so a tick join
// would silently return nothing and read as "no such issue".
async function issueStatusAtBlock(q, blockIndex) {
    const rows = await q(
        'SELECT s.status FROM issues i ' +
        'JOIN actions a ON a.action_index = i.action_index ' +
        'LEFT JOIN index_statuses s ON s.id = i.status_id ' +
        'WHERE a.block_index = ? ORDER BY i.action_index', [blockIndex]);
    return rows.map(r => String(r.status));
}
// Every dispense, tagged with the COLLECTOR address its dispenser sits behind
// (dispensers.get_address_id). dispenses.destination_id is the BUYER, so the
// collector is the only thing that tells shape 8's pair apart from shape 9.
async function dispenseRows(q) {
    const rows = await q(
        'SELECT d.action_index, d.dispenser_action_index, d.give_amount, d.get_amount, ' +
        '       ab.address AS buyer, ac.address AS collector, s.status ' +
        'FROM dispenses d ' +
        'LEFT JOIN dispensers      p  ON p.action_index = d.dispenser_action_index ' +
        'LEFT JOIN index_addresses ab ON ab.id = d.destination_id ' +
        'LEFT JOIN index_addresses ac ON ac.id = p.get_address_id ' +
        'LEFT JOIN index_statuses  s  ON s.id = d.status_id ORDER BY d.action_index');
    return rows.map(r => ({
        action_index: String(r.action_index),
        dispenser: String(r.dispenser_action_index),
        give: String(r.give_amount), get: String(r.get_amount),
        buyer: r.buyer === null ? null : String(r.buyer),
        collector: r.collector === null ? null : String(r.collector),
        status: String(r.status),
    }));
}
// ORDER verdicts in one block, with the native fee each one was actually charged.
async function orderRowsAtBlock(q, blockIndex) {
    const rows = await q(
        'SELECT o.action_index, s.status, f.native_coin_amount, f.payment_mode ' +
        'FROM orders o ' +
        'JOIN actions a ON a.action_index = o.action_index ' +
        'LEFT JOIN index_statuses s ON s.id = o.status_id ' +
        'LEFT JOIN fees f ON f.action_index = o.action_index ' +
        'WHERE a.block_index = ? ORDER BY o.action_index', [blockIndex]);
    return rows.map(r => ({ status: String(r.status),
                            native: r.native_coin_amount === null ? null : String(r.native_coin_amount),
                            mode: r.payment_mode === null || r.payment_mode === undefined ? null : Number(r.payment_mode) }));
}

// Mode B DISPENSER verdicts in one block, tagged with the oracle each one named.
// Addressed by BLOCK and ordered by action_index, so a sub-command that was rejected
// (and therefore escrowed nothing and moved no balance) is still counted in position:
// createDispenser records the invalid attempt, which is the only reason the
// one-fee-two-opens divergence is visible in a table at all.
async function oracleDispensersAtBlock(q, blockIndex) {
    const rows = await q(
        'SELECT d.action_index, s.status, ao.address AS oracle ' +
        'FROM dispensers d ' +
        'JOIN actions a ON a.action_index = d.action_index ' +
        'LEFT JOIN index_addresses ao ON ao.id = d.oracle_address_id ' +
        'LEFT JOIN index_statuses  s  ON s.id = d.status_id ' +
        'WHERE a.block_index = ? ORDER BY d.action_index', [blockIndex]);
    return rows.map(r => ({ status: String(r.status),
                            oracle: r.oracle === null ? null : String(r.oracle) }));
}

// Return the N3 checks on the OLD side's witnesses, in run order. preGateOnly
// marks a check that asserts pre-gate behaviour, which a near ref cannot show.
function oldWitnessChecks(w) {
    const v = w.batchVerdicts, pair = w.dispensesAt(A3), over = w.dispensesAt(A5), one = w.oracleOneFee;
    const c = (preGateOnly, ok, label, detail) => ({ preGateOnly, ok, label, detail });
    return [
        c(true, v[0] === 'invalid: ISSUE (limit)',
            'shape 1 (parent + 50 children): OLD rejects the whole batch on the per-action limit', 'got ' + JSON.stringify(v[0])),
        c(true, v[1] === 'valid', 'shape 2 (251 commands): OLD has no cap and runs the batch', 'got ' + JSON.stringify(v[1])),
        c(false, v[2] === 'valid', 'shape 3 (250 commands): OLD runs it', 'got ' + JSON.stringify(v[2])),
        c(false, v[3] === 'invalid: ISSUE (limit)',
            'shape 4 (two undotted ISSUEs): rejected on OLD too (pre-existing rule)', 'got ' + JSON.stringify(v[3])),
        c(true, w.caretDot.length > 0 && !w.caretDot.some(s => s.includes('caret dot')),
            'shape 5 (caret-dot ISSUE): OLD does NOT know the caret-dot rejection', 'got ' + JSON.stringify(w.caretDot)),
        c(true, w.internedOrphan === true, 'shape 6 (parentless dotted ISSUE): OLD interned the tick for free',
            'index_tickers has NOPARENT.7 = ' + w.internedOrphan),
        c(true, v[4] === 'valid', 'shape 7 (gasless single-ISSUE batch): OLD has no aggregate pre-check', 'got ' + JSON.stringify(v[4])),
        c(true, pair.length === 2 && pair.every(d => d.give === '10'),
            'shape 8 (two dispensers, one payment): OLD fills BOTH off the same 1 BETA', JSON.stringify(pair)),
        c(true, over.length === 1 && over[0].get === '5',
            'shape 9 (overpaid dispenser): OLD records the WHOLE payment as get_amount', JSON.stringify(over)),
        c(true, w.ordersOneFee.length === 3 && w.ordersOneFee.every(o => o.status === 'valid'),
            'shape 10 (one ORDER\'s native fee, three ORDERs): OLD validates ALL THREE off one output', JSON.stringify(w.ordersOneFee)),
        c(true, w.ordersOneFee.every(o => o.mode === 1),
            'shape 10 really ran on the NATIVE fee lane (payment_mode 1), not the XCHAIN fallback',
            JSON.stringify(w.ordersOneFee.map(o => o.mode))),
        c(false, w.ordersThreeFee.length === 3 && w.ordersThreeFee.every(o => o.status === 'valid'),
            'shape 11 (three ORDERs\' worth): all three valid on OLD (the not-everything-rejects control)', JSON.stringify(w.ordersThreeFee)),
        c(true, one.length === 3 && one[0].status === 'valid' && one[1].status === 'valid',
            'shape 12 (one oracle fee, two opens on that oracle): OLD validates BOTH off one output', JSON.stringify(one)),
        c(false, one.length === 3 && one[2].oracle === ORACLE_B &&
                 one[2].status === 'invalid: ORACLE_ADDRESS (missing oracle fee output)',
            'shape 12: the UNPAID oracle\'s open is rejected for a missing output, on OLD too', JSON.stringify(one[2])),
        c(false, w.oracleTwoFee.length === 2 && w.oracleTwoFee.every(d => d.status === 'valid'),
            'shape 13 (two opens\' worth): both valid on OLD (the not-everything-rejects control)', JSON.stringify(w.oracleTwoFee)),
    ];
}

async function countRows(q, table) {
    const rows = await q('SELECT COUNT(*) AS n FROM `' + table + '`');
    return Number(rows[0].n);
}

// --- main -------------------------------------------------------------------

async function main() {
    const opts = parseArgs();
    const p    = dbParams();
    const NS   = process.env.TEST_DB_NS || 'xchain_test_a7';
    const DB   = { dec: NS + '_dec', OLD: NS + '_old', OFF: NS + '_off', ON: NS + '_on' };
    if (!opts.oldRef) opts.oldRef = deriveOldRef(REPO);
    if (!opts.oldRef) {
        console.error('cannot derive the old ref: no commit in reach introduces ' + GATE +
            ' to src/protocol_changes.js (shallow clone?); pass --old-ref');
        process.exit(2);
    }

    console.log('# A7 below-the-flag replay equivalence for ' + GATE);
    console.log('# old ref: ' + opts.oldRef + '   HEAD: ' + execSync('git rev-parse --short HEAD', { cwd: REPO }).toString().trim());
    console.log('# db: ' + p.user + '@' + p.host + ':' + p.port + '  schemas ' + Object.values(DB).join(', '));

    // ---- old tree ---------------------------------------------------------
    section('N4 harness parity and the old tree');
    const workdir = opts.workdir || path.join(os.tmpdir(), 'xchain-a7-oldtree');
    let oldRoot;
    try {
        oldRoot = materializeOldTree(opts.oldRef, workdir);
    } catch (e) {
        console.error('cannot materialize ' + opts.oldRef + ': ' + e.message);
        process.exit(2);
    }
    info('old tree at ' + oldRoot);

    // The two sides may differ ONLY in src. Asserting the harness happened to be
    // identical made that invariant hostage to the harness never being fixed: when
    // indexer-launcher.js gained production's output-fanout collapse (spec row 49),
    // this check went red on a CORRECT change and the tool refused to run at all.
    //
    // So the test scaffolding is now OVERLAID from the working tree onto the old
    // tree rather than compared to it. That makes "one harness, two src trees" true
    // by construction instead of true by luck, which is the property the comparison
    // actually needs. It is also what lets the old side benefit from a harness FIX:
    // replaying old product code through a harness that mis-modelled execution count
    // would have measured the harness, not the code.
    //
    // Only pure test scaffolding is overlaid. The runtime dependencies stay a
    // comparison, because the old tree borrows HEAD's node_modules and a mismatch
    // there would hand its src a dependency set it was never installed against.
    let harnessOk = true;
    for (const r of harnessParity(REPO, oldRoot)) harnessOk = check(r.ok, r.label, r.detail) && harnessOk;
    if (!harnessOk) { console.log('\nFAILED: harness parity'); process.exit(1); }

    // The src files that DID move: report them, so the reader knows what surface
    // the comparison is actually about.
    const movedSrc = execSync('git diff --name-only ' + JSON.stringify(opts.oldRef) + ' HEAD -- src/', { cwd: REPO })
        .toString().trim().split('\n').filter(Boolean);
    info('src files changed across the range under test: ' + movedSrc.join(', '));

    // ---- databases and corpus --------------------------------------------
    section('corpus');
    const admin = await connect(p, undefined);
    for (const name of Object.values(DB)) {
        await admin.query('DROP DATABASE IF EXISTS `' + name + '`');
        await admin.query('CREATE DATABASE `' + name + '`');
    }
    await admin.end();

    // The decoder schema loader and the seeders are the integration tier's own, so
    // the corpus is shaped exactly like the data a real decoder hands the indexer.
    process.env.TEST_DB_HOST = p.host;
    process.env.TEST_DB_PORT = String(p.port);
    process.env.TEST_DB_USER = p.user;
    process.env.TEST_DB_PASS = p.pass;
    process.env.TEST_DECODER_DB = DB.dec;
    process.env.INDEXER_COIN    = 'BTC';
    process.env.INDEXER_NETWORK = 'regtest';

    const dbc     = require(path.join(REPO, 'test/integration/setup/db-connection.js'));
    const Seeder  = require(path.join(REPO, 'test/integration/setup/decoder-seeder.js'));
    const { seedGas } = require(path.join(REPO, 'test/integration/setup/gas-seeder.js'));
    await dbc.createDecoderSchema();

    const seeder = new Seeder(dbc.decoderQuery);
    // A4 is deliberately absent from the gas preamble: shape 7 needs a source that
    // provably cannot pay for an issuance.
    await seedGas(seeder, { blockIndex: GAS_B, blockTime: T0 - STEP, addresses: [A1, A2, A3, A5], amount: '1000' });
    const blocks = corpus();
    for (const b of blocks) await seeder.seedBlock(b.block, b.time, b.txs);
    info('seeded ' + (blocks.length + 1) + ' decoder blocks (' + GAS_B + '..' + LAST_BLOCK + '), ' +
         blocks.reduce((n, b) => n + b.txs.length, 0) + ' transactions + gas preamble');

    // ---- run the three sides ---------------------------------------------
    section('sides');
    const sides = [
        { key: 'OLD', root: oldRoot, gate: 'natural', db: DB.OLD },
        { key: 'OFF', root: REPO,    gate: 'off',     db: DB.OFF },
        { key: 'ON',  root: REPO,    gate: 'natural', db: DB.ON },
    ];
    const reports = {};
    let pairing = null;
    for (const s of sides) {
        const env = Object.assign({}, process.env, {
            A7_SIDE_ROOT: s.root, A7_SIDE_GATE: s.gate,
            TEST_INDEXER_DB: s.db, TEST_DECODER_DB: DB.dec,
            INDEXER_COIN: 'BTC', INDEXER_NETWORK: 'regtest',
        });
        const r = spawnSync(process.execPath, [__filename, '--side'], { env, encoding: 'utf8', maxBuffer: 1024 * 1024 * 256 });
        const line = String(r.stdout || '').split('\n').find(l => l.startsWith(SIDE_MARK));
        if (r.status !== 0 || !line) {
            console.error('side ' + s.key + ' failed (exit ' + r.status + ')');
            console.error(String(r.stderr || '').split('\n').slice(-25).join('\n'));
            console.error(String(r.stdout || '').split('\n').slice(-15).join('\n'));
            process.exit(1);
        }
        reports[s.key] = JSON.parse(line.slice(SIDE_MARK.length));
        // The mode is chosen from OLD's own runtime gate report, so it follows the
        // code that actually ran; OLD runs first, so OFF and ON are labelled by it.
        if (!pairing) pairing = selectPairing(chooseMode(reports.OLD.gate, opts.mode));
        const label = s.key === 'OLD' ? 'OLD (' + opts.oldRef + ')' : pairing.sideLabels[s.key];
        info(s.key.padEnd(3) + ' ' + label.padEnd(42) + reports[s.key].blocks + ' blocks in ' +
             (reports[s.key].ms / 1000).toFixed(1) + 's');
    }

    // ---- mode: which side OLD must equal ----------------------------------
    console.log('\n# mode: ' + pairing.summary + (opts.mode === 'auto' ? '' : ' (forced by --mode)'));

    // ---- N1: the gate really was where we said it was ---------------------
    section('N1 gate state proven per side');
    for (const r of gateStateChecks(reports, pairing.mode)) check(r.ok, r.label, r.detail);

    // ---- witnesses on the OLD side ---------------------------------------
    section('N3 witnesses: what the OLD code actually did with the corpus');
    const conns = {};
    for (const k of ['OLD', 'OFF', 'ON']) conns[k] = await connect(p, DB[k]);
    const q = { OLD: queryFnFor(conns.OLD), OFF: queryFnFor(conns.OFF), ON: queryFnFor(conns.ON) };

    const w = { OLD: await witnesses(q.OLD), ON: await witnesses(q.ON) };
    if (pairing.control === 'OFF') w.OFF = await witnesses(q.OFF);
    const wOld = w.OLD;
    printWitnesses('OLD', wOld);
    printWitnesses('ON ', w.ON);
    if (w.OFF) printWitnesses('OFF', w.OFF);

    // The checks a near ref skips are printed in their place, so the skip is visible.
    const why = 'skipped: asserts pre-gate behaviour, and OLD already carries ' + GATE + ' (near-ref)';
    const oldChecks = oldWitnessChecks(wOld), { skipped } = partitionWitnessChecks(pairing.mode, oldChecks);
    for (const c of oldChecks) {
        if (skipped.includes(c)) skip(c.label, why);
        else check(c.ok, c.label, c.detail);
    }

    // ---- THE A7 ASSERTION -------------------------------------------------
    section(pairing.a7Title);
    const eq = require(path.join(REPO, 'test/integration/setup/equivalence.js'));
    const states = {}, chains = {};
    for (const k of ['OLD', 'OFF', 'ON']) states[k] = await eq.captureDbState(q[k], { mode: 'strict' });
    for (const k of ['OLD', 'OFF', 'ON']) chains[k] = await eq.readHashChain(q[k]);
    assertEquivalence(eq, pairing, states, chains, w);

    // ---- N2: the harness detects a divergence -----------------------------
    section(pairing.controlTitle);
    assertControlDiverges(eq, pairing, states, chains);
    assertTallyReach(pairing, w);
    printCoverage(pairing);

    for (const k of ['OLD', 'OFF', 'ON']) { try { await conns[k].end(); } catch (e) {} }
    try { await dbc.closeAll(); } catch (e) {}

    if (!opts.keep) {
        const a2 = await connect(p, undefined);
        for (const name of Object.values(DB)) await a2.query('DROP DATABASE IF EXISTS `' + name + '`');
        await a2.end();
        fs.rmSync(workdir, { recursive: true, force: true });
    } else {
        info('kept: schemas ' + Object.values(DB).join(', ') + ' and old tree ' + workdir);
    }

    const held = pairing.mode === 'near-ref'
        ? 'ALL ASSERTIONS HOLD (near-ref: OLD equals ON for the surfaces listed above; ' + skips + ' pre-gate check(s) skipped)'
        : 'ALL ASSERTIONS HOLD (A7 evidence for the surfaces listed above)';
    console.log(failures ? '\nFAILED: ' + failures + ' assertion(s)' : '\n' + held);
    process.exit(failures ? 1 : 0);
}

// Assert OLD committed exactly what the paired side did: the consensus hash
// chain and every table, plus the batch verdict list on a near ref.
function assertEquivalence(eq, pairing, states, chains, w) {
    const base = pairing.baseline, chainOLD = chains.OLD, near = pairing.mode === 'near-ref';
    let hashOk = true, hashErr = '';
    try { eq.assertHashChainsEqual(chainOLD, chains[base], 'OLD', base); }
    catch (e) { hashOk = false; hashErr = e.message; }
    check(hashOk, 'consensus hash chain identical at all ' + chainOLD.length + ' blocks' + (near ? ' OLD vs ' + base : '') +
                  ' (ledger/actions/contracts + state)',
        hashOk ? 'first block ' + chainOLD[0].block_index + ' ledger=' + String(chainOLD[0].ledger).slice(0, 16) + '...  ' +
                 'last block ' + chainOLD[chainOLD.length - 1].block_index + ' ledger=' +
                 String(chainOLD[chainOLD.length - 1].ledger).slice(0, 16) + '...'
               : hashErr);

    const d = diffStates(states.OLD, states[base]);
    check(d.length === 0, 'every table byte-identical OLD vs ' + base + ' (' + Object.keys(states.OLD).length + ' tables compared, strict mode)',
        d.length === 0
            ? 'row totals: ' + Object.values(states.OLD).reduce((n, r) => n + r.length, 0)
            : JSON.stringify(d, null, 2));
    if (!near) return;

    const a = JSON.stringify(w.OLD.batchVerdicts), b = JSON.stringify(w[base].batchVerdicts);
    check(a === b, 'batch verdict lists identical OLD vs ' + base + ' (' + w.OLD.batchVerdicts.length + ' batches)',
        a === b ? a : 'OLD=' + a + ' ' + base + '=' + b);
}

// Assert the control side differs from OLD in committed state, in the hash
// chain, and in the tables the gate is supposed to move.
function assertControlDiverges(eq, pairing, states, chains) {
    const ctl = pairing.control;
    const d = diffStates(states.OLD, states[ctl]);
    check(d.length > 0, pairing.controlMoves,
        d.length > 0
            ? d.length + ' tables differ: ' + d.map(x => x.table + '(' + x.aRows + '->' + x.bRows + ')').join(', ')
            : ctl + ' matched OLD: the corpus no longer reaches the gated code and the A7 pass above proves NOTHING');

    let hashDiverges = false;
    try { eq.assertHashChainsEqual(chains.OLD, chains[ctl], 'OLD', ctl); }
    catch (e) { hashDiverges = true; }
    check(hashDiverges, 'and it moves the CONSENSUS HASH CHAIN, not just local rows',
        hashDiverges ? 'first divergent block reported by the same assertHashChainsEqual the pass above used'
                     : 'the gate moved rows but not the hash chain, which would mean the comparison above is weaker than it looks');

    // Targeted: the tables the change is SUPPOSED to move must be among them.
    const movedTables = new Set(d.map(x => x.table));
    for (const t of ['batches', 'issues', 'index_tickers', 'dispenses', 'dispensers'])
        check(movedTables.has(t), 'control moves `' + t + '` (the surface this spec changes)',
            movedTables.has(t) ? '' : 'the corpus does not reach the gated code that writes ' + t);
}

// Assert the flag-ON side reaches both fee tallies, and that the shapes the gate
// must not move reach the same verdict on the control side as on OLD.
function assertTallyReach(pairing, w) {
    const wOld = w.OLD, wOn = w.ON, wCtl = w[pairing.control], ctl = pairing.control;
    // The native-fee tally specifically: with the flag ON, one command's worth must
    // fund exactly one command, and three commands' worth must still fund three.
    const onValidOne   = wOn.ordersOneFee.filter(o => o.status === 'valid').length;
    const onValidThree = wOn.ordersThreeFee.filter(o => o.status === 'valid').length;
    check(onValidOne === 1,
        'control reaches R5\'s native-fee tally: one ORDER\'s fee funds exactly ONE ORDER with the flag ON',
        'valid=' + onValidOne + ' of ' + wOn.ordersOneFee.length + ' ' + JSON.stringify(wOn.ordersOneFee));
    check(onValidThree === 3,
        'and three ORDERs\' worth still funds three (the tally drains, it does not just reject)',
        'valid=' + onValidThree + ' of ' + wOn.ordersThreeFee.length);

    // The ORACLE-FEE tally, the site every earlier run of this tool reported as the one
    // it did not reach. The witness is POSITIVE and attributable: the second open on the
    // paid oracle must flip valid -> invalid, and its error string must be the tally's
    // own (`insufficient oracle fee`), which nothing but the per-address pool arithmetic
    // in validateOracleFee produces.
    const onOracleValid  = wOn.oracleOneFee.filter(d => d.status === 'valid').length;
    const onOracleSecond = wOn.oracleOneFee.length > 1 ? wOn.oracleOneFee[1].status : '(no row)';
    check(onOracleValid === 1,
        'control reaches R5b\'s ORACLE-fee tally: one oracle fee funds exactly ONE Mode B open with the flag ON',
        'valid=' + onOracleValid + ' of ' + wOn.oracleOneFee.length + ' ' + JSON.stringify(wOn.oracleOneFee));
    check(onOracleSecond.includes('insufficient oracle fee'),
        'and it fails with the TALLY\'s error string, not the missing-output one (attributable to oracleFeeConsumed)',
        'second open on the paid oracle: ' + JSON.stringify(onOracleSecond));
    check(wCtl.oracleOneFee.length === 3 &&
          wCtl.oracleOneFee[2].status === wOld.oracleOneFee[2].status,
        'and the UNPAID oracle\'s open still reports the MISSING-output verdict, unchanged by the gate',
        'OLD=' + JSON.stringify(wOld.oracleOneFee[2] && wOld.oracleOneFee[2].status) +
        ' ' + ctl + '=' + JSON.stringify(wCtl.oracleOneFee[2] && wCtl.oracleOneFee[2].status));
    check(wOn.oracleTwoFee.length === 2 && wOn.oracleTwoFee.every(d => d.status === 'valid'),
        'and two opens\' worth still funds two (the oracle tally drains, it does not just reject Mode B)',
        JSON.stringify(wOn.oracleTwoFee));

    // And the shapes that must NOT move: shape 3 and shape 4 verdicts.
    check(wCtl.batchVerdicts[2] === wOld.batchVerdicts[2] && wCtl.batchVerdicts[3] === wOld.batchVerdicts[3],
        'control is TARGETED: the exactly-250 batch and the two-undotted batch reach the same verdict with ' + pairing.controlName,
        'OLD=' + JSON.stringify([wOld.batchVerdicts[2], wOld.batchVerdicts[3]]) +
        ' ' + ctl + '=' + JSON.stringify([wCtl.batchVerdicts[2], wCtl.batchVerdicts[3]]));
}

// Print what this run does and does not cover, so a green run is not quoted for more.
function printCoverage(pairing) {
    section('coverage of this run');
    if (pairing.mode === 'near-ref') {
        info('NEAR-REF MODE: OLD already carries ' + GATE + ', so this run proves the range under');
        info('  test commits exactly what OLD committed with the gate ON. It does NOT prove');
        info('  below-the-flag equivalence; that needs an OLD ref cut before the gate existed.');
    }
    info('COVERED, driven on both sides: the batch limit scan (250-command cap, dotted-TICK');
    info('  exemption, error precedence), the caret-dot TICK rejection, the ticker-intern');
    info('  gating, the aggregate gas pre-check, R5\'s native-coin fee ledger on the NATIVE');
    info('  lane, R5b\'s per-ORACLE fee tally in validateOracleFee (Mode B DISPENSER opens');
    info('  against a PRICE v1 oracle), and the ORDINARY non-batch dispense tally in both its');
    info('  shapes (two dispensers behind one paid address, and the get_amount attribution of');
    info('  an overpaid SEND).');
    info('NOT COVERED: COINPAY\'s settlement tally, which is STRUCTURALLY unreachable inside a');
    info('  BATCH today because the decoder never captures a payment output for one (spec row');
    info('  21). It is the only gated site this tool leaves unmeasured, and there is no wire');
    info('  path to measure it on.');
    info('COVERED BUT NOT IN BOTH DIRECTIONS: oracleFeeConsumed is keyed BY ORACLE ADDRESS, and');
    info('  the POSITIVE witness for that keying (one transaction paying two different oracles');
    info('  enough for both) needs a two-output transaction. That is now CONSTRUCTIBLE and');
    info('  simply unbuilt: the launcher applies collapseOutputFanout like XChainIndexer.start');
    info('  and the seeder can emit a full output set (spec row 49). It is no longer blocked.');
    info('  What IS pinned: an unpaid oracle\'s sub-command reports the MISSING-output verdict');
    info('  identically on every side, so the paid oracle\'s exhausted pool is not leaking into');
    info('  it as a blanket rejection.');
}

async function witnesses(qf) {
    const verdicts = await batchVerdicts(qf);
    const disp     = await dispenseRows(qf);
    return {
        batchVerdicts:  verdicts,
        caretDot:       await issueStatusAtBlock(qf, 106),
        internedOrphan: await tickExists(qf, 'NOPARENT.7'),
        internedBroke:  await tickExists(qf, 'BROKE'),
        dispenses:      disp,
        dispensesAt:    (addr) => disp.filter(d => d.collector === addr),
        ordersOneFee:   await orderRowsAtBlock(qf, 113),
        ordersThreeFee: await orderRowsAtBlock(qf, 114),
        oracleOneFee:   await oracleDispensersAtBlock(qf, 115),
        oracleTwoFee:   await oracleDispensersAtBlock(qf, 116),
        counts: {
            actions:       await countRows(qf, 'actions'),
            issues:        await countRows(qf, 'issues'),
            sends:         await countRows(qf, 'sends'),
            index_tickers: await countRows(qf, 'index_tickers'),
            dispenses:     disp.length,
        },
    };
}

function printWitnesses(label, w) {
    info(label + ' batch verdicts: ' + JSON.stringify(w.batchVerdicts));
    info(label + ' caret-dot ISSUE: ' + JSON.stringify(w.caretDot) +
         '   NOPARENT.7 interned: ' + w.internedOrphan + '   BROKE interned: ' + w.internedBroke);
    info(label + ' dispenses: ' + JSON.stringify(w.dispenses));
    info(label + ' native-fee ORDERs  1x fee: ' + JSON.stringify(w.ordersOneFee) +
         '   3x fee: ' + JSON.stringify(w.ordersThreeFee));
    info(label + ' Mode B DISPENSERs  1x oracle fee: ' + JSON.stringify(w.oracleOneFee));
    info(label + ' Mode B DISPENSERs  2x oracle fee: ' + JSON.stringify(w.oracleTwoFee));
    info(label + ' row counts: ' + JSON.stringify(w.counts));
}

if (require.main === module) {
    if (process.argv.includes('--side')) {
        runSide().catch(e => { console.error('SIDE ERROR: ' + (e && e.stack || e)); process.exit(1); });
    } else {
        main().catch(e => { console.error('ERR ' + (e && e.stack || e)); process.exit(1); });
    }
}

module.exports = {
    deriveOldRef, harnessParity, movedDependencies, HARNESS_OVERLAY, GATE,
    parseArgs, chooseMode, selectPairing, gateStateChecks, oldWitnessChecks, partitionWitnessChecks,
    CORPUS_ADDRESSES: { A3, A5, ORACLE_B },
};
