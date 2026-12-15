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
 * XChain Platform - Canonical Coin Definition - Bitcoin (BTC)
 *
 * SINGLE SOURCE OF TRUTH for all Bitcoin-specific facts on the platform.
 * Every service derives its coin config from this file (via coins/index.js
 * getCoinConfig) rather than keeping its own copy. To add a new chain, copy
 * this file, rename it to <COIN>.js, register it in index.js, and tweak the
 * values.
 *
 * This is PURE DATA: no getConfig() switch and no env reads. Network selection
 * and the regtest-only env overrides (genesis pins, FULLNODE cadence,
 * FEE_DESTINATION) are applied by coins/index.js, so the env surface lives in
 * exactly one place and mainnet/testnet carry none of it.
 *
 * Fields are split into three configuration classes. First, consensusSubset()
 * in coins/index.js is the authoritative list of fields content-hashed into
 * CONSENSUS_CONFIG_PIN; those fields must stay byte-identical fleet-wide.
 * Second, genesis pins are excluded from that hash because genesis.js checks
 * GENESIS_LEDGER_HASH and GENESIS_DUMP_HASH separately. Third, identity,
 * display and connection fields, including display-only address roles and
 * chainGenesisHash, are unhashed and may be served live. See the platform plan
 * and genesis.js for the hash-pin rationale.
 *
 ********************************************************************/
module.exports = {

    // ── IDENTITY ────────────────────────────────────────────────────────────
    tick:        'BTC',          // uppercase ticker; the map key used everywhere
    fullName:    'bitcoin',      // hub configs-table coin key + COIN_FULL_NAME
    displayName: 'Bitcoin',      // explorer chain.name
    site:        'https://bitcoin.org',
    decimals:    8,              // native-coin decimal places

    // Default cross-chain attestation depth (hub DEFAULT_CONFIRMATIONS). Operators
    // may override per coin via XCHAIN_CONFIRMATIONS_BTC; this is the factory value.
    confirmations: 6,

    // Block/transaction wire-serialization family, consumed by the decoder (and
    // utxo-tracker) to pick their parse path: 'default' = plain bitcoinjs, 'mweb' =
    // strip Litecoin HogEx/MWEB marker+flag, 'auxpow' = merge-mined header stripped
    // before the tx count. Declared here so onboarding a chain picks its wire shape
    // in one place instead of a hardcoded coin-name list in each consumer. IS part of
    // the consensus subset/hash (folded by consensusSubset() in index.js,
    // pin regenerated 2026-07-28), so changing it is a coordinated one-wave flag-day.
    wireFormat: 'default',

    // Address roles excluded from the consensus subset/hash (display-only; not read
    // by the indexer). Every role NOT listed here is consensus-relevant and folds
    // into the pinned hash. Declared beside the data so a new display-only role is
    // classified where it is added, and a rename moves the classification with it
    // (consensusSubset in index.js derives the exclusion from this list).
    DISPLAY_ONLY_ADDRESS_ROLES: ['EXPLORER'],

    // ── PER-NETWORK PARAMS ──────────────────────────────────────────────────
    networks: {

        mainnet: {
            // bitcoinjs-lib network object + XChain relay overlays. Consumers
            // (decoder/encoder/utxo-tracker) pass this straight to bitcoinjs for
            // address coding, so the byte-prefixes are consensus-critical.
            net: {
                messagePrefix:               '\x18Bitcoin Signed Message:\n',
                bech32:                      'bc',
                bip32:                       { public: 0x0488b21e, private: 0x0488ade4 },
                pubKeyHash:                  0x00,
                scriptHash:                  0x05,
                wif:                         0x80,
                dustThreshold:               546,
                // RELAY POLICY floor, not the consensus one. Bitcoin
                // Core rejects "tx-size-small" below MIN_STANDARD_TX_NONWITNESS_SIZE
                // = 82; the 65 that stood here until 2026-07-31 is the CONSENSUS
                // MIN_TRANSACTION_NON_WITNESS_SIZE guarding the 64-byte-transaction
                // CVE, which no relay ever enforces on its own. At 65 the encoder's
                // reveal floor-pad never fired on Bitcoin, so any P2WSH reveal
                // spending a single data chunk (71 stripped bytes) was rejected by
                // every node and stranded its funding output. Measured live on BTC
                // regtest: 71 rejected, 82 accepted.
                minStandardTxNonWitnessSize: 82,
                singleOpReturnPolicy:        true,
            },
            // Indexing start boundary, and IS part of the consensus subset/hash
            // (folded by consensusSubset() in index.js, pin regenerated
            // 2026-08-06): it decides which block the action history begins at, so
            // changing it is a coordinated one-wave flag-day, not a local knob.
            firstBlock: 980200,
            // Block-0 hash of the CHAIN itself. This is NOT the XChain
            // `genesis` pin below: that one pins the bootstrap LEDGER, this one pins the
            // coin node's own genesis block, and it is the ONLY constant that tells one
            // chain from another at the same tier. `chain` from getblockchaininfo carries
            // the tier and nothing else, so a BTC-mainnet and a DOGE-mainnet node both
            // report "main", and Bitcoin testnet3 and testnet4 both report a testnet
            // string; a consumer pointed at the wrong one decodes foreign blocks under
            // our address rules and lets a foreign tip drive its reorg deletes.
            // Consumers compare this against `getblockhash 0` and refuse to ingest on a
            // mismatch.
            //
            // Deliberately NOT part of consensusSubset(): it identifies the ENDPOINT, it
            // does not decide how any byte is read, so pinning one must not move
            // CONSENSUS_CONFIG_PIN and needs no flag-day (classified in the hub suite's
            // NON_CONSENSUS_TOP_LEVEL_KEYS).
            //
            // null means UNPINNED, and the check is skipped: absence of evidence is not
            // evidence of a foreign chain, and a wrong value would fail-close a healthy
            // decoder. The operator fills these from the fleet's own nodes, one per coin
            // per network: `bitcoin-cli getblockhash 0`.
            chainGenesisHash: null,
            // Canonical protocol address roles (UPPERCASE). Consumer adapters
            // alias these (explorer uses lowercase protocol/community/explorer).
            addresses: {
                BURN:            '1XChainBurnAddressXXXXXXXXXbRsd2N',
                GAS:             '1XChain3M4uRwcHqt4XuhVBUQ8cL4qQsA',
                DONATE1:         '1Donate1GERVKPW6GFQcnGeTa8dgL6Abyp', // Protocol Development
                DONATE2:         '1Donate2LkbBrsanwCVRPWZCXAqQcvcqGz', // Community Development
                FEE_DESTINATION: '1FeesxM9LTEjBYVTkynK6jfDBgvksuh2WL', // native-fee destination (regtest-only env override; ignored on mainnet/testnet)
                REWARD:          '1RewardsRQTXMAytLt4bBQvPEscKsSEXt',  // validator reward pool (COLLECT)
                // Cross-chain bridge escrow, one per DESTINATION coin. An XBRIDGE lock
                // credits the balance here and the destination chain mints against it, so
                // this address IS the backing for every unit of that asset on the other
                // chain. Keyless by construction, exactly like BURN above, which is what
                // makes the escrow unspendable without a bespoke table.
                //
                // The readable text lives in the base58 STRING ONLY, never in the decoded
                // bytes. Measured 2026-09-12 by base58check-decoding the shipped literals:
                // '17BridgeLtcXChainXXXXXXXXXXa5uRRy' is version byte 0x00 plus hash160
                // 012b8f14947cc310298e6b49b68ea24e2bbdcbc0, checksum valid, and those 20
                // bytes are not ASCII; BURN above decodes the same way, to hash160
                // 05b63ec8f5f45c95801e38f4fd8305e57b75c151. The trailing X run is padding
                // that carries the string out to a 25-byte payload and lets the last few
                // characters land a valid checksum.
                //
                // What actually makes them unspendable: the hash160 is whatever the chosen
                // string happened to decode to, so no key ever produced it.
                // Paying out of one needs a public key K with RIPEMD160(SHA256(K)) equal to
                // those exact 20 bytes, which is a 160-bit preimage search on HASH160, not a
                // lost-key problem. Pinned by xchain-indexer/test/unit/bridgeEscrowKeylessness.test.js.
                BRIDGE_LTC:      '17BridgeLtcXChainXXXXXXXXXXa5uRRy',
                BRIDGE_DOGE:     '17BridgeDogeXChainXXXXXXXXXVuqXcv',
                EXPLORER:        '1Donate3GBGSZzzrS9U9gUgURYKscAE6Yn', // display-only donation; not read by indexer
            },
            // Genesis ledger bootstrap pin (Counterparty name carry-forward).
            // mainnet is frozen at launch; LEDGER_HASH = sha256 of the bundled CSV,
            // DUMP_HASH = sha256 of the uncompressed bundled state dump.
            // DUMP_HASH re-pinned 2026-06-26: XCHAIN gas token injected as genesis token #1
            // (decimals 8, max_supply 100M, mint disabled, GAS-owned); ledgerHash unchanged
            // (XCHAIN is injected in genesis.js code, not the CSV manifest).
            // XCP/XDP airdrop leg: DISARMED, and disarmed HERE rather
            // than by leaving the keys off a node's environment. The bucket set decides how
            // much XCHAIN each snapshot holder mints and which synthetic tx hashes carry the
            // credits, so on mainnet/testnet it is bundle data like every other genesis pin;
            // the indexer ignores the GENESIS_AIRDROP_* env vars off regtest. Arming the leg
            // is an edit here (index-aligned paths + sha256 content pins + XCHAIN amounts)
            // plus airdropSetHash - the sha256 over the canonical `name:hash:amount` lines,
            // which genesis.js verifies before it credits anything - followed by a
            // bin/sync-coins.sh re-vendoring wave.
            // Both hashes re-pinned 2026-10-13: the name registrations BASE,
            // DASH, HBAR, HOOD, HYPE and NEAR left the CSV manifest so the bridge owns
            // those chain roots, six rows out of 121,716. They were supply-0, balance-free
            // name rows with no subassets and no post-genesis action on either chain, so
            // nothing else in the manifest or the dump moved: the dump loses only those six
            // names' rows and its ledger and contracts block hashes are unchanged.
            // The six stay reserved names (RESERVED_FUTURE_ROOTS in xchain-indexer, operator
            // ruling 2026-10-17): with no row left, a new ISSUE of any of them is refused
            // wherever TICK_NAMESPACE_ACTIVATION binds (unarmed on mainnet today).
            // 2026-12-14: Genesis moved to the fresh snapshot height by operator ruling;
            // both hashes pin the 980200 snapshot ledger and its regenerated dump.
            genesis: {
                block:      980200,
                ledgerHash: 'fe430f5fbf5fbbf751ae795593af0400616959828d448e3bb30c6639062f7646',
                dumpHash:   '47a9d01c84b6c7a1dbba7956a3b04758da072d2740452bca07360ebe2be0d1f2',
                airdropPaths:         [],
                airdropHashes:        [],
                airdropAmounts:       [],
                airdropSnapshotBlock: null,
                airdropSetHash:       null,
            },
        },

        testnet: {
            net: {
                messagePrefix:               '\x18Bitcoin Signed Message:\n',
                bech32:                      'tb',
                bip32:                       { public: 0x043587cf, private: 0x04358394 },
                pubKeyHash:                  0x6f,
                scriptHash:                  0xc4,
                wif:                         0xef,
                dustThreshold:               546,
                // RELAY POLICY floor, not the consensus one; see the mainnet net
                // block above for why 82 replaced 65 on 2026-07-31.
                minStandardTxNonWitnessSize: 82,
                singleOpReturnPolicy:        true,
            },
            // Fresh testnet genesis 2026-08-24 (operator): was 147500 (the
            // 2026-08-10 genesis). Raised to just under the live tip (149703 at
            // the decision) so the public testnet announces with zero
            // pre-announcement test actions and replays in seconds. Consensus
            // input (folded into consensusSubset), so it moves the BTC testnet
            // pin and ships in one wave with every other vendoring service.
            firstBlock: 149700,
            // Block-0 hash of the chain (see mainnet above). Unpinned until the operator
            // reads it off the fleet's own node: `bitcoin-cli -testnet getblockhash 0`.
            // This is the one value that separates testnet3 from testnet4, which the
            // chain-tier gate provably cannot (both report a testnet string).
            chainGenesisHash: null,
            addresses: {
                BURN:            'mxchainburnaddressXXXXXXXXXXa8EAfp',
                GAS:             'mgassdEpzH2AuKGK9W5FZh8drWYKrpXk6D',
                DONATE1:         'mfztXKX1HeVdCQf6pDCZFEzo5i5wYNHAM6',
                DONATE2:         'myBbbZ4t7BPoyNcT4sHtFwZDuiyYGDXLQM',
                FEE_DESTINATION: 'mfees5QurRs5BHXofdGpTG5pXB6uC6R8RU',
                REWARD:          'mrewards4RQFYoZ5yEv4xr12PzfjDYViks',
                // Bridge escrow, see mainnet above. testnet and regtest share the
                // literal because they share the pubKeyHash byte, the same way BURN
                // already does; the network is what separates the two ledgers.
                BRIDGE_LTC:      'mfbtcbridgeLtcXXXXXXXXXXXXXXVPqpoV',
                BRIDGE_DOGE:     'mfbtcbridgedogeXXXXXXXXXXXXXUXTr4m',
                EXPLORER:        'n1jbLKMrhvFae7NwTj37ZtkN4uPy29o9aM',
            },
            // Testnet launches CLEAN (genesis disabled, like LTC); namespace open.
            // Airdrop keys carried explicitly and empty for the same reason as mainnet:
            // testnet is a multi-operator federation, so an env-armed bucket set would let
            // one node mint an allocation the rest of the federation never derives.
            genesis: {
                block:      0,
                ledgerHash: null,
                dumpHash:   null,
                airdropPaths:         [],
                airdropHashes:        [],
                airdropAmounts:       [],
                airdropSnapshotBlock: null,
                airdropSetHash:       null,
            },
        },

        regtest: {
            net: {
                messagePrefix:               '\x18Bitcoin Signed Message:\n',
                bech32:                      'bcrt',
                bip32:                       { public: 0x043587cf, private: 0x04358394 },
                pubKeyHash:                  0x6f,
                scriptHash:                  0xc4,
                wif:                         0xef,
                dustThreshold:               546,
                // RELAY POLICY floor, not the consensus one; see the mainnet net
                // block above for why 82 replaced 65 on 2026-07-31.
                minStandardTxNonWitnessSize: 82,
                singleOpReturnPolicy:        true,
            },
            firstBlock: 0,
            // Deliberately unset on regtest, and it stays that way: every `-regtest`
            // stack mines its own chain, so there is no stable block-0 hash to pin and a
            // pinned one would fail-close every fresh dev stack. Endpoint identity on
            // regtest rests on the chain-tier gate alone.
            chainGenesisHash: null,
            addresses: {
                BURN:            'mxchainburnaddressXXXXXXXXXXa8EAfp',
                GAS:             'mgash6jYSKAR3Q5HPpDgNX2BYr18q9N6GQ',
                DONATE1:         'muYHF9MMnK6Nmd5zx7EBtqEYZdaf2Xy8JX',
                DONATE2:         'mkQd27aJSqsQ666z1Q4MLFmd3Ybqzy3TNw',
                FEE_DESTINATION: 'mfeesX6rLE6V3WPg9tsbL2fHNS7E4rDAim',
                REWARD:          'mrewardshQqD1ptkEBZGjPDF77L5uKJQmk',
                // Bridge escrow, the testnet literals (same pubKeyHash byte).
                BRIDGE_LTC:      'mfbtcbridgeLtcXXXXXXXXXXXXXXVPqpoV',
                BRIDGE_DOGE:     'mfbtcbridgedogeXXXXXXXXXXXXXUXTr4m',
                EXPLORER:        'mrDH7rA2ZmGoh4Qx5guhDBJbZotUd6XyVH',
            },
            // Regtest genesis is env-driven so the e2e harness can point it at a
            // current regtest block + test manifest. index.js reads these env vars
            // for network === 'regtest' ONLY; mainnet/testnet ignore them.
            genesis: {
                $envOverrides: {
                    block:      { env: 'XCHAIN_GENESIS_BLOCK',       type: 'int', default: 0 },
                    ledgerHash: { env: 'XCHAIN_GENESIS_LEDGER_HASH', type: 'str', default: null },
                    dumpHash:   { env: 'XCHAIN_GENESIS_DUMP_HASH',   type: 'str', default: null },
                    // XCP/XDP airdrop leg. Registering it here is what makes the leg
                    // regtest-only-configurable: the indexer used to read these
                    // three env vars on EVERY network, so two mainnet replay nodes with
                    // byte-identical snapshot CSVs could still mint different allocations.
                    // Paths compact empty entries; hashes/amounts keep them, because entry N
                    // pins/funds entry N and an empty hash means "this bucket is unpinned".
                    airdropPaths:         { env: 'GENESIS_AIRDROP_PATHS',          type: 'csv',        default: [] },
                    airdropHashes:        { env: 'GENESIS_AIRDROP_HASHES',         type: 'csv_sparse', default: [] },
                    airdropAmounts:       { env: 'GENESIS_AIRDROP_AMOUNTS',        type: 'csv_sparse', default: [] },
                    airdropSnapshotBlock: { env: 'GENESIS_AIRDROP_SNAPSHOT_BLOCK', type: 'str',        default: null },
                    airdropSetHash:       { env: 'GENESIS_AIRDROP_SET_HASH',       type: 'str',        default: null },
                },
            },
        },
    },

    // ── COIN-LEVEL CONSENSUS PARAMS (network-independent) ────────────────────
    // These gate block-hashed state and must change only via a coordinated node
    // upgrade or a governance flag-day. The indexer never live-polls them.

    // Legacy fee constants (used before UNIFIED_FEES activation).
    legacyFees: {
        ISSUANCE_FEE_TOKEN:          '1.00000000',
        ISSUANCE_FEE_SUBTOKEN:       '0.50000000',
        EXPIRATION_FEE_DEFAULT_DAYS: 90,
        EXPIRATION_FEE_FREE_DAYS:    182,
        EXPIRATION_FEE_PER_DAY:      '0.00547945',
    },

    GAS_PRICE:                        '0.00001', // XCHAIN per gas unit
    UNIFIED_EXPIRATION_FEE_FREE_DAYS: 90,
    FEE_PAYMENT_MODE:                 'xchain',   // declared mode; the indexer classifies by coin (BTC xchain) and a registry test pins the two together
    FEE_TOLERANCE_MIN:                '0.95',
    FEE_TOLERANCE_MAX:                '1.10',
    ORACLE_MAX_PRICE_AGE_SECONDS:     1800,
    ORACLE_MAX_PRICE_AGE_HOURLY_SECONDS: 4500, // Fee-gate bound after ORACLE_PRICE_AGE_HOURLY_ACTIVATION:
                                              // one six-round hourly PRICE wire (3600 s) plus a 900 s margin; below it, 1800 applies.
    VALIDATOR_QUERY_LIMIT:            1000,        // CONSENSUS-CRITICAL cap on validator-set queries

    GAS_SCHEDULE: {
        ISSUE:                 100000,
        ISSUE_SUBTOKEN:        50000,
        EXPIRATION_PER_DAY:    550,
        OWNERSHIP_ESCROW:      50000,
        AIRDROP_PER_RECIPIENT: 100,
        DIVIDEND_PER_RECIPIENT: 100,
        // SWEEP / CALLBACK, priced on the unified schedule from the
        // UNIFIED_FEES_SWEEP_CALLBACK flag day. The legacy flat per-DB-hit fee prices a
        // small action BELOW the dust threshold of a native-fee chain (LTC/DOGE, where a
        // missing fee output is rejected outright rather than falling back to an XCHAIN
        // balance debit), so the fee output cannot be created and the action cannot be
        // submitted at all: a Litecoin SWEEP needs ~273 DB hits before it clears LTC's
        // 5460-satoshi floor at LTC $100 / XCHAIN $2.
        //
        // The BASE keys are what close that: gas is what buys the output, so the SMALLEST
        // possible SWEEP or CALLBACK has to buy an above-dust one on its own. The floor a
        // chain demands is dust_sats * COIN_USD / (1000 * XCHAIN_USD) gas units, so 5000 gas
        // (0.05 XCHAIN) clears Litecoin while COIN/XCHAIN stays under ~915 and Dogecoin
        // while it stays under ~50, both far outside any plausible band. The PER_ITEM keys
        // hold the marginal cost at AIRDROP/DIVIDEND per-recipient parity; a SWEEP item is
        // one swept balance, one closed order/swap/dispenser escrow, or one transferred
        // ownership.
        SWEEP_BASE:            5000,
        SWEEP_PER_ITEM:        100,
        CALLBACK_BASE:         5000,
        CALLBACK_PER_RECIPIENT: 100,
        // XBRIDGE lock (v0, v3) and burn (v1, v4). One flat price for every user
        // format: the work is one debit plus one credit or one supply move, and the
        // validator federation's signing cost does not scale with the amount. Sized at
        // SWEEP_BASE, for the same reason SWEEP_BASE exists: on LTC and DOGE the fee
        // must be a real native-coin output, so the smallest possible bridge action has
        // to buy one above the chain's dust threshold on its own. The mirror-injected
        // settle formats (v2, v5) pay nothing, the CROSS_SETTLE precedent. ISSUE format
        // 7 (bridgeability opt-in) adds no key: it is an owner edit of an existing row
        // and the issuance fee is first-issuance only.
        XBRIDGE_BASE:          5000,
        // Sharing a list has one flat fee. Editing a shared list has a base fee
        // plus a per-item fee for each item added or removed. The base matches
        // SWEEP_BASE so even the smallest shared edit buys an above-dust native
        // fee output on LTC and DOGE. Local lists remain free.
        LIST_SHARE:            100000,
        LIST_SHARED_EDIT_BASE: 5000,
        LIST_SHARED_EDIT_PER_ITEM: 100,
        // BET (parimutuel betting, spec decision F): feed creation is duration-
        // metered like ORDER/SWAP/DISPENSER expiration (same free window via
        // UNIFIED_EXPIRATION_FEE_FREE_DAYS) but under its OWN per-day key so the
        // two families can be re-priced independently; BET_PER_CREDIT pre-funds
        // each bet's single terminal credit at place time (AIRDROP/DIVIDEND
        // per-recipient parity). Resolve and cancel are free by design.
        BET_FEED_PER_DAY:      550,
        BET_PER_CREDIT:        100,
        VM_EXECUTE_BASE:       1000,
        VM_DEPLOY_BASE:        100000,
        VM_DEPLOY_PER_BYTE:    10,
        VM_STATE_READ:         100,
        VM_STATE_WRITE:        200,
        VM_STATE_DELETE:       100,
        VM_ORACLE_READ:        100,
        VM_CROSSCHAIN_READ:    100,
        VM_ATTEST_REQUEST:     5000,
        VM_XCALL_REQUEST:      2000,
        VM_XCALL_CALLBACK:     20000,
        VM_EMISSION:           500,
        VM_COMPUTATION:        1,
        VM_GUARD_GAS_CEILING:  200000,
    },

    STAKING: {
        COOLDOWN_BLOCKS:         1000, // ~7 days at ~10 min/block
        ACTIVATION_DELAY_BLOCKS: 6,    // ~60 min reorg protection at ~10 min/block
        // Per-capability MIN_STAKE + permissionless-SLASH bounty/treasury policy.
        // Mainnet-inert until the EQUIV_HEADER flag-day. See actions/slash.js.
        CAPABILITIES: {
            price:          { MIN_STAKE: '1000.00000000', SLASH: { BOUNTY_BPS: 500, BOUNTY_FLOOR: '50.00000000', BOUNTY_CAP: '1000.00000000' } },
            cross_chain:    { MIN_STAKE: '5000.00000000', SLASH: { BOUNTY_BPS: 500, BOUNTY_FLOOR: '50.00000000', BOUNTY_CAP: '1000.00000000' } },
            oracle_publish: { MIN_STAKE: '500.00000000',  SLASH: { BOUNTY_BPS: 500, BOUNTY_FLOOR: '50.00000000', BOUNTY_CAP: '1000.00000000' } },
            attestation:    { MIN_STAKE: '1000.00000000', SLASH: { BOUNTY_BPS: 500, BOUNTY_FLOOR: '50.00000000', BOUNTY_CAP: '1000.00000000' } },
            full_node:      { MIN_STAKE: '2000.00000000' },
        },
    },

    // SLASH policy for XCONFIG (config-change) equivocation; config signers are the
    // whole federation, so this has no CAPABILITIES home. Same shape/defaults as a
    // capability SLASH block. Mainnet-inert until the EQUIV_HEADER flag-day.
    CONFIG_SLASH: { BOUNTY_BPS: 500, BOUNTY_FLOOR: '50.00000000', BOUNTY_CAP: '1000.00000000' },

    // Full-node possession-proof / verified-validator tier; see
    // xchain-documentation/protocol/actions/nodeproof.md for the challenge/verdict
    // action and xchain-documentation/getting-started/running-a-validator.md for the
    // tier walkthrough. REWARD_SHARE 0 and an empty GENESIS_VERIFIERS below are the
    // deliberate pre-activation state: the tier ships inert until a later flag-day
    // arms it, not a bug. The regtest-only env/sidecar overrides are applied by
    // index.js for regtest ONLY; mainnet/testnet keep these frozen defaults with no
    // env surface.
    FULLNODE: {
        CHALLENGE_INTERVAL_BLOCKS:    144,
        CONFIRM_DEPTH:                100,
        PROOF_WINDOW_BLOCKS:          300,
        VERDICT_ACCEPT_WINDOW_BLOCKS:  24,
        REWARD_SHARE:                 '0',
        REWARD_PASS_WINDOW_BLOCKS:   1008,
        MIN_PASS_RATE_BPS:           7000,
        // Collection closes when the tip reaches epoch + this many blocks. Anchored to
        // chain height so every hub closes on the same block and the leader has the same
        // answer set before proposing the PASS list. That makes it a consensus input:
        // hubs disagreeing on it propose different PASS lists. It lived only as an env
        // var with a '3' literal in FullNodeChallengeRound, outside the pin;
        // it is pinned here so a divergent value is caught by pin verification.
        COLLECT_DEPTH_BLOCKS:            3,
        GENESIS_VERIFIERS:            [],
        $regtestSidecar:   'fullnode.regtest.json',
        $regtestEnvOverrides: {
            CHALLENGE_INTERVAL_BLOCKS:    { env: 'FULLNODE_CHALLENGE_INTERVAL_BLOCKS',    type: 'int' },
            CONFIRM_DEPTH:                { env: 'FULLNODE_CONFIRM_DEPTH',                type: 'int' },
            PROOF_WINDOW_BLOCKS:          { env: 'FULLNODE_PROOF_WINDOW_BLOCKS',          type: 'int' },
            VERDICT_ACCEPT_WINDOW_BLOCKS: { env: 'FULLNODE_VERDICT_ACCEPT_WINDOW_BLOCKS', type: 'int' },
            REWARD_PASS_WINDOW_BLOCKS:    { env: 'FULLNODE_REWARD_PASS_WINDOW_BLOCKS',    type: 'int' },
            MIN_PASS_RATE_BPS:            { env: 'FULLNODE_MIN_PASS_RATE_BPS',            type: 'int' },
            REWARD_SHARE:                 { env: 'FULLNODE_REWARD_SHARE',                 type: 'str' },
            COLLECT_DEPTH_BLOCKS:         { env: 'FULLNODE_COLLECT_DEPTH_BLOCKS',         type: 'int' },
            GENESIS_VERIFIERS:            { env: 'FULLNODE_GENESIS_VERIFIERS',            type: 'csv_lower' },
        },
    },
};
