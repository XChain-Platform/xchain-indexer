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
 **********************************************************************
 *
 * Time table part 1 of 5: ADDRESS through VOTE_RESPECTS_SLEEP.
 *
 * One row per protocol change, in registration order, as the argument list of
 * ProtocolChanges.addChange(name, version, mainnet_time, testnet_time,
 * regtest_time, mainnet_block, testnet_block, regtest_block). The rows and the
 * comments beside them moved here verbatim from parseChanges() in
 * src/protocol_changes.js; only the call wrapper became an array literal.
 * core.applyChanges() feeds every part to the class and to the registry in
 * the order the entry module lists them. Data only: nothing here reads the
 * indexer, and the one environment read is a build-time thunk.
 *
 ********************************************************************/

'use strict';

module.exports = [
    // Define `ACTION` commands and activation time/blocks (ALL UPPER case)
    ['ADDRESS',    '0.1.0',0,0,0,0,0,0],
    ['AIRDROP',    '0.1.0',0,0,0,0,0,0],
    ['BATCH',      '0.1.0',0,0,0,0,0,0],
    ['BET',        '0.1.0',0,0,0,0,0,0],
    ['BROADCAST',  '0.1.0',0,0,0,0,0,0],
    ['CALLBACK',   '0.1.0',0,0,0,0,0,0],
    ['DESTROY',    '0.1.0',0,0,0,0,0,0],
    ['DISPENSER',  '0.1.0',0,0,0,0,0,0],
    ['DIVIDEND',   '0.1.0',0,0,0,0,0,0],
    ['DISPENSE',   '0.1.0',0,0,0,0,0,0],
    ['FILE',       '0.1.0',0,0,0,0,0,0],
    ['ISSUE',      '0.1.0',0,0,0,0,0,0],
    ['LINK',       '0.1.0',0,0,0,0,0,0],
    ['LIST',       '0.1.0',0,0,0,0,0,0],
    ['MESSAGE',    '0.1.0',0,0,0,0,0,0],
    ['MINT',       '0.1.0',0,0,0,0,0,0],
    ['ORDER',      '0.1.0',0,0,0,0,0,0],
    ['SEND',       '0.1.0',0,0,0,0,0,0],
    ['SLEEP',      '0.1.0',0,0,0,0,0,0],
    ['SWAP',       '0.1.0',0,0,0,0,0,0],
    ['SWEEP',      '0.1.0',0,0,0,0,0,0],
    ['COINPAY',        '0.1.0',0,0,0,0,0,0],
    ['COINPAY_EXPIRE', '0.1.0',0,0,0,0,0,0],

    // VM actions (all chains). DEPLOY covers inline (v0/v1), chunked-assemble
    // (v2/v3), and the chunk carrier (v4): all gated under this one entry.
    ['DEPLOY',             '0.2.0',0,0,0,0,0,0],
    ['EXECUTE',            '0.2.0',0,0,0,0,0,0],
    ['DEPOSIT',            '0.2.0',0,0,0,0,0,0],
    ['WITHDRAW',           '0.2.0',0,0,0,0,0,0],

    // Inline DEPLOY v0/v1 decodes CODE_ENCODING as hex below this gate and base64
    // at/above it. Use block_TIME because DEPLOY spans BTC, LTC and DOGE, whose
    // heights cannot name one shared cutover. Mainnet joins the 1786060800
    // contract-era cohort and xchain-vm ASYNC_SURFACE_GATE_BLOCK_TIME;
    // testnet/regtest activate at genesis.
    ['DEPLOY_BASE64_CODE', '0.2.0',1786060800,0,0,0,0,0],

    // Staking actions: capability variants (STAKE v1/v2, UNSTAKE v0, DELEGATE v0/v2, COLLECT) are BTC-only;
    // contract variants (STAKE v3, UNSTAKE v1, DELEGATE v1/v3) work on any chain
    ['STAKE',              '0.2.0',0,0,0,0,0,0],
    ['UNSTAKE',            '0.2.0',0,0,0,0,0,0],
    ['DELEGATE',           '0.2.0',0,0,0,0,0,0],
    ['COLLECT',            '0.2.0',0,0,0,0,0,0],
    // SLASH: permissionless capability-stake equivocation slashing (WI-2 bump 2). The
    // verifier only ACCEPTS proofs whose two messages carry the EQUIV header, so slashing
    // is naturally inert until the EQUIV flag-day (no coupling with the SLASH protocol gate).
    ['SLASH',              '0.2.0',0,0,0,0,0,0],

    // PRICE action: validator oracle (v0) and user oracle (v1) pricing
    // Publishable on any chain (DOGE recommended for low fees)
    ['PRICE',              '0.2.0',0,0,0,0,0,0],

    // VOTE action: token-weighted governance polls. Single action with
    // v0=create poll, v1=cast ballot (v2=system finalize is Phase 2).
    // Genesis-active here for regtest/testnet prototyping; mainnet gets a
    // coordinated flag-day timestamp before BTC activation.
    // (See xchain-documentation/protocol/actions/VOTE.md)
    ['VOTE',               '0.2.0',0,0,0,0,0,0],

    // External attestation framework: single ATTEST action with v0=request, v1=response, v2=expire
    // (See xchain-documentation/protocol/actions/ATTEST.md)
    ['ATTEST',             '0.2.0',0,0,0,0,0,0],

    // ANCHOR: DOGE-only on-chain state commitments: v0=checkpoint,
    // v1=checkpoint+match archive, v2=archive continuation
    // (See xchain-documentation/protocol/actions/ANCHOR.md)
    ['ANCHOR',             '0.2.0',0,0,0,0,0,0],

    // Cross-chain contract calls: XCALL v0=request (VM-emission-only; never
    // decoded from the wire), v2=expire (system-synthesized). The relay rows
    // ride the hub mirror; registered for consistency/documentation.
    // (See xchain-documentation/protocol/actions/XCALL.md)
    ['XCALL',              '0.2.0',0,0,0,0,0,0],

    // NODEPROOF: full-node possession-proof verdict (v0; validator-broadcast).
    // Records which validators answered the derived possession challenge, so the
    // verified set earns the full-node oracle-round reward tranche. BTC-only.
    // (See xchain-documentation/protocol/actions/NODEPROOF.md)
    ['NODEPROOF',          '0.2.0',0,0,0,0,0,0],

    // ROLLCALL v0 carries DOGE-published validator liveness for a BTC epoch.
    // This action row is genesis-active; rollcall_activation.ROLLCALL_ACTIVATION
    // is the per-network height gate.
    ['ROLLCALL',           '0.2.0',0,0,0,0,0,0],

    // XBRIDGE v0-v5 covers cross-chain lock, burn and settle. This action row
    // is genesis-active; XCHAIN_BRIDGE_ACTIVATION gates v0-v2 and
    // TOKEN_BRIDGE_ACTIVATION gates v3-v5 by coin and network height.
    ['XBRIDGE',            '0.2.0',0,0,0,0,0,0],

    ['UNIFIED_FEES',   '0.2.0',0,0,0,0,0,0],
    // Inventory row, not an action. Generic legacy admission reads it, so keep it
    // genesis-active for replay; do not add a consumer without a new flag-day.
    ['VM_ACTIONS',     '0.2.0',0,0,0,0,0,0],
    // Cross-chain DEX gate: when enabled, ORDER/SWAP allow GET_COIN != COIN and the
    // xchain-hub federation drives cross-chain matching + mirror-delivered settlement.
    // Genesis-activated (pre-launch).
    ['CROSS_CHAIN_DEX','0.2.0',0,0,0,0,0,0],
    // The SOURCE of a prior valid dispenser create on GET_ADDRESS may open
    // another there without freshness or DISPENSER_PREFERENCE=2. Genesis-active.
    ['DISPENSER_ORIGIN_STANDING','0.2.0',0,0,0,0,0,0],
    // Below this gate FIAT dispensers cannot settle; at/above it both PRICE
    // modes use reverse price matching. Genesis-active because all three
    // mainnets had no dispenser history when the gate was added.
    ['FIAT_DISPENSER_PRICING','0.2.0',0,0,0,0,0,0],
    // Issuance fee activation. Mainnet turns on at the historical block 862633;
    // testnet/regtest charge from block 0 so the fee path is exercisable there.
    // mainnet_block=862633 is a BTC block height used as an 'always-on' activation
    // for LTC and DOGE (both passed this height long ago). This is intentional legacy
    // behaviour. A single cross-chain activation height is chosen from BTC; see
    // xchain-documentation/protocol/CONFIGURATION.md for the rationale.
    ['ISSUANCE_FEE',   '0.1.0',0,0,0,862633,0,0],
    // VM-emitted ISSUE actions are fee-bearing below this gate and fee-exempt
    // at/above it. Use the DEPLOY_BASE64_CODE block-time rationale and cohort;
    // testnet/regtest activate at genesis.
    ['ISSUANCE_FEE_EMISSION_EXEMPT', '0.2.0',1786060800,0,0,0,0,0],

    // VM balance/token readers receive null below this gate and a deterministic
    // SOURCE/contract snapshot at/above it. Use the DEPLOY_BASE64_CODE block-time
    // rationale and cohort; testnet/regtest activate at genesis.
    ['VM_BALANCE_TOKENINFO', '0.2.0',1786060800,0,0,0,0,0],

    // Controller-bound actions settle plainly below this gate. At/above it the
    // shared guard can deny them or attach payout legs, and guard executions join
    // the contract hash. Use the DEPLOY_BASE64_CODE block-time rationale and
    // cohort; testnet/regtest activate at genesis.
    ['CONTROLLER_GUARD', '0.2.0',1786060800,0,0,0,0,0],

    // MINT_ADDRESS_MAX counts credits received by SOURCE below this gate and only
    // mints authored by SOURCE at/above it. Use the DEPLOY_BASE64_CODE block-time
    // rationale and cohort; testnet/regtest activate at genesis.
    ['MINT_SELF_MINTED_ONLY', '0.2.0',1786060800,0,0,0,0,0],

    // Binding polls are permissive below this gate and require QUORUM plus
    // MIN_VOTERS >= 1 at/above it; signaling polls stay permissive. Use the
    // DEPLOY_BASE64_CODE block-time rationale and cohort; testnet/regtest
    // activate at genesis.
    ['VOTE_BINDING_MINIMUMS', '0.2.0',1786060800,0,0,0,0,0],

    // CALLBACK_DELAY_BLOCKS is ignored below this gate. At/above it finalization
    // defers the binding callback to resolved_block + delay. Use the
    // DEPLOY_BASE64_CODE block-time rationale and cohort; testnet/regtest
    // activate at genesis.
    ['VOTE_CALLBACK_TIMELOCK', '0.2.0',1786060800,0,0,0,0,0],

    // Below this gate VOTE ignores SOURCE sleep and v3 accepts malformed
    // DELEGATE_TO. At/above it user VOTEs reject sleeping sources and v3 validates
    // nonblank delegates; system v2 stays exempt. Mainnet uses the contract-era
    // cohort; testnet/regtest activate at genesis.
    ['VOTE_RESPECTS_SLEEP', '0.2.0',1786060800,0,0,0,0,0],
];
