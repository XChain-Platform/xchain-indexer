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
 * XChain Platform - Canonical Coin Definition - Dogecoin (DOGE)
 *
 * SINGLE SOURCE OF TRUTH for all Dogecoin-specific facts. See coins/BTC.js for
 * the schema rationale and how coins/index.js applies network selection +
 * regtest-only env overrides. Pure data: no getConfig() switch, no env reads.
 *
 * DOGE is a native-fee chain (fees paid in the native coin), has no segwit, and
 * carries a Dogeparty name-ownership genesis snapshot on mainnet. Regtest reuses
 * Bitcoin-testnet address prefixes because Dogecoin v1.14.x regtest does.
 *
 ********************************************************************/
module.exports = {

    // IDENTITY
    tick:        'DOGE',
    fullName:    'dogecoin',
    displayName: 'Dogecoin',
    site:        'https://dogecoin.com',
    decimals:    8,

    confirmations: 60, // default cross-chain attestation depth (hub DEFAULT_CONFIRMATIONS)

    // Block/transaction wire-serialization family (see BTC.js). Dogecoin is merge-mined:
    // the AuxPoW section between the 80-byte header and the tx count is stripped upstream
    // (BlockchainConnector.getBlockWithoutAuxPow / utxo-tracker), so 'auxpow' both forces
    // that fetch path on and marks the chain's wire shape as consciously handled.
    wireFormat: 'auxpow',

    // Address roles excluded from the consensus subset/hash (display-only; not read
    // by the indexer). Every role NOT listed here is consensus-relevant and folds
    // into the pinned hash. Declared beside the data so a new display-only role is
    // classified where it is added, and a rename moves the classification with it
    // (consensusSubset in index.js derives the exclusion from this list).
    DISPLAY_ONLY_ADDRESS_ROLES: ['EXPLORER'],

    // PER-NETWORK PARAMS
    networks: {

        mainnet: {
            net: {
                messagePrefix:        '\x19Dogecoin Signed Message:\n',
                bip32:                { public: 0x02facafd, private: 0x02fac398 },
                pubKeyHash:           0x1e,
                scriptHash:           0x16,
                wif:                  0x9e,
                dustThreshold:        100000,
                supportsSegwit:       false,
                singleOpReturnPolicy: true, // DOGE/LTC enforce one OP_RETURN per tx
            },
            firstBlock: 6498500,
            // Block-0 hash of the chain (full rationale in BTC.js mainnet).
            // Unpinned until the operator reads it off the fleet's own node:
            // `dogecoin-cli getblockhash 0`. This is the value that separates a
            // DOGE-mainnet endpoint from a BTC-mainnet one: both report chain="main".
            chainGenesisHash: null,
            addresses: {
                BURN:            'DChainBurnAddressXXXXXXXXXXXawc9pt',
                GAS:             'DGasfpttCnTijuuoAdiJ9sXJjG7vQ5pMkW',
                DONATE1:         'DDonate1RBcwGnCRNnVtwuCmQyWW1Gn25f', // Protocol Development
                DONATE2:         'DDonate2o3Sg4phybp92oFpkmv8S9ZhGSV', // Community Development
                FEE_DESTINATION: 'DFeesjvoMoVqd9UDuwDSAxzHMF5xZFgeG9', // native-fee destination (regtest-only env override; ignored on mainnet/testnet)
                REWARD:          'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', // structural only; COLLECT/XCHAIN are BTC-only
                // Cross-chain bridge escrow, one per DESTINATION coin, and under R3
                // (any chain is an origin) it also owns every row bridged FROM that
                // chain onto this one. Keyless by construction, like BURN above.
                BRIDGE_BTC:      'D5dogebridgebtcXXXXXXXXXXXXXVAFQt9',
                BRIDGE_LTC:      'D5dogebridgeLtcXXXXXXXXXXXXXUVFLyn',
                EXPLORER:        'DDonate3FCoUgi1bxW5r9c2p75uKTLw9qE', // display-only donation
            },
            // Dogeparty name-ownership injected at the DOGE mainnet start block.
            // LEDGER_HASH = sha256 of the bundled CSV; DUMP_HASH = sha256 of the
            // uncompressed bundled state dump. Frozen at launch.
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
            // those chain roots, six rows out of 42,704. They were supply-0, balance-free
            // name rows with no subassets and no post-genesis action on either chain, so
            // nothing else in the manifest or the dump moved: the dump loses only those six
            // names' rows and its ledger and contracts block hashes are unchanged.
            // The six stay reserved names (RESERVED_FUTURE_ROOTS in xchain-indexer, operator
            // ruling 2026-10-17): with no row left, a new ISSUE of any of them is refused
            // wherever TICK_NAMESPACE_ACTIVATION binds (unarmed on mainnet today).
            // 2026-12-14: Genesis moved to the fresh snapshot height by operator ruling;
            // both hashes pin the 6498500 snapshot ledger and its regenerated dump.
            genesis: {
                block:      6498500,
                ledgerHash: 'a75ed27d01ce647e809888a3dbd3e1ce3a8772f71112b61d4e5b39c0f322d37c',
                dumpHash:   'f5ea507a544334df90b788bcad12226f54af0e6872b01d7cc7031005dd7b203f',
                airdropPaths:         [],
                airdropHashes:        [],
                airdropAmounts:       [],
                airdropSnapshotBlock: null,
                airdropSetHash:       null,
            },
        },

        testnet: {
            net: {
                messagePrefix:        '\x19Dogecoin Signed Message:\n',
                bip32:                { public: 0x0432a9a8, private: 0x0432a243 },
                pubKeyHash:           0x71,
                scriptHash:           0xc4, // Dogecoin testnet SCRIPT_ADDRESS=196, same byte as Bitcoin testnet (upstream, intentional)
                wif:                  0xf1,
                dustThreshold:        100000,
                supportsSegwit:       false,
                singleOpReturnPolicy: true,
            },
            // Fresh testnet genesis 2026-08-24 (operator): was 67815000 (the
            // 2026-08-10 genesis). Raised to just under the live tip (67847591 at
            // the decision) so the public testnet announces with zero
            // pre-announcement test actions and replays in minutes. Consensus
            // input (folded into consensusSubset), so it moves the DOGE testnet
            // pin and ships in one wave with every other vendoring service.
            firstBlock: 67847500,
            // Block-0 hash of the chain (see mainnet above). Unpinned until the operator
            // reads it off the fleet's own node: `dogecoin-cli -testnet getblockhash 0`.
            chainGenesisHash: null,
            addresses: {
                BURN:            'nchainburnaddressXXXXXXXXXXXYKgF7W',
                GAS:             'ngasn6zHFzJ72zpk3DBKmXhD2XtszujSDW',
                DONATE1:         'ndonate1dE87UXUFf4gjyhPg7hfQRJXVXr',
                DONATE2:         'ndonate2wev8vKDgvd1DHhtJtvkRbn2usJ',
                FEE_DESTINATION: 'nfeesoodkv5UTFXcDeKcUU95QHFiK2Ggo7',
                REWARD:          'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
                // Bridge escrow, see mainnet above. Dogecoin testnet and regtest use
                // DIFFERENT pubKeyHash bytes (0x71 vs 0x6f), so unlike BTC and LTC the
                // two networks carry different literals here.
                BRIDGE_BTC:      'nUdogebridgebtcXXXXXXXXXXXXXWUG2kx',
                BRIDGE_LTC:      'nUdogebridgeLtcXXXXXXXXXXXXXTsEz6W',
                EXPLORER:        'ndonate3xHD56SnmmSxbjX7UMSPfN7XmVA',
            },
            // Testnet launches CLEAN (genesis disabled); namespace stays open.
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
            // Dogecoin v1.14.x regtest reuses Bitcoin-testnet prefixes
            // (pubKeyHash 0x6f, WIF 0xef, bip32 0x043587cf/0x04358394). Addresses
            // generated by the running node won't decode under 0x71.
            net: {
                messagePrefix:        '\x19Dogecoin Signed Message:\n',
                bip32:                { public: 0x043587cf, private: 0x04358394 },
                pubKeyHash:           0x6f,
                scriptHash:           0xc4,
                wif:                  0xef,
                dustThreshold:        100000,
                supportsSegwit:       false,
                singleOpReturnPolicy: true,
            },
            firstBlock: 0,
            // Deliberately unset on regtest: every stack mines its own chain, so there is
            // no stable block-0 hash to pin (see BTC.js regtest).
            chainGenesisHash: null,
            addresses: {
                BURN:            'mvs8WdppEhzQLxfcYwrr1eoKA2nUFi55ff',
                GAS:             'mgasDTdKu5DsbW97qSRnE8raAuYpKMfmhg',
                DONATE1:         'mzdg8wGxgP3Jk45FuZPspumCL3Ruup37ob',
                DONATE2:         'mmXU8RU7q3BUsyT66rtw1H6P7B2ZZd9c5Y',
                FEE_DESTINATION: 'mfees5pa2HwNBonk5vG23aDWkN9fuDJib4',
                REWARD:          'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
                // Bridge escrow, regtest encoding (pubKeyHash 0x6f, not testnet's 0x71).
                BRIDGE_BTC:      'mfdogebridgebtcXXXXXXXXXXXXXZ3agHN',
                BRIDGE_LTC:      'mfdogebridgeLtcXXXXXXXXXXXXXXb2E4n',
                EXPLORER:        'n1AvTJLLSA1NHamHd5KFj9mRn6BEcwnVbf',
            },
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

    // COIN-LEVEL CONSENSUS PARAMS (network-independent)
    legacyFees: {
        ISSUANCE_FEE_TOKEN:          '0.25000000',
        ISSUANCE_FEE_SUBTOKEN:       '0.10000000',
        EXPIRATION_FEE_DEFAULT_DAYS: 90,
        EXPIRATION_FEE_FREE_DAYS:    182,
        EXPIRATION_FEE_PER_DAY:      '0.00136986',
    },

    GAS_PRICE:                        '0.00001',
    UNIFIED_EXPIRATION_FEE_FREE_DAYS: 90,
    FEE_PAYMENT_MODE:                 'native', // DOGE: native-only; declared mode, classified by coin in the indexer and pinned by a registry test
    FEE_TOLERANCE_MIN:                '0.95',
    FEE_TOLERANCE_MAX:                '1.10',
    ORACLE_MAX_PRICE_AGE_SECONDS:     1800,
    ORACLE_MAX_PRICE_AGE_HOURLY_SECONDS: 4500, // Fee-gate bound after ORACLE_PRICE_AGE_HOURLY_ACTIVATION:
                                              // one six-round hourly PRICE wire (3600 s) plus a 900 s margin; below it, 1800 applies.
    VALIDATOR_QUERY_LIMIT:            1000,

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
        COOLDOWN_BLOCKS:         10080, // ~7 days at ~1 min/block
        ACTIVATION_DELAY_BLOCKS: 60,    // ~60 min reorg protection at ~1 min/block
        CAPABILITIES: {},               // capability staking is BTC-only at the protocol level
    },
};
