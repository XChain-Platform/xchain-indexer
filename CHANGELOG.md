# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.14] - 2027-01-01

### Added

- Gate existing contract coin fees on chains without XCHAIN and disclose native payment before signing.
- From XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION a protocol fee can be paid from an XCHAIN balance on every chain where XCHAIN exists.
- The fee schedule reports xchainFeeAccepted, xchainFeeStartHeight and feeModes.
- Off BTC, from that height, the preflight accepts the transaction's feeOutputs and lets them decide how the fee is paid.
- The fee schedule reports feeModeRequiredHeight, the block from which a preflight must say how the fee is paid.

### Changed

- Armed XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION on BTC:mainnet at 982743.
- Armed XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION on LTC:mainnet at 3240640.
- Armed XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION on DOGE:mainnet at 6523921.
- Armed XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION on BTC:testnet at 169647.
- Armed XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION on LTC:testnet at 5207211.
- Armed XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION on DOGE:testnet at 68227557.
- Armed CONTRACT_COIN_FEE_ACTIVATION on BTC:mainnet at 982743.
- Armed CONTRACT_COIN_FEE_ACTIVATION on LTC:mainnet at 3240640.
- Armed CONTRACT_COIN_FEE_ACTIVATION on DOGE:mainnet at 6523921.
- Armed CONTRACT_COIN_FEE_ACTIVATION on BTC:testnet at 169647.
- Armed CONTRACT_COIN_FEE_ACTIVATION on LTC:testnet at 5207211.
- Armed CONTRACT_COIN_FEE_ACTIVATION on DOGE:testnet at 68227557.
- Armed XCHAIN_NAME_RESERVED_ACTIVATION on BTC:mainnet at 982743.
- Armed XCHAIN_NAME_RESERVED_ACTIVATION on LTC:mainnet at 3240640.
- Armed XCHAIN_NAME_RESERVED_ACTIVATION on DOGE:mainnet at 6523921.
- Armed XCHAIN_NAME_RESERVED_ACTIVATION on BTC:testnet at 169647.
- Armed XCHAIN_NAME_RESERVED_ACTIVATION on LTC:testnet at 5207211.
- Armed XCHAIN_NAME_RESERVED_ACTIVATION on DOGE:testnet at 68227557.
- Armed DISPENSER_SEND_LEGS_ACTIVATION on BTC:mainnet at 982743.
- Armed DISPENSER_SEND_LEGS_ACTIVATION on LTC:mainnet at 3240640.
- Armed DISPENSER_SEND_LEGS_ACTIVATION on DOGE:mainnet at 6523921.
- Armed DISPENSER_SEND_LEGS_ACTIVATION on BTC:testnet at 169647.
- Armed DISPENSER_SEND_LEGS_ACTIVATION on LTC:testnet at 5207211.
- Armed DISPENSER_SEND_LEGS_ACTIVATION on DOGE:testnet at 68227557.
- Contract fee quotes disclose the activation height during the notice window, limit batch notices to EXECUTE shares, and explain missing oracle prices.
- Wait for policy, transfer and shared-list height coverage even on empty mirrors, and report prolonged table waits.
- New token names containing XCHAIN are refused from a per-network activation height.
- From the same height a destroyed fee off BTC is credited to the chain's burn address instead of leaving the supply.
- Off BTC controller guard gas stays capped at what the holder has, also when the fee is paid in XCHAIN.
- Off BTC, from that height, a preflight that names neither a fee mode nor outputs is refused with the XCHAIN fee it would cost.
- Off BTC, from that height, a preflight in XCHAIN mode reports the whole fee, also when the balance is short.
- Off BTC a preflight that names neither is refused about one hour of blocks before that height, with the height in the answer.
- Off BTC, from then on, a preflight of a contract action, an upload part or a guarded token names the XCHAIN fee, and is refused when it names no fee mode.
- A preflight with feeOutputs judges several fees of one transaction against what the earlier ones leave of the output.
- From a per-network activation height one SEND that pays several token dispensers is served by each of them.
- Refresh consensus and suite pins and cover every joined fee, name and dispenser gate.

## [1.0.13] - 2026-12-28

### Changed

- A new order is matched at the price of the order that was already waiting, from the release heights.
- New token transfers to another chain are refused on mainnet and testnet from the release heights, while the way back stays open.
- Armed ATTEST_CHAIN_RESPONSE_END on BTC:testnet at 169121.
- Armed ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION on BTC:mainnet at 982272.
- Armed ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION on LTC:mainnet at 3238988.
- Armed ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION on DOGE:mainnet at 6520420.
- Armed ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION on BTC:testnet at 169121.
- Armed ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION on LTC:testnet at 5206175.
- Armed ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION on DOGE:testnet at 68219171.
- Armed ATTEST_REFUSED_V0_SLOT_ACTIVATION on BTC:mainnet at 982272.
- Armed ATTEST_REFUSED_V0_SLOT_ACTIVATION on LTC:mainnet at 3238988.
- Armed ATTEST_REFUSED_V0_SLOT_ACTIVATION on DOGE:mainnet at 6520420.
- Armed ATTEST_REFUSED_V0_SLOT_ACTIVATION on BTC:testnet at 169121.
- Armed ATTEST_REFUSED_V0_SLOT_ACTIVATION on LTC:testnet at 5206175.
- Armed ATTEST_REFUSED_V0_SLOT_ACTIVATION on DOGE:testnet at 68219171.
- Armed BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION on BTC:mainnet at 982272.
- Armed BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION on LTC:mainnet at 3238988.
- Armed BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION on DOGE:mainnet at 6520420.
- Armed BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION on BTC:testnet at 169121.
- Armed BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION on LTC:testnet at 5206175.
- Armed BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION on DOGE:testnet at 68219171.
- Armed CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION on BTC:mainnet at 982272.
- Armed CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION on LTC:mainnet at 3238988.
- Armed CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION on BTC:testnet at 169121.
- Armed CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION on LTC:testnet at 5206175.
- Armed CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION on DOGE:testnet at 68219171.
- Armed CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION on BTC:mainnet at 982272.
- Armed CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION on LTC:mainnet at 3238988.
- Armed CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION on BTC:testnet at 169121.
- Armed CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION on LTC:testnet at 5206175.
- Armed CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION on DOGE:testnet at 68219171.
- Armed CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION on BTC:mainnet at 982272.
- Armed CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION on LTC:mainnet at 3238988.
- Armed CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION on BTC:testnet at 169121.
- Armed CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION on LTC:testnet at 5206175.
- Armed CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION on DOGE:testnet at 68219171.
- Armed CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION on BTC:mainnet at 982272.
- Armed CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION on LTC:mainnet at 3238988.
- Armed CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION on BTC:testnet at 169121.
- Armed CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION on LTC:testnet at 5206175.
- Armed CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION on DOGE:testnet at 68219171.
- Armed CONTRACT_WORK_LIMIT_ACTIVATION on BTC:mainnet at 982272.
- Armed CONTRACT_WORK_LIMIT_ACTIVATION on LTC:mainnet at 3238988.
- Armed CONTRACT_WORK_LIMIT_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CONTRACT_WORK_LIMIT_ACTIVATION on BTC:testnet at 169121.
- Armed CONTRACT_WORK_LIMIT_ACTIVATION on LTC:testnet at 5206175.
- Armed CONTRACT_WORK_LIMIT_ACTIVATION on DOGE:testnet at 68219171.
- Armed CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION on BTC:mainnet at 982272.
- Armed CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION on LTC:mainnet at 3238988.
- Armed CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION on BTC:testnet at 169121.
- Armed CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION on LTC:testnet at 5206175.
- Armed CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION on DOGE:testnet at 68219171.
- Armed CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION on BTC:mainnet at 982272.
- Armed CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION on LTC:mainnet at 3238988.
- Armed CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION on BTC:testnet at 169121.
- Armed CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION on LTC:testnet at 5206175.
- Armed CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION on DOGE:testnet at 68219171.
- Armed DEPLOY_FAILED_RUN_FEE_ACTIVATION on BTC:mainnet at 982272.
- Armed DEPLOY_FAILED_RUN_FEE_ACTIVATION on LTC:mainnet at 3238988.
- Armed DEPLOY_FAILED_RUN_FEE_ACTIVATION on DOGE:mainnet at 6520420.
- Armed DEPLOY_FAILED_RUN_FEE_ACTIVATION on BTC:testnet at 169121.
- Armed DEPLOY_FAILED_RUN_FEE_ACTIVATION on LTC:testnet at 5206175.
- Armed DEPLOY_FAILED_RUN_FEE_ACTIVATION on DOGE:testnet at 68219171.
- Armed DEPLOY_FEE_CAP_ACTIVATION on BTC:mainnet at 982272.
- Armed DEPLOY_FEE_CAP_ACTIVATION on LTC:mainnet at 3238988.
- Armed DEPLOY_FEE_CAP_ACTIVATION on DOGE:mainnet at 6520420.
- Armed DEPLOY_FEE_CAP_ACTIVATION on BTC:testnet at 169121.
- Armed DEPLOY_FEE_CAP_ACTIVATION on LTC:testnet at 5206175.
- Armed DEPLOY_FEE_CAP_ACTIVATION on DOGE:testnet at 68219171.
- Armed EXECUTE_NATIVE_METERED_GAS_ACTIVATION on BTC:testnet at 169381.
- Armed EXECUTE_NATIVE_METERED_GAS_ACTIVATION on LTC:testnet at 5206635.
- Armed EXECUTE_NATIVE_METERED_GAS_ACTIVATION on DOGE:testnet at 68222171.
- Armed GUARD_GAS_SINGLE_VIEW_ACTIVATION on BTC:mainnet at 982272.
- Armed GUARD_GAS_SINGLE_VIEW_ACTIVATION on LTC:mainnet at 3238988.
- Armed GUARD_GAS_SINGLE_VIEW_ACTIVATION on DOGE:mainnet at 6520420.
- Armed GUARD_GAS_SINGLE_VIEW_ACTIVATION on BTC:testnet at 169121.
- Armed GUARD_GAS_SINGLE_VIEW_ACTIVATION on LTC:testnet at 5206175.
- Armed GUARD_GAS_SINGLE_VIEW_ACTIVATION on DOGE:testnet at 68219171.
- Armed ISSUE_NO_TX_REPLAY_ACTIVATION on BTC:mainnet at 982272.
- Armed ISSUE_NO_TX_REPLAY_ACTIVATION on LTC:mainnet at 3238988.
- Armed ISSUE_NO_TX_REPLAY_ACTIVATION on DOGE:mainnet at 6520420.
- Armed ISSUE_NO_TX_REPLAY_ACTIVATION on BTC:testnet at 169121.
- Armed ISSUE_NO_TX_REPLAY_ACTIVATION on LTC:testnet at 5206175.
- Armed ISSUE_NO_TX_REPLAY_ACTIVATION on DOGE:testnet at 68219171.
- Armed LEDGER_KEY_MERGE_ACTIVATION on BTC:mainnet at 982272.
- Armed LEDGER_KEY_MERGE_ACTIVATION on LTC:mainnet at 3238988.
- Armed LEDGER_KEY_MERGE_ACTIVATION on DOGE:mainnet at 6520420.
- Armed LEDGER_KEY_MERGE_ACTIVATION on BTC:testnet at 169121.
- Armed LEDGER_KEY_MERGE_ACTIVATION on LTC:testnet at 5206175.
- Armed LEDGER_KEY_MERGE_ACTIVATION on DOGE:testnet at 68219171.
- Armed LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION on BTC:mainnet at 982272.
- Armed LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION on LTC:mainnet at 3238988.
- Armed LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION on DOGE:mainnet at 6520420.
- Armed LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION on BTC:testnet at 169121.
- Armed LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION on LTC:testnet at 5206175.
- Armed LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION on DOGE:testnet at 68219171.
- Armed METERED_SIZE_LIMIT_ACTIVATION on BTC:mainnet at 982272.
- Armed METERED_SIZE_LIMIT_ACTIVATION on LTC:mainnet at 3238988.
- Armed METERED_SIZE_LIMIT_ACTIVATION on DOGE:mainnet at 6520420.
- Armed METERED_SIZE_LIMIT_ACTIVATION on BTC:testnet at 169121.
- Armed METERED_SIZE_LIMIT_ACTIVATION on LTC:testnet at 5206175.
- Armed METERED_SIZE_LIMIT_ACTIVATION on DOGE:testnet at 68219171.
- Armed CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION on BTC:mainnet at 982272.
- Armed CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION on LTC:mainnet at 3238988.
- Armed CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION on BTC:testnet at 169121.
- Armed CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION on LTC:testnet at 5206175.
- Armed CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION on DOGE:testnet at 68219171.
- Armed ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION on BTC:mainnet at 982272.
- Armed ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION on LTC:mainnet at 3238988.
- Armed ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION on DOGE:mainnet at 6520420.
- Armed ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION on BTC:testnet at 169121.
- Armed ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION on LTC:testnet at 5206175.
- Armed ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION on DOGE:testnet at 68219171.
- Armed ORDER_MATCH_WAITING_PRICE_ACTIVATION on BTC:mainnet at 982272.
- Armed ORDER_MATCH_WAITING_PRICE_ACTIVATION on LTC:mainnet at 3238988.
- Armed ORDER_MATCH_WAITING_PRICE_ACTIVATION on DOGE:mainnet at 6520420.
- Armed ORDER_MATCH_WAITING_PRICE_ACTIVATION on BTC:testnet at 169121.
- Armed ORDER_MATCH_WAITING_PRICE_ACTIVATION on LTC:testnet at 5206175.
- Armed ORDER_MATCH_WAITING_PRICE_ACTIVATION on DOGE:testnet at 68219171.
- Armed OWNERSHIP_ESCROW_HOLDER_ACTIVATION on BTC:mainnet at 982272.
- Armed OWNERSHIP_ESCROW_HOLDER_ACTIVATION on LTC:mainnet at 3238988.
- Armed OWNERSHIP_ESCROW_HOLDER_ACTIVATION on DOGE:mainnet at 6520420.
- Armed OWNERSHIP_ESCROW_HOLDER_ACTIVATION on BTC:testnet at 169121.
- Armed OWNERSHIP_ESCROW_HOLDER_ACTIVATION on LTC:testnet at 5206175.
- Armed OWNERSHIP_ESCROW_HOLDER_ACTIVATION on DOGE:testnet at 68219171.
- Armed PRICE_BATCH_ADMISSION_ACTIVATION on BTC:mainnet at 982272.
- Armed PRICE_BATCH_ADMISSION_ACTIVATION on LTC:mainnet at 3238988.
- Armed PRICE_BATCH_ADMISSION_ACTIVATION on DOGE:mainnet at 6520420.
- Armed PRICE_BATCH_ADMISSION_ACTIVATION on BTC:testnet at 169121.
- Armed PRICE_BATCH_ADMISSION_ACTIVATION on LTC:testnet at 5206175.
- Armed PRICE_BATCH_ADMISSION_ACTIVATION on DOGE:testnet at 68219171.
- Armed ADDRESS_CONTROLLER_FULL_CONTROL on BTC:mainnet at 1798632000.
- Armed ADDRESS_CONTROLLER_FULL_CONTROL on LTC:mainnet at 1798632000.
- Armed ADDRESS_CONTROLLER_FULL_CONTROL on DOGE:mainnet at 1798632000.
- Armed ADDRESS_CONTROLLER_FULL_CONTROL on BTC:testnet at 1798520400.
- Armed ADDRESS_CONTROLLER_FULL_CONTROL on LTC:testnet at 1798520400.
- Armed ADDRESS_CONTROLLER_FULL_CONTROL on DOGE:testnet at 1798520400.
- Armed ATTEST_REQUEST_BYTES on BTC:mainnet at 1798632000.
- Armed ATTEST_REQUEST_BYTES on LTC:mainnet at 1798632000.
- Armed ATTEST_REQUEST_BYTES on DOGE:mainnet at 1798632000.
- Armed ATTEST_REQUEST_BYTES on BTC:testnet at 1798520400.
- Armed ATTEST_REQUEST_BYTES on LTC:testnet at 1798520400.
- Armed ATTEST_REQUEST_BYTES on DOGE:testnet at 1798520400.
- Armed GATEWAY_OWN_KEY on BTC:mainnet at 1798632000.
- Armed GATEWAY_OWN_KEY on LTC:mainnet at 1798632000.
- Armed GATEWAY_OWN_KEY on DOGE:mainnet at 1798632000.
- Armed GATEWAY_OWN_KEY on BTC:testnet at 1798520400.
- Armed GATEWAY_OWN_KEY on LTC:testnet at 1798520400.
- Armed GATEWAY_OWN_KEY on DOGE:testnet at 1798520400.
- Armed RETURN_OVERSIZE_ACTIVATION on BTC:mainnet at 982272.
- Armed RETURN_OVERSIZE_ACTIVATION on LTC:mainnet at 3238988.
- Armed RETURN_OVERSIZE_ACTIVATION on DOGE:mainnet at 6520420.
- Armed RETURN_OVERSIZE_ACTIVATION on BTC:testnet at 169121.
- Armed RETURN_OVERSIZE_ACTIVATION on LTC:testnet at 5206175.
- Armed RETURN_OVERSIZE_ACTIVATION on DOGE:testnet at 68219171.
- Armed SAVEPOINT_CACHE_INVALIDATION_ACTIVATION on BTC:mainnet at 982272.
- Armed SAVEPOINT_CACHE_INVALIDATION_ACTIVATION on LTC:mainnet at 3238988.
- Armed SAVEPOINT_CACHE_INVALIDATION_ACTIVATION on DOGE:mainnet at 6520420.
- Armed SAVEPOINT_CACHE_INVALIDATION_ACTIVATION on BTC:testnet at 169121.
- Armed SAVEPOINT_CACHE_INVALIDATION_ACTIVATION on LTC:testnet at 5206175.
- Armed SAVEPOINT_CACHE_INVALIDATION_ACTIVATION on DOGE:testnet at 68219171.
- Armed SEND_REQUIRED_FIELDS_ACTIVATION on BTC:mainnet at 982272.
- Armed SEND_REQUIRED_FIELDS_ACTIVATION on LTC:mainnet at 3238988.
- Armed SEND_REQUIRED_FIELDS_ACTIVATION on DOGE:mainnet at 6520420.
- Armed SEND_REQUIRED_FIELDS_ACTIVATION on BTC:testnet at 169121.
- Armed SEND_REQUIRED_FIELDS_ACTIVATION on LTC:testnet at 5206175.
- Armed SEND_REQUIRED_FIELDS_ACTIVATION on DOGE:testnet at 68219171.
- Armed SOURCE_PAYOUT_LIST_POLICY_ACTIVATION on BTC:mainnet at 982272.
- Armed SOURCE_PAYOUT_LIST_POLICY_ACTIVATION on LTC:mainnet at 3238988.
- Armed SOURCE_PAYOUT_LIST_POLICY_ACTIVATION on DOGE:mainnet at 6520420.
- Armed SOURCE_PAYOUT_LIST_POLICY_ACTIVATION on BTC:testnet at 169121.
- Armed SOURCE_PAYOUT_LIST_POLICY_ACTIVATION on LTC:testnet at 5206175.
- Armed SOURCE_PAYOUT_LIST_POLICY_ACTIVATION on DOGE:testnet at 68219171.
- Armed SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION on BTC:mainnet at 982272.
- Armed SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION on LTC:mainnet at 3238988.
- Armed SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION on DOGE:mainnet at 6520420.
- Armed SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION on BTC:testnet at 169121.
- Armed SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION on LTC:testnet at 5206175.
- Armed SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION on DOGE:testnet at 68219171.
- Armed SWEEP_LIST_SLEEP_ACTIVATION on BTC:mainnet at 982272.
- Armed SWEEP_LIST_SLEEP_ACTIVATION on LTC:mainnet at 3238988.
- Armed SWEEP_LIST_SLEEP_ACTIVATION on DOGE:mainnet at 6520420.
- Armed SWEEP_LIST_SLEEP_ACTIVATION on BTC:testnet at 169121.
- Armed SWEEP_LIST_SLEEP_ACTIVATION on LTC:testnet at 5206175.
- Armed SWEEP_LIST_SLEEP_ACTIVATION on DOGE:testnet at 68219171.
- Armed VM_ALLOCATION_METER_ACTIVATION on BTC:mainnet at 982272.
- Armed VM_ALLOCATION_METER_ACTIVATION on LTC:mainnet at 3238988.
- Armed VM_ALLOCATION_METER_ACTIVATION on DOGE:mainnet at 6520420.
- Armed VM_ALLOCATION_METER_ACTIVATION on BTC:testnet at 169121.
- Armed VM_ALLOCATION_METER_ACTIVATION on LTC:testnet at 5206175.
- Armed VM_ALLOCATION_METER_ACTIVATION on DOGE:testnet at 68219171.
- Armed VM_MATH_EXACT_ARITH_ACTIVATION on BTC:mainnet at 982272.
- Armed VM_MATH_EXACT_ARITH_ACTIVATION on LTC:mainnet at 3238988.
- Armed VM_MATH_EXACT_ARITH_ACTIVATION on DOGE:mainnet at 6520420.
- Armed VM_MATH_EXACT_ARITH_ACTIVATION on BTC:testnet at 169121.
- Armed VM_MATH_EXACT_ARITH_ACTIVATION on LTC:testnet at 5206175.
- Armed VM_MATH_EXACT_ARITH_ACTIVATION on DOGE:testnet at 68219171.
- Armed VM_NATIVE_DEPTH_ACTIVATION on BTC:mainnet at 982272.
- Armed VM_NATIVE_DEPTH_ACTIVATION on LTC:mainnet at 3238988.
- Armed VM_NATIVE_DEPTH_ACTIVATION on DOGE:mainnet at 6520420.
- Armed VM_NATIVE_DEPTH_ACTIVATION on BTC:testnet at 169121.
- Armed VM_NATIVE_DEPTH_ACTIVATION on LTC:testnet at 5206175.
- Armed VM_NATIVE_DEPTH_ACTIVATION on DOGE:testnet at 68219171.
- Armed VM_PAYABLE_ADDRESS_ACTIVATION on BTC:mainnet at 982272.
- Armed VM_PAYABLE_ADDRESS_ACTIVATION on LTC:mainnet at 3238988.
- Armed VM_PAYABLE_ADDRESS_ACTIVATION on DOGE:mainnet at 6520420.
- Armed VM_PAYABLE_ADDRESS_ACTIVATION on BTC:testnet at 169121.
- Armed VM_PAYABLE_ADDRESS_ACTIVATION on LTC:testnet at 5206175.
- Armed VM_PAYABLE_ADDRESS_ACTIVATION on DOGE:testnet at 68219171.
- Armed VOTE_DECIDE_HORIZON_ACTIVATION on BTC:mainnet at 982272.
- Armed VOTE_DECIDE_HORIZON_ACTIVATION on LTC:mainnet at 3238988.
- Armed VOTE_DECIDE_HORIZON_ACTIVATION on DOGE:mainnet at 6520420.
- Armed VOTE_DECIDE_HORIZON_ACTIVATION on BTC:testnet at 169121.
- Armed VOTE_DECIDE_HORIZON_ACTIVATION on LTC:testnet at 5206175.
- Armed VOTE_DECIDE_HORIZON_ACTIVATION on DOGE:testnet at 68219171.
- Armed ATOMIC_FEE_RATE_POLICY_ACTIVATION on BTC:mainnet at 982272.
- Armed ATOMIC_FEE_RATE_POLICY_ACTIVATION on LTC:mainnet at 3238988.
- Armed ATOMIC_FEE_RATE_POLICY_ACTIVATION on DOGE:mainnet at 6520420.
- Armed ATOMIC_FEE_RATE_POLICY_ACTIVATION on BTC:testnet at 169121.
- Armed ATOMIC_FEE_RATE_POLICY_ACTIVATION on LTC:testnet at 5206175.
- Armed ATOMIC_FEE_RATE_POLICY_ACTIVATION on DOGE:testnet at 68219171.
- Armed CHUNK_REVEAL_POLICY_ACTIVATION on BTC:mainnet at 982272.
- Armed CHUNK_REVEAL_POLICY_ACTIVATION on LTC:mainnet at 3238988.
- Armed CHUNK_REVEAL_POLICY_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CHUNK_REVEAL_POLICY_ACTIVATION on BTC:testnet at 169121.
- Armed CHUNK_REVEAL_POLICY_ACTIVATION on LTC:testnet at 5206175.
- Armed CHUNK_REVEAL_POLICY_ACTIVATION on DOGE:testnet at 68219171.
- Armed CPFP_DESCRIPTOR_PARITY_ACTIVATION on BTC:mainnet at 982272.
- Armed CPFP_DESCRIPTOR_PARITY_ACTIVATION on LTC:mainnet at 3238988.
- Armed CPFP_DESCRIPTOR_PARITY_ACTIVATION on DOGE:mainnet at 6520420.
- Armed CPFP_DESCRIPTOR_PARITY_ACTIVATION on BTC:testnet at 169121.
- Armed CPFP_DESCRIPTOR_PARITY_ACTIVATION on LTC:testnet at 5206175.
- Armed CPFP_DESCRIPTOR_PARITY_ACTIVATION on DOGE:testnet at 68219171.
- Editing a long address list reads and writes its addresses in bulk.

### Added

- Bound contract work per block to 100, 25 and 10 million units on Bitcoin, Litecoin and Dogecoin, with at most 100 emissions per transaction.
- Refuse contract-emitted AIRDROP, DIVIDEND, CALLBACK and SWEEP actions whose state work is not safely bounded, without changing wallet-submitted actions.
- Check contract-emitted token policy lists with indexed point membership instead of loading complete lists.
- Charge 15,000 work units for each contract ORDER match after the first.
- Refuse new binding-poll callbacks and cross-chain contract calls at the same heights while allowing already-open work to finish.

### Fixed

- Open orders and swaps are matched to an edited address list by its number.
- Orders waiting on native-coin payments now finish their cancellation or expiry after the final payment outcome.
- XCHAIN-funded contract calls and constructors now receive only the gas their starting balance can pay for.
- An action with a version number outside the stored range is recorded without a version.
- Contract parameters longer than their column are left out of the execution row.
- Poll deposits and attestation request fees are recorded under the address that paid them.
- A whole number is stored as the number it names, in every accepted spelling.
- Refuse a vote or poll whose poll or contract number cannot be read.
- A refused contract stake, unstake or delegation that names no contract in range is recorded with contract 0.
- Refuse a token issue with malformed decimals.
- A refused deposit or withdrawal is recorded without a token when its name has unprintable characters.
- An amount or preference outside the number range is read as 0.
- Refuse a cross-chain order or swap asking for an amount longer than its column.
- A cross-chain offer whose amount is not a plain positive number is no longer sent to the hub.
- Long token amounts are read in time that grows with their length, with the same result.
- The legs of a transfer or burn past the last stored position share that position.
- Release the tokens of every open swap in a sweep.
- Mainnet refuses new cross-chain orders and swaps from the release heights.
- The open-offer list the hubs read is empty on mainnet from the same heights, so no new cross-chain match is signed.
- A token issue naming its list in a padded number is stored with that list.
- Refuse to bind a controller named by a malformed contract number.
- A malformed number in a contract publish or data request is read as the value its column holds.
- The stored text of a refused action that a contract emitted is cut to its column.
- Refuse a chunked contract publish with an unreadable code hash.
- Refuse a chunked contract publish paid in native coin whose constructor would run before every chunk is on chain.
- Final chunked contract quotes include the assembled-source charge paid in XCHAIN.

## [1.0.10] - 2026-12-22

### Changed

- Move the mainnet anchor row-root activation heights earlier so single-transaction anchors switch on sooner.

## [1.0.9] - 2026-12-21

### Added

- Indexers accept row-root anchor archives and recover anchored archive row roots.
- Indexers mirror the anchored row store as optional hub feed tables and re-derive each batch before mirroring.

### Changed

- Set the anchor row-root activation heights for the 1.0.9 roll.
- SEND, BATCH and LIST tables are keyed by own key from the row-root activation.
- Mainnet hub sync seeds on each validator's published port, and mirrored capability rows are proven in batches.

### Fixed

- Mirrored anchored leaves whose row key the row does not derive are refused.
- Recovery price tombstones are guarded against keys no earlier batch carried.

## [1.0.6] - 2026-12-19

### Changed

- Remove the per-transaction recipient cap while preserving released activation history.
- End the testnet recipient limit ahead of each observed chain tip.

### Fixed

- Keep malformed SEND handling history preserving across the split destination checks.

## [1.0.5] - 2026-12-17

### Added

- Mainnet validator qualification counts only the five launch keys from BTC block 980,200 until a later release lifts the limit.

### Changed

- Bitcoin chain-era attestation responses are unarmed on mainnet, which keeps the mirror path.

## [1.0.4] - 2026-12-15

### Added

- The image bundles the BTC 980,200 and DOGE 6,498,500 genesis ledgers and dumps.

### Changed

- Mainnet genesis moves to BTC block 980,200 and DOGE block 6,498,500.

## [1.0.3] - 2026-12-14

### Added

- Strict price reads apply a landed median bound behind a new activation row.
- Hub pushes and their retractions carry a PRICE batch admission row behind a new activation.
- Ledger writers merge staged legs by their stored tick and address ids behind a new activation.

### Changed

- Every SEND leg requires a destination once its activation row arms.
- Landed times publish at the median clock, and an indexer with a hub database requires the mirror.
- An indexer verifies the decoder schema without creating it.
- A future-stamped block's landing wait is logged once instead of on every attempt.

## [1.0.2] - 2026-12-10

### Fixed

- Latest-anchor reads include v3 folded checkpoint sections and exclude rows without a chain.
- Applied bridge-policy lookups return no snapshot before querying when origin or tick text cannot fit utf8mb3.
- Public exact EXECUTE and mandatory-native BATCH quotes hold the transaction mutex for at most 2500 ms, and internal waiters outrank queued public quotes.

## [1.0.1] - 2026-12-06

### Fixed

- The mainnet prelaunch gate admits the operator's exchange addresses as seed sources.

## [1.0.0] - 2026-12-05

### Added
- The prelaunch address list and the mainnet validator set are filled in.
- The indexer mainnet protocol canon is armed from genesis.
- The SPV state sub-trees arm on mainnet at key collation.
- Mainnet gates sit above genesis and at their dependency heights.
- The new activation gates of this release are armed at mainnet genesis and at their testnet heights.
- Prelaunch launch admission is proven against the pinned sources.
- The mainnet GAS seed source is pinned.
- The signing-key proof gate is armed at mainnet genesis and at the release testnet heights.
- The armed VM map includes the ToNumber size meter.

### Changed
- A getlatestanchor JSON-RPC read is added.
- An opt-in SQL statement tally is added.
- Multi-leg SEND reads and writes are batched.
- Registry-driven boundary tests are added.
- Tests are neutral to arming and generated pins are refreshed.

### Fixed
- Fee quote dry runs use their own VM so a timed-out quote cannot hold the block worker.
- A held address no longer starves hub push delivery.
- Batch fee quotes carry sequential fees and quote mandatory native fees in order.
- VM balance snapshots render in fixed notation.
- BRIDGED stays out of BTC testnet token info before block 152738.
- BTC testnet state roots keep to the 5006 decoder reorg depth.
- Reorg retractions that a hub could never apply are dropped.
- Price mirror repage drains are serialized.
- Latest anchor ties break by action and section index.
- Boot-time tables are verified before migrations run.
- Legacy dispatch quorum counts the full distinct capability set.
- The block watchdog logs an abandoned block pass only after a real timeout.
- Stall grace boundaries are preserved across rollback transitions.
- ATTEST mirror requests are scanned in pinned laps over local rows.
- An empty XCALL limit field is stored as NULL.
- MariaDB double-dash comment syntax is honored.
- Unhealed schema drift skips are reported.
- State commitment bulk proof work is bounded.
- Revived cross-chain signatures include their reorg generation while historical pre-cutover pairs stay exempt from false slashing.
- Delegation materialization reads each block's set once and selects every slot's latest active row with a ranked window.

### Security
- Indexer resources are bounded and new consensus refusals are armed at mainnet genesis and at the release testnet heights.
- XORACLE SLASH pairs whose admission tails name different rounds are rejected.
- Holder-independent DIVIDEND and CALLBACK failures are rejected before the full holder history is read.
- Keyless fee quotes refuse metered EXECUTE and need an explicit exact flag before any dry run.
- Each API key has its own rate-limit budget.
- Hostile-wire echo lines are capped in halt and agreement sweeps.
- Log scrubbing now covers headers objects and more secret shapes.
- Validators must sign a KEY_PROOF with their own signing key for STAKE and DELEGATE.
- Contract stake snapshot reads charge gas for every row loaded.

## [0.28.1] - 2026-11-22

### Fixed
- Moved the BTC testnet capability snapshot proof activation to block 162900 so the testnet indexer boots on its existing database.

## [0.28.0] - 2026-11-22

### Added
- Added uncapped multipart FILE indexing for up to 65,535 parts with incremental assembly and bounded indexed reads.
- Accepted multipart FILE manifests in formats 1 and 2, with manifest, part and completion storage and automatic schema migrations.
- Added EXECUTE_NATIVE_METERED_GAS_ACTIVATION to meter native-paid EXECUTE gas from its fee output; it ships unarmed on testnet and mainnet.

### Changed
- Armed multipart FILE on testnet while leaving mainnet unarmed, with transaction cost as the practical file-size limit.
- Moved the CAPABILITY_SNAPSHOT_PROOF_ACTIVATION gate to the testnet tip on BTC testnet, with mainnet unarmed.
- Armed STATE_KEY_STORABLE, ORDER_GET_ADDRESS_COIN, STATE_VALUE_ASTRAL_ESCAPE and LINT_REGEX_GROUP_DEPTH on testnet only.
- Refused contract state keys the indexer cannot store under the new storability rule, on testnet only.
- Armed CAPABILITY_SNAPSHOT_PROOF_ACTIVATION on BTC:testnet at 162658.

### Fixed
- Answered malformed JSON-RPC calls, empty batches, rate-limit refusals and oversized legal payloads with proper JSON-RPC errors.
- Made stored wire values fit their database columns and refused valid actions whose values cannot be stored.
- Kept block processing alive across bounded statement timeouts and strengthened hub mirror bootstrap and drain recovery.
- Ran batched balance reads without MariaDB subquery caching so collation-equivalent keys cannot share sums.
- Corrected multi-destination SEND preflight so any refused leg makes the overall transfer invalid.

### Security
- Updated vulnerable runtime and development dependencies, including express, express-rate-limit, ws, mariadb, zod, qs, serialize-javascript and minimatch.

## [0.27.7] - 2026-11-02

### Fixed
- A token issue with a hexadecimal, binary or octal mint window can no longer halt an indexer.

## [0.27.6] - 2026-11-02

### Fixed
- One transaction can no longer halt an indexer through a hexadecimal, binary or octal number in an integer field.

## [0.27.5] - 2026-11-01

### Fixed
- One transaction can no longer halt an indexer through a vote, attestation, price or stake value its columns cannot store.

## [0.27.4] - 2026-11-01

### Fixed
- One transaction can no longer halt an indexer through an out-of-range or over-long field.

## [0.27.3] - 2026-11-01

### Fixed
- One transaction can no longer halt an indexer through an out-of-range contract gas limit.

## [0.27.2] - 2026-11-01

### Fixed
- One transaction can no longer halt an indexer through an over-long contract verdict or a file type.

## [0.27.1] - 2026-11-01

### Fixed
- A transaction with an address field MariaDB cannot store, such as one holding an emoji, is now recorded as invalid instead of halting the indexer at its block.

## [0.27.0] - 2026-11-01

### Added
- Added checkpoint supersession, boot-time retroactive replay with durable witness phases, and per-chain retroactive replay caps.
- Added the archive roll-call presence, checkpoint supersede and LTC admission margin gates, plus same-token offer refusal and ticker normalization behind gates.
- Added two automatic migrations: the full-tick ticker key and the checkpoint supersede columns.

### Changed
- Armed eight testnet gates, including checkpoint supersede and equal-price oldest-first matching, with mainnet left unarmed.
- Re-pinned the expected VM consensus runtime to epoch 8 on the pinned Node 22 patch and reuse the VM snapshot across forward blocks.
- Armed ARCHIVE_ROLLCALL_PRESENCE_ACTIVATION on BTC:testnet at 158557.
- Armed ARCHIVE_ROLLCALL_PRESENCE_ACTIVATION on LTC:testnet at 4949697.
- Armed ARCHIVE_ROLLCALL_PRESENCE_ACTIVATION on DOGE:testnet at 68035864.
- Armed CHECKPOINT_SUPERSEDE_ACTIVATION on BTC:testnet at 158557.
- Armed CHECKPOINT_SUPERSEDE_ACTIVATION on LTC:testnet at 4949697.
- Armed CHECKPOINT_SUPERSEDE_ACTIVATION on DOGE:testnet at 68035864.
- Armed ADMIT_CHAIN_MARGIN_ACTIVATION on LTC:testnet at 4949697.
- Armed MATCH_EQUAL_PRICE_OLDEST_FIRST on BTC:testnet at 158557.
- Armed MATCH_EQUAL_PRICE_OLDEST_FIRST on LTC:testnet at 4949697.
- Armed MATCH_EQUAL_PRICE_OLDEST_FIRST on DOGE:testnet at 68035864.
- Armed DIVIDEND_EMPTY_ALLOW_LIST_DENIES_ACTIVATION on BTC:testnet at 158557.
- Armed DIVIDEND_EMPTY_ALLOW_LIST_DENIES_ACTIVATION on LTC:testnet at 4949697.
- Armed DIVIDEND_EMPTY_ALLOW_LIST_DENIES_ACTIVATION on DOGE:testnet at 68035864.
- Armed AIRDROP_ZERO_LEGS_OMITTED_ACTIVATION on BTC:testnet at 158557.
- Armed AIRDROP_ZERO_LEGS_OMITTED_ACTIVATION on LTC:testnet at 4949697.
- Armed AIRDROP_ZERO_LEGS_OMITTED_ACTIVATION on DOGE:testnet at 68035864.
- Armed TICK_NORMALIZE_ACTIVATION on BTC:testnet at 158557.
- Armed TICK_NORMALIZE_ACTIVATION on LTC:testnet at 4949697.
- Armed TICK_NORMALIZE_ACTIVATION on DOGE:testnet at 68035864.
- Armed SAME_TOKEN_OFFER_REFUSAL_ACTIVATION on BTC:testnet at 158557.
- Armed SAME_TOKEN_OFFER_REFUSAL_ACTIVATION on LTC:testnet at 4949697.
- Armed SAME_TOKEN_OFFER_REFUSAL_ACTIVATION on DOGE:testnet at 68035864.

### Fixed
- A short database outage no longer makes the block loop exit, and write faults during rollback or replay now exit with a clear report.
- Hub mirror bootstrap retries failed pages in place, certifies barriers per table, and batches price snapshot and capability proof reads.
- API reads validate JSON-RPC parameters before touching the database and refuse compressed request bodies.
- Market and order reads were reworked into cheaper queries, and quote and dry-run answers were corrected.
- Airdrop settlement now records the summed fee when several legs pay from the XCHAIN balance, and bridge, coinpay and send validation were tightened.
- Readiness, health and status endpoints report chain tip, stall and advance state more accurately, and a failed reorg health read is now logged.
- Hub mirror capability proof and flush paths, plus the migration checks and ticker policy, were hardened.

## [0.26.3] - 2026-10-23

### Changed
- Re-pinned BATCH_AIRDROP_LEG_WEIGHT_ACTIVATION on LTC:testnet to 4930117.
- Re-pinned BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION on LTC:testnet to 4930117.
- Re-pinned TICK_CACHE_NULL_PROTOTYPE_ACTIVATION on LTC:testnet to 4930117.
- Re-pinned AIRDROP_NATIVE_FEE_TALLY_ROLLBACK_ACTIVATION on LTC:testnet to 4930117.
- Re-pinned GUARD_EMITTED_HOST_DISCRIMINATOR_ACTIVATION on LTC:testnet to 4930117.
- Re-pinned ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION on LTC:testnet to 4930117.

## [0.26.2] - 2026-10-21

### Changed
- Armed on testnet the seven gates the previous release shipped unarmed, at the heights below; no code path changes.
- Armed BATCH_AIRDROP_LEG_WEIGHT_ACTIVATION on BTC:testnet at 157295.
- Armed BATCH_AIRDROP_LEG_WEIGHT_ACTIVATION on LTC:testnet at 4931000.
- Armed BATCH_AIRDROP_LEG_WEIGHT_ACTIVATION on DOGE:testnet at 68015000.
- Armed BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION on BTC:testnet at 157295.
- Armed BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION on LTC:testnet at 4931000.
- Armed BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION on DOGE:testnet at 68015000.
- Armed TICK_CACHE_NULL_PROTOTYPE_ACTIVATION on BTC:testnet at 157295.
- Armed TICK_CACHE_NULL_PROTOTYPE_ACTIVATION on LTC:testnet at 4931000.
- Armed TICK_CACHE_NULL_PROTOTYPE_ACTIVATION on DOGE:testnet at 68015000.
- Armed AIRDROP_NATIVE_FEE_TALLY_ROLLBACK_ACTIVATION on BTC:testnet at 157295.
- Armed AIRDROP_NATIVE_FEE_TALLY_ROLLBACK_ACTIVATION on LTC:testnet at 4931000.
- Armed AIRDROP_NATIVE_FEE_TALLY_ROLLBACK_ACTIVATION on DOGE:testnet at 68015000.
- Armed GUARD_EMITTED_HOST_DISCRIMINATOR_ACTIVATION on BTC:testnet at 157295.
- Armed GUARD_EMITTED_HOST_DISCRIMINATOR_ACTIVATION on LTC:testnet at 4931000.
- Armed GUARD_EMITTED_HOST_DISCRIMINATOR_ACTIVATION on DOGE:testnet at 68015000.
- Armed ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION on BTC:testnet at 157295.
- Armed ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION on LTC:testnet at 4931000.
- Armed ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION on DOGE:testnet at 68015000.
- Armed ISSUE_CARET_TICK_NO_CREATE on BTC:testnet at 1792674000.
- Armed ISSUE_CARET_TICK_NO_CREATE on LTC:testnet at 1792674000.
- Armed ISSUE_CARET_TICK_NO_CREATE on DOGE:testnet at 1792674000.
- Refused compressed request bodies on the API with 415, since the indexer stays on its pinned Node 22.23.2 runtime until a coordinated fleet-engine change moves it.

## [0.26.1] - 2026-10-21

### Added
- Stored one row per valid ROLLCALL action in the new rollcall_actions table.
- Registered seven new consensus gates, all unarmed on testnet and mainnet in this release.
- Shipped the operator reading scripts in the indexer image, with net balance and VM snapshot measurement tools.

### Changed
- Cached the VM cross-chain snapshot across blocks with rollback invalidation.
- Read touched keys' net balances in one batched query per block.
- Let an existing child token be edited without the parent owner.

### Fixed
- Read u64 order, swap, dispenser, coinpay and bet values without precision loss.
- Rejected COOLDOWN_BLOCKS above 4294967295 at ISSUE v6 and ADDRESS v1 binds.
- Stopped price recovery trusting unsigned price columns.

### Removed
- Stopped exporting helpers no other module reads.

## [0.26.0] - 2026-10-20

### Added
- Proved a DOGE- or LTC-origin bridge escrow at the checkpoint after the hub's BTC anchor.
- Added the attestation response batch lookup index.

### Changed
- Armed exact-integer wire fields on regtest from genesis by default.
- Wired the legacy anchor reward pins into derivation.
- Bounded capability proof waits to observed holds and released quiet call barriers on stream progress.
- Disclosed batch preflight payment totals.
- Armed BRIDGE_ESCROW_ANCHOR_MATCH_ACTIVATION on BTC:testnet at 157235.
- Armed BRIDGE_ESCROW_ANCHOR_MATCH_ACTIVATION on LTC:testnet at 4930600.
- Armed BRIDGE_ESCROW_ANCHOR_MATCH_ACTIVATION on DOGE:testnet at 68012800.

### Fixed
- Released a diverged escrow proof once the checkpoint stream has stopped.
- Failed closed on an incomplete checkpoint twin.
- Guarded archive head re-issue and fixed barrier, dry-run and fee paths.

## [0.25.0] - 2026-10-18

### Added
- Added the capability snapshot proof check with a pinned trust set and a stake proof RPC, deferred on every network for this train.
- Added the checkpoint sequence binding, stake collation, attest callback batch position, airdrop fee tally and unstake journal activations.
- Added the chunk reassembly parent status and host fault halt activations and mirrored the three VM string meter activations.
- Published the train activation in status and classified a train activation halt as degraded.

### Changed
- Armed all of these on testnet and left them unarmed on mainnet.
- Retired the long-live price, archive, index map, relay, dispenser, oracle and consolidation gates.
- Added optional archive status journaling, a dispenser status index and ledger address tick amount indexes.
- Guarded automatic migrations on declared unique keys and utf8mb4 widening on legacy row formats.
- Armed HOST_FAULT_HALT_ACTIVATION on BTC:testnet at 157073.
- Armed HOST_FAULT_HALT_ACTIVATION on LTC:testnet at 4928460.
- Armed HOST_FAULT_HALT_ACTIVATION on DOGE:testnet at 68009330.
- Armed REASSEMBLE_CHUNK_PARENT_STATUS_ACTIVATION on BTC:testnet at 157073.
- Armed REASSEMBLE_CHUNK_PARENT_STATUS_ACTIVATION on LTC:testnet at 4928460.
- Armed REASSEMBLE_CHUNK_PARENT_STATUS_ACTIVATION on DOGE:testnet at 68009330.
- Armed UNSTAKE_DELEGATED_ROW_JOURNAL_ACTIVATION on BTC:testnet at 157073.
- Armed UNSTAKE_DELEGATED_ROW_JOURNAL_ACTIVATION on LTC:testnet at 4928460.
- Armed UNSTAKE_DELEGATED_ROW_JOURNAL_ACTIVATION on DOGE:testnet at 68009330.
- Armed ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION on BTC:testnet at 157073.
- Armed ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION on LTC:testnet at 4928460.
- Armed ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION on DOGE:testnet at 68009330.
- Armed ACTIVE_STAKE_COLLATION_ACTIVATION on BTC:testnet at 157073.
- Armed ACTIVE_STAKE_COLLATION_ACTIVATION on LTC:testnet at 4928460.
- Armed ACTIVE_STAKE_COLLATION_ACTIVATION on DOGE:testnet at 68009330.
- Armed ATTEST_CALLBACK_BATCH_POSITION_ACTIVATION on BTC:testnet at 157073.
- Armed ATTEST_CALLBACK_BATCH_POSITION_ACTIVATION on LTC:testnet at 4928460.
- Armed ATTEST_CALLBACK_BATCH_POSITION_ACTIVATION on DOGE:testnet at 68009330.
- Armed AIRDROP_NATIVE_FEE_TALLY_ACTIVATION on BTC:testnet at 157073.
- Armed AIRDROP_NATIVE_FEE_TALLY_ACTIVATION on LTC:testnet at 4928460.
- Armed AIRDROP_NATIVE_FEE_TALLY_ACTIVATION on DOGE:testnet at 68009330.
- Armed STRING_RECEIVER_METER on BTC:testnet at 1792454400.
- Armed STRING_RECEIVER_METER on LTC:testnet at 1792454400.
- Armed STRING_RECEIVER_METER on DOGE:testnet at 1792454400.
- Armed STRING_RESULT_METER on BTC:testnet at 1792454400.
- Armed STRING_RESULT_METER on LTC:testnet at 1792454400.
- Armed STRING_RESULT_METER on DOGE:testnet at 1792454400.
- Armed TOSTRING_SIZE_METER on BTC:testnet at 1792454400.
- Armed TOSTRING_SIZE_METER on LTC:testnet at 1792454400.
- Armed TOSTRING_SIZE_METER on DOGE:testnet at 1792454400.

### Fixed
- Restored the journaled archive status on reorg, skipped unused supply queries, and handled epoch rate-limit resets and bounded queue holds.

## [0.24.0] - 2026-10-17

### Added
- Added the mainnet launch gate with prelaunch seed sources and a consensus dependency boot gate.
- Added remote token pin admission, the order-match price cross and nested execute gas sum gates behind activation heights.
- Added a balance delta mode, off by default, that collects and can apply per-block balance deltas.
- Added a price landing wait stall class and indexed per-block anchor and checkpoint reads.

### Changed
- Raised the hub mirror schema version and re-paged in-place hub mirror tables on reconnect.
- Bounded the policy barrier by the follower stamp window and classified height-watermarked mirror validity tables.
- Mirrored the new xchain-vm activations and added a readiness signal.
- Armed ORDER_MATCH_PRICE_CROSS_ACTIVATION on BTC:testnet at 156908.
- Armed ORDER_MATCH_PRICE_CROSS_ACTIVATION on LTC:testnet at 4927400.
- Armed ORDER_MATCH_PRICE_CROSS_ACTIVATION on DOGE:testnet at 68005165.
- Armed REMOTE_TOKEN_ADMISSION_ACTIVATION on BTC:testnet at 156908.
- Armed REMOTE_TOKEN_ADMISSION_ACTIVATION on LTC:testnet at 4927400.
- Armed REMOTE_TOKEN_ADMISSION_ACTIVATION on DOGE:testnet at 68005165.
- Armed GAS_CEILING_EXHAUSTED_ACTIVATION on BTC:testnet at 156908.
- Armed GAS_CEILING_EXHAUSTED_ACTIVATION on LTC:testnet at 4927400.
- Armed GAS_CEILING_EXHAUSTED_ACTIVATION on DOGE:testnet at 68005165.
- Armed RESOURCE_FAULT_SIGNAL_ACTIVATION on BTC:testnet at 156908.
- Armed RESOURCE_FAULT_SIGNAL_ACTIVATION on LTC:testnet at 4927400.
- Armed RESOURCE_FAULT_SIGNAL_ACTIVATION on DOGE:testnet at 68005165.
- Armed HOST_ERROR_STACK_STRIP_ACTIVATION on BTC:testnet at 156908.
- Armed HOST_ERROR_STACK_STRIP_ACTIVATION on LTC:testnet at 4927400.
- Armed HOST_ERROR_STACK_STRIP_ACTIVATION on DOGE:testnet at 68005165.
- Armed JSON_STRINGIFY_REENTRY_ACTIVATION on BTC:testnet at 156908.
- Armed JSON_STRINGIFY_REENTRY_ACTIVATION on LTC:testnet at 4927400.
- Armed JSON_STRINGIFY_REENTRY_ACTIVATION on DOGE:testnet at 68005165.
- Armed NATIVE_STACK_TERMINAL_ACTIVATION on BTC:testnet at 156908.
- Armed NATIVE_STACK_TERMINAL_ACTIVATION on LTC:testnet at 4927400.
- Armed NATIVE_STACK_TERMINAL_ACTIVATION on DOGE:testnet at 68005165.
- Armed VOTE_SETTLEMENT_EXACT_ACTIVATION on BTC:testnet at 156908.
- Armed VOTE_SETTLEMENT_EXACT_ACTIVATION on LTC:testnet at 4927400.
- Armed VOTE_SETTLEMENT_EXACT_ACTIVATION on DOGE:testnet at 68005165.
- Armed SETTLEMENT_BOUNDS_ACTIVATION on BTC:testnet at 156908.
- Armed SETTLEMENT_BOUNDS_ACTIVATION on LTC:testnet at 4927400.
- Armed SETTLEMENT_BOUNDS_ACTIVATION on DOGE:testnet at 68005165.
- Armed PASS_PROGRESS_RETIREMENT_ACTIVATION on BTC:testnet at 156908.
- Armed PASS_PROGRESS_RETIREMENT_ACTIVATION on LTC:testnet at 4927400.
- Armed PASS_PROGRESS_RETIREMENT_ACTIVATION on DOGE:testnet at 68005165.
- Armed SLASH_HISTORICAL_SET_ACTIVATION on BTC:testnet at 156908.
- Armed SLASH_HISTORICAL_SET_ACTIVATION on LTC:testnet at 4927400.
- Armed SLASH_HISTORICAL_SET_ACTIVATION on DOGE:testnet at 68005165.
- Armed ANCHOR_REWARD_COPY_SELECTION_ACTIVATION on BTC:testnet at 156908.
- Armed ANCHOR_REWARD_COPY_SELECTION_ACTIVATION on LTC:testnet at 4927400.
- Armed ANCHOR_REWARD_COPY_SELECTION_ACTIVATION on DOGE:testnet at 68005165.
- Armed TOKEN_SUPPLY_REPRESENTATION_ACTIVATION on BTC:testnet at 156908.
- Armed TOKEN_SUPPLY_REPRESENTATION_ACTIVATION on LTC:testnet at 4927400.
- Armed TOKEN_SUPPLY_REPRESENTATION_ACTIVATION on DOGE:testnet at 68005165.
- Armed DISPENSER_FIAT_PRICING_ACTIVATION on BTC:testnet at 156908.
- Armed DISPENSER_FIAT_PRICING_ACTIVATION on LTC:testnet at 4927400.
- Armed DISPENSER_FIAT_PRICING_ACTIVATION on DOGE:testnet at 68005165.
- Armed BRIDGE_POLICY_APPLY_ORDER_ACTIVATION on BTC:testnet at 156908.
- Armed BRIDGE_POLICY_APPLY_ORDER_ACTIVATION on LTC:testnet at 4927400.
- Armed BRIDGE_POLICY_APPLY_ORDER_ACTIVATION on DOGE:testnet at 68005165.
- Armed VM_EMISSION_AMOUNT_FORMAT_ACTIVATION on BTC:testnet at 156908.
- Armed VM_EMISSION_AMOUNT_FORMAT_ACTIVATION on LTC:testnet at 4927400.
- Armed VM_EMISSION_AMOUNT_FORMAT_ACTIVATION on DOGE:testnet at 68005165.
- Armed EXECUTE_FEE_CAP_ACTIVATION on BTC:testnet at 156908.
- Armed EXECUTE_FEE_CAP_ACTIVATION on LTC:testnet at 4927400.
- Armed EXECUTE_FEE_CAP_ACTIVATION on DOGE:testnet at 68005165.
- Armed VOTE_V3_TICK_EXISTENCE_ACTIVATION on BTC:testnet at 156908.
- Armed VOTE_V3_TICK_EXISTENCE_ACTIVATION on LTC:testnet at 4927400.
- Armed VOTE_V3_TICK_EXISTENCE_ACTIVATION on DOGE:testnet at 68005165.
- Armed MATCH_ORIGIN_OPEN_ACTIVATION on BTC:testnet at 156908.
- Armed MATCH_ORIGIN_OPEN_ACTIVATION on LTC:testnet at 4927400.
- Armed MATCH_ORIGIN_OPEN_ACTIVATION on DOGE:testnet at 68005165.
- Armed VM_LINT_SYNTAX_DEPTH_ACTIVATION on BTC:testnet at 156908.
- Armed VM_LINT_SYNTAX_DEPTH_ACTIVATION on LTC:testnet at 4927400.
- Armed VM_LINT_SYNTAX_DEPTH_ACTIVATION on DOGE:testnet at 68005165.
- Armed NESTED_EXECUTE_GAS_SUM_ACTIVATION on BTC:testnet at 156908.
- Armed NESTED_EXECUTE_GAS_SUM_ACTIVATION on LTC:testnet at 4927400.
- Armed NESTED_EXECUTE_GAS_SUM_ACTIVATION on DOGE:testnet at 68005165.
- Armed EMISSION_DEPTH_EXECUTE_ONLY on BTC:testnet at 1792303200.
- Armed EMISSION_DEPTH_EXECUTE_ONLY on LTC:testnet at 1792303200.
- Armed EMISSION_DEPTH_EXECUTE_ONLY on DOGE:testnet at 1792303200.
- Armed ARCHIVE_REPLAY_WRAPPER_WATERMARK on BTC:testnet at 1792303200.
- Armed ARCHIVE_REPLAY_WRAPPER_WATERMARK on LTC:testnet at 1792303200.
- Armed ARCHIVE_REPLAY_WRAPPER_WATERMARK on DOGE:testnet at 1792303200.
- Armed LEGACY_ANCHOR_REWARD_PIN on BTC:testnet at 1792303200.
- Armed LEGACY_ANCHOR_REWARD_PIN on LTC:testnet at 1792303200.
- Armed LEGACY_ANCHOR_REWARD_PIN on DOGE:testnet at 1792303200.
- Armed GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS on BTC:testnet at 1792303200.
- Armed GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS on LTC:testnet at 1792303200.
- Armed GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS on DOGE:testnet at 1792303200.
- Armed HOST_CALL_BOUNDS on BTC:testnet at 1792303200.
- Armed HOST_CALL_BOUNDS on LTC:testnet at 1792303200.
- Armed HOST_CALL_BOUNDS on DOGE:testnet at 1792303200.
- Armed PER_ELEMENT_METER on BTC:testnet at 1792303200.
- Armed PER_ELEMENT_METER on LTC:testnet at 1792303200.
- Armed PER_ELEMENT_METER on DOGE:testnet at 1792303200.
- Armed CALLBACK_ARGS_EXACT on BTC:testnet at 1792303200.
- Armed CALLBACK_ARGS_EXACT on LTC:testnet at 1792303200.
- Armed CALLBACK_ARGS_EXACT on DOGE:testnet at 1792303200.

### Fixed
- Refused actions whose amounts or indexes would store as NULL, and text amounts before the arithmetic that halted blocks.
- Kept reorg rollbacks atomic for derived projections and fixed escrow shadow journal batch replay.

## [0.23.3] - 2026-10-21

### Security
- Refused request bodies with a Brotli Content-Encoding with HTTP 415 before any body parser runs.

### Changed
- Built from v0.23.0, so the v0.23.1 and v0.23.2 fixes are not included.

## [0.23.2] - 2026-10-14

### Fixed
- An ownership dispense now writes the ownership-transfer ledger row with the block fields of the paying transaction.

## [0.23.1] - 2026-10-13

### Fixed
- Clipped contract execution error text and method names to their column capacity so an oversized value no longer fails the block write.

## [0.23.0] - 2026-10-11

### Added
- Added mirror admission margins per chain and mirrored remote token snapshots for cross-chain trades.
- Added the registered gates for iterator and Set metering, stake snapshot decimal strings, the strict price landing and the attest relay fee.
- Added the anchor archive fold termination, BET feed list edit and cross-chain offer list export gates.
- Added gated totals keyed by the resolved tick, dispenser delays on protocol time and the dispenser refill gate.
- Added the slash window, multi-round slash exemption and publisher pair changes behind unarmed activations.
- Exposed schema readiness and hub consensus hash drift in status and health.

### Changed
- Folded the attest batch-head completion stamp into the state hash behind a flag day.
- Resolved train rules by activation height and read the oracle snapshot age in consensus seconds once armed.
- Refused auto migrations that narrow a live column and added covering indexes to the ledger tables.
- Armed ANCHOR_EMPTY_FOLD_REJECT_ACTIVATION on BTC:testnet at 156230.
- Armed ANCHOR_EMPTY_FOLD_REJECT_ACTIVATION on LTC:testnet at 4912984.
- Armed ANCHOR_EMPTY_FOLD_REJECT_ACTIVATION on DOGE:testnet at 67989993.
- Armed COOLDOWN_MATURITY_ESCROW_REVERSAL_ACTIVATION on BTC:testnet at 156230.
- Armed COOLDOWN_MATURITY_ESCROW_REVERSAL_ACTIVATION on LTC:testnet at 4912984.
- Armed COOLDOWN_MATURITY_ESCROW_REVERSAL_ACTIVATION on DOGE:testnet at 67989993.
- Armed DISPENSER_REFILL_POLICY_ACTIVATION on BTC:testnet at 156230.
- Armed DISPENSER_REFILL_POLICY_ACTIVATION on LTC:testnet at 4912984.
- Armed DISPENSER_REFILL_POLICY_ACTIVATION on DOGE:testnet at 67989993.
- Armed ATTEST_RELAY_RESPONSE_DEADLINE_ACTIVATION on BTC:testnet at 1791804379.
- Armed ATTEST_RELAY_RESPONSE_DEADLINE_ACTIVATION on LTC:testnet at 1791804379.
- Armed ATTEST_RELAY_RESPONSE_DEADLINE_ACTIVATION on DOGE:testnet at 1791804379.
- Armed BRIDGE_ROW_FIELDS_TERMINAL_ACTIVATION on BTC:testnet at 156230.
- Armed BRIDGE_ROW_FIELDS_TERMINAL_ACTIVATION on LTC:testnet at 4912984.
- Armed BRIDGE_ROW_FIELDS_TERMINAL_ACTIVATION on DOGE:testnet at 67989993.
- Armed ADMIT_CHAIN_MARGIN_ACTIVATION on DOGE:testnet at 67989993.
- Armed ATTEST_BATCH_HEAD_STATE_HASH_ACTIVATION on BTC:testnet at 156230.
- Armed ATTEST_BATCH_HEAD_STATE_HASH_ACTIVATION on LTC:testnet at 4912984.
- Armed ATTEST_BATCH_HEAD_STATE_HASH_ACTIVATION on DOGE:testnet at 67989993.
- Armed ANCHOR_PREACTIVATION_STATUS_ACTIVATION on BTC:testnet at 156230.
- Armed ANCHOR_PREACTIVATION_STATUS_ACTIVATION on LTC:testnet at 4912984.
- Armed ANCHOR_PREACTIVATION_STATUS_ACTIVATION on DOGE:testnet at 67989993.
- Armed ANCHOR_ARCHIVE_FOLD_TERM_ACTIVATION on BTC:testnet at 156230.
- Armed ANCHOR_ARCHIVE_FOLD_TERM_ACTIVATION on LTC:testnet at 4912984.
- Armed ANCHOR_ARCHIVE_FOLD_TERM_ACTIVATION on DOGE:testnet at 67989993.
- Armed CROSS_CHAIN_REMOTE_TOKEN_ACTIVATION on BTC:testnet at 156230.
- Armed CROSS_CHAIN_REMOTE_TOKEN_ACTIVATION on LTC:testnet at 4912984.
- Armed CROSS_CHAIN_REMOTE_TOKEN_ACTIVATION on DOGE:testnet at 67989993.
- Armed SEND_GATED_TOTAL_TICK_ID_ACTIVATION on BTC:testnet at 1791804379.
- Armed SEND_GATED_TOTAL_TICK_ID_ACTIVATION on LTC:testnet at 1791804379.
- Armed SEND_GATED_TOTAL_TICK_ID_ACTIVATION on DOGE:testnet at 1791804379.
- Armed PRICE_LANDED_STRICT_ACTIVATION on BTC:testnet at 156230.
- Armed PRICE_LANDED_STRICT_ACTIVATION on LTC:testnet at 4912984.
- Armed PRICE_LANDED_STRICT_ACTIVATION on DOGE:testnet at 67989993.
- Armed ATTEST_RELAY_FEE_ACTIVATION on BTC:testnet at 156230.
- Armed ATTEST_RELAY_FEE_ACTIVATION on LTC:testnet at 4912984.
- Armed ATTEST_RELAY_FEE_ACTIVATION on DOGE:testnet at 67989993.
- Armed BIGINT_SURFACE_STRIP_ACTIVATION on BTC:testnet at 156230.
- Armed BIGINT_SURFACE_STRIP_ACTIVATION on LTC:testnet at 4912984.
- Armed BIGINT_SURFACE_STRIP_ACTIVATION on DOGE:testnet at 67989993.
- Armed ACTION_ADMISSION_DISPATCHED_ONLY on BTC:testnet at 156230.
- Armed ACTION_ADMISSION_DISPATCHED_ONLY on LTC:testnet at 4912984.
- Armed ACTION_ADMISSION_DISPATCHED_ONLY on DOGE:testnet at 67989993.
- Armed VM_LINT_BANNED_WITH_ACTIVATION on BTC:testnet at 156230.
- Armed VM_LINT_BANNED_WITH_ACTIVATION on LTC:testnet at 4912984.
- Armed VM_LINT_BANNED_WITH_ACTIVATION on DOGE:testnet at 67989993.
- Armed VM_LINT_NESTING_DEPTH_ACTIVATION on BTC:testnet at 156230.
- Armed VM_LINT_NESTING_DEPTH_ACTIVATION on LTC:testnet at 4912984.
- Armed VM_LINT_NESTING_DEPTH_ACTIVATION on DOGE:testnet at 67989993.
- Armed DISPENSER_DELAY_PROTOCOL_TIME_ACTIVATION on BTC:testnet at 156230.
- Armed DISPENSER_DELAY_PROTOCOL_TIME_ACTIVATION on LTC:testnet at 4912984.
- Armed DISPENSER_DELAY_PROTOCOL_TIME_ACTIVATION on DOGE:testnet at 67989993.
- Armed BRIDGE_POLICY_REFUSAL_RECORD_ACTIVATION on BTC:testnet at 156230.
- Armed BRIDGE_POLICY_REFUSAL_RECORD_ACTIVATION on LTC:testnet at 4912984.
- Armed BRIDGE_POLICY_REFUSAL_RECORD_ACTIVATION on DOGE:testnet at 67989993.
- Armed PRICE_WIRE_TRAILING_ACTIVATION on BTC:testnet at 156230.
- Armed PRICE_WIRE_TRAILING_ACTIVATION on LTC:testnet at 4912984.
- Armed PRICE_WIRE_TRAILING_ACTIVATION on DOGE:testnet at 67989993.
- Armed ORACLE_SNAPSHOT_AGE_SECONDS_ACTIVATION on BTC:testnet at 156230.
- Armed ORACLE_SNAPSHOT_AGE_SECONDS_ACTIVATION on LTC:testnet at 4912984.
- Armed ORACLE_SNAPSHOT_AGE_SECONDS_ACTIVATION on DOGE:testnet at 67989993.
- Armed BET_FEED_LIST_EDIT_ACTIVATION on BTC:testnet at 156230.
- Armed BET_FEED_LIST_EDIT_ACTIVATION on LTC:testnet at 4912984.
- Armed BET_FEED_LIST_EDIT_ACTIVATION on DOGE:testnet at 67989993.
- Armed CROSS_CHAIN_OFFER_LIST_EXPORT on BTC:testnet at 156230.
- Armed CROSS_CHAIN_OFFER_LIST_EXPORT on LTC:testnet at 4912984.
- Armed CROSS_CHAIN_OFFER_LIST_EXPORT on DOGE:testnet at 67989993.
- Armed VM_LINT_DESTRUCTURE_ACTIVATION on BTC:testnet at 156230.
- Armed VM_LINT_DESTRUCTURE_ACTIVATION on LTC:testnet at 4912984.
- Armed VM_LINT_DESTRUCTURE_ACTIVATION on DOGE:testnet at 67989993.
- Armed EXACT_INTEGER_WIRE_FIELDS on BTC:testnet at 1791804379.
- Armed EXACT_INTEGER_WIRE_FIELDS on LTC:testnet at 1791804379.
- Armed EXACT_INTEGER_WIRE_FIELDS on DOGE:testnet at 1791804379.
- Armed ITER_SET_METER on BTC:testnet at 1791804379.
- Armed ITER_SET_METER on LTC:testnet at 1791804379.
- Armed ITER_SET_METER on DOGE:testnet at 1791804379.
- Armed SLASH_XANCPUB_PUBLISHER_PAIR on BTC:testnet at 1791804379.
- Armed SLASH_XANCPUB_PUBLISHER_PAIR on LTC:testnet at 1791804379.
- Armed SLASH_XANCPUB_PUBLISHER_PAIR on DOGE:testnet at 1791804379.
- Armed STAKE_SNAPSHOT_SLASH_WINDOW on BTC:testnet at 1791804379.
- Armed STAKE_SNAPSHOT_SLASH_WINDOW on LTC:testnet at 1791804379.
- Armed STAKE_SNAPSHOT_SLASH_WINDOW on DOGE:testnet at 1791804379.
- Armed DELEGATION_ROTATE_IN_WINDOW on BTC:testnet at 1791804379.
- Armed DELEGATION_ROTATE_IN_WINDOW on LTC:testnet at 1791804379.
- Armed DELEGATION_ROTATE_IN_WINDOW on DOGE:testnet at 1791804379.
- Armed SLASH_ATTEST_MULTIROUND_EXEMPT on BTC:testnet at 1791804379.
- Armed SLASH_ATTEST_MULTIROUND_EXEMPT on LTC:testnet at 1791804379.
- Armed SLASH_ATTEST_MULTIROUND_EXEMPT on DOGE:testnet at 1791804379.
- Armed APPLY_LENGTH_METER on BTC:testnet at 1791804379.
- Armed APPLY_LENGTH_METER on LTC:testnet at 1791804379.
- Armed APPLY_LENGTH_METER on DOGE:testnet at 1791804379.
- Armed GAS_CEILING_SUCCESS on BTC:testnet at 1791804379.
- Armed GAS_CEILING_SUCCESS on LTC:testnet at 1791804379.
- Armed GAS_CEILING_SUCCESS on DOGE:testnet at 1791804379.
- Armed DISPENSER_REFILL on BTC:testnet at 1791804379.
- Armed DISPENSER_REFILL on LTC:testnet at 1791804379.
- Armed DISPENSER_REFILL on DOGE:testnet at 1791804379.
- Armed STAKE_DELEGATED_SIGNING_KEY on BTC:testnet at 1791804379.
- Armed STAKE_DELEGATED_SIGNING_KEY on LTC:testnet at 1791804379.
- Armed STAKE_DELEGATED_SIGNING_KEY on DOGE:testnet at 1791804379.
- Armed STAKE_SNAPSHOT_DECIMAL_STRINGS on BTC:testnet at 1791804379.
- Armed STAKE_SNAPSHOT_DECIMAL_STRINGS on LTC:testnet at 1791804379.
- Armed STAKE_SNAPSHOT_DECIMAL_STRINGS on DOGE:testnet at 1791804379.

### Fixed
- Stopped slashing honest multi-round XATTEST base signatures and rejected malformed mirrored rows per row.
- Rebuilt the folded archive wrapper canonical in recovery and kept terminally refused bridge transfers from holding cap slots.
- Held the hub when every candidate reports not caught up.

## [0.22.4] - 2026-10-05

### Added
- Reported the hub push delivery frontier on getlatestblock.
- Held price-reading blocks until the hub publishes the landed batch time for that block.
- Added strict same-chain price landings behind an activation that stays unarmed.

### Fixed
- Led the bridge barrier timeout message with the admission height above activation.
- Reconnected to the next hub immediately after a hub failover.

## [0.22.0] - 2026-10-04

### Added
- Added HUB_SEED_URLS failover with shuffled network seeds, learned hubs, and pinned-mode compatibility.
- Added reconnect and stall move policies with dwell protection and fresh state after each move.
- Added per-hub delivery tracking so durable pushes reach every known hub.
- Added HUB_FEED_API_KEY authentication for read-only mirror requests.

### Changed
- Keyed mirrored rows by content and tracked drain positions independently for each connection.
- Removed local mirror identifiers from consensus reads and deterministic ordering.
- Reconciled match retractions by content after a complete certified drain.
- Released quiet mirror barriers on stream progress and exposed price batch freshness.
- Armed ORACLE_ROUND_TIME_ACTIVATION on BTC:testnet at 155158.
- Armed ORACLE_ROUND_TIME_ACTIVATION on LTC:testnet at 4907593.
- Armed ORACLE_ROUND_TIME_ACTIVATION on DOGE:testnet at 67966647.

### Fixed
- Kept configuration reads pinned while hub feeds move between candidates.

## [0.21.3] - 2026-10-03

### Added
- Added recovery for archived checkpoints, price batches, bridge transfers, and policy snapshots.
- Registered the controller custody guard and other consensus-bound flag days.
- Added shared lists, union lists, list transfer and coin-qualified list tickers.
- Enforced the hourly oracle price age at every fee consumer.

### Changed
- Indexed list names and descriptions for list reads and renames.
- Indexed hourly attestation batches only when responses are present.
- Armed ANCHOR_BUNDLE_ORDER_ACTIVATION on BTC:testnet at 155001.
- Armed ANCHOR_BUNDLE_ORDER_ACTIVATION on LTC:testnet at 4906040.
- Armed ANCHOR_BUNDLE_ORDER_ACTIVATION on DOGE:testnet at 67962387.
- Armed PRICE_V1_CANONICAL_ACTIVATION on BTC:testnet at 1791061097.
- Armed PRICE_V1_CANONICAL_ACTIVATION on LTC:testnet at 1791061097.
- Armed PRICE_V1_CANONICAL_ACTIVATION on DOGE:testnet at 1791061097.
- Armed STAKE_WEIGHT_COLLATION_ACTIVATION on BTC:testnet at 155001.
- Armed STAKE_WEIGHT_COLLATION_ACTIVATION on LTC:testnet at 4906040.
- Armed STAKE_WEIGHT_COLLATION_ACTIVATION on DOGE:testnet at 67962387.
- Armed ANCHOR_FOLD_ACTIVATION on BTC:testnet at 155001.
- Armed ANCHOR_FOLD_ACTIVATION on LTC:testnet at 4906040.
- Armed ANCHOR_FOLD_ACTIVATION on DOGE:testnet at 67962387.
- Armed ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION on BTC:testnet at 155001.
- Armed ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION on LTC:testnet at 4906040.
- Armed ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION on DOGE:testnet at 67962387.
- Armed AMOUNT_REPRESENTABILITY_ACTIVATION on BTC:testnet at 1791061097.
- Armed AMOUNT_REPRESENTABILITY_ACTIVATION on LTC:testnet at 1791061097.
- Armed AMOUNT_REPRESENTABILITY_ACTIVATION on DOGE:testnet at 1791061097.
- Armed ARCHIVE_MATCH_COUNT_ACTIVATION on BTC:testnet at 155001.
- Armed ARCHIVE_MATCH_COUNT_ACTIVATION on LTC:testnet at 4906040.
- Armed ARCHIVE_MATCH_COUNT_ACTIVATION on DOGE:testnet at 67962387.
- Armed DISPENSER_SEND_AMOUNT_COMPARE_ACTIVATION on BTC:testnet at 155001.
- Armed DISPENSER_SEND_AMOUNT_COMPARE_ACTIVATION on LTC:testnet at 4906040.
- Armed DISPENSER_SEND_AMOUNT_COMPARE_ACTIVATION on DOGE:testnet at 67962387.
- Armed LIST_OWNER_ACTIVATION on BTC:testnet at 155001.
- Armed LIST_OWNER_ACTIVATION on LTC:testnet at 4906040.
- Armed LIST_OWNER_ACTIVATION on DOGE:testnet at 67962387.
- Armed PRICE_FEE_BATCH_LANDED_ACTIVATION on BTC:testnet at 155001.
- Armed PRICE_FEE_BATCH_LANDED_ACTIVATION on LTC:testnet at 4906040.
- Armed PRICE_FEE_BATCH_LANDED_ACTIVATION on DOGE:testnet at 67962387.
- Armed SLASH_GRID_ACTIVATION on BTC:testnet at 155001.
- Armed SLASH_GRID_ACTIVATION on LTC:testnet at 4906040.
- Armed SLASH_GRID_ACTIVATION on DOGE:testnet at 67962387.
- Armed SLASH_LEDGER_CONSOLIDATION_ACTIVATION on BTC:testnet at 155001.
- Armed SLASH_LEDGER_CONSOLIDATION_ACTIVATION on LTC:testnet at 4906040.
- Armed SLASH_LEDGER_CONSOLIDATION_ACTIVATION on DOGE:testnet at 67962387.
- Armed DISPENSER_FRESHNESS_PROVEN_USE_ACTIVATION on BTC:testnet at 1791061097.
- Armed DISPENSER_FRESHNESS_PROVEN_USE_ACTIVATION on LTC:testnet at 1791061097.
- Armed DISPENSER_FRESHNESS_PROVEN_USE_ACTIVATION on DOGE:testnet at 1791061097.
- Armed DISPENSER_SETTLEMENT_PRICE_ACTIVATION on BTC:testnet at 1791061097.
- Armed DISPENSER_SETTLEMENT_PRICE_ACTIVATION on LTC:testnet at 1791061097.
- Armed DISPENSER_SETTLEMENT_PRICE_ACTIVATION on DOGE:testnet at 1791061097.
- Armed EMPTY_ALLOW_LIST_DENIES on BTC:testnet at 155001.
- Armed EMPTY_ALLOW_LIST_DENIES on LTC:testnet at 4906040.
- Armed EMPTY_ALLOW_LIST_DENIES on DOGE:testnet at 67962387.
- Armed LIST_EDIT_REMOVE_ACTIVATION on BTC:testnet at 1791061097.
- Armed LIST_EDIT_REMOVE_ACTIVATION on LTC:testnet at 1791061097.
- Armed LIST_EDIT_REMOVE_ACTIVATION on DOGE:testnet at 1791061097.
- Armed TOKEN_GATE_LIST_AT_BLOCK on BTC:testnet at 155001.
- Armed TOKEN_GATE_LIST_AT_BLOCK on LTC:testnet at 4906040.
- Armed TOKEN_GATE_LIST_AT_BLOCK on DOGE:testnet at 67962387.
- Armed ORDER_SWAP_MAKER_POLICY_ADMISSION on BTC:testnet at 155001.
- Armed ORDER_SWAP_MAKER_POLICY_ADMISSION on LTC:testnet at 4906040.
- Armed ORDER_SWAP_MAKER_POLICY_ADMISSION on DOGE:testnet at 67962387.
- Armed LIST_REFERENCE_REQUIRES_VALID_LIST on BTC:testnet at 155001.
- Armed LIST_REFERENCE_REQUIRES_VALID_LIST on LTC:testnet at 4906040.
- Armed LIST_REFERENCE_REQUIRES_VALID_LIST on DOGE:testnet at 67962387.
- Armed LIST_HEAD_FOLLOWS_EDIT_CHAIN on BTC:testnet at 155001.
- Armed LIST_HEAD_FOLLOWS_EDIT_CHAIN on LTC:testnet at 4906040.
- Armed LIST_HEAD_FOLLOWS_EDIT_CHAIN on DOGE:testnet at 67962387.
- Armed CALLBACK_COMPENSATES_EVERY_DEBITED_HOLDER on BTC:testnet at 155001.
- Armed CALLBACK_COMPENSATES_EVERY_DEBITED_HOLDER on LTC:testnet at 4906040.
- Armed CALLBACK_COMPENSATES_EVERY_DEBITED_HOLDER on DOGE:testnet at 67962387.
- Armed VOTE_CALLBACK_BINDING_REQUIRES_USABLE_METHOD on BTC:testnet at 155001.
- Armed VOTE_CALLBACK_BINDING_REQUIRES_USABLE_METHOD on LTC:testnet at 4906040.
- Armed VOTE_CALLBACK_BINDING_REQUIRES_USABLE_METHOD on DOGE:testnet at 67962387.
- Armed ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN on BTC:testnet at 155001.
- Armed ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN on LTC:testnet at 4906040.
- Armed ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN on DOGE:testnet at 67962387.
- Armed ISSUE_POLICY_LIST_DETACH on BTC:testnet at 155001.
- Armed ISSUE_POLICY_LIST_DETACH on LTC:testnet at 4906040.
- Armed ISSUE_POLICY_LIST_DETACH on DOGE:testnet at 67962387.
- Armed BRIDGE_POLICY_DETACH on BTC:testnet at 155001.
- Armed BRIDGE_POLICY_DETACH on LTC:testnet at 4906040.
- Armed BRIDGE_POLICY_DETACH on DOGE:testnet at 67962387.
- Armed VM_LINT_OPTIONAL_CHAIN_ACTIVATION on BTC:testnet at 155001.
- Armed VM_LINT_OPTIONAL_CHAIN_ACTIVATION on LTC:testnet at 4906040.
- Armed VM_LINT_OPTIONAL_CHAIN_ACTIVATION on DOGE:testnet at 67962387.
- Armed SWAP_EDIT_REMATCH_ACTIVATION on BTC:testnet at 155001.
- Armed SWAP_EDIT_REMATCH_ACTIVATION on LTC:testnet at 4906040.
- Armed SWAP_EDIT_REMATCH_ACTIVATION on DOGE:testnet at 67962387.
- Armed BROADCAST_FEE_LENGTH on BTC:testnet at 1791061097.
- Armed BROADCAST_FEE_LENGTH on LTC:testnet at 1791061097.
- Armed BROADCAST_FEE_LENGTH on DOGE:testnet at 1791061097.
- Armed JSON_STRINGIFY_HOOK on BTC:testnet at 1791061097.
- Armed JSON_STRINGIFY_HOOK on LTC:testnet at 1791061097.
- Armed JSON_STRINGIFY_HOOK on DOGE:testnet at 1791061097.
- Armed CONTROLLER_CUSTODY_GUARD on BTC:testnet at 1791061097.
- Armed CONTROLLER_CUSTODY_GUARD on LTC:testnet at 1791061097.
- Armed CONTROLLER_CUSTODY_GUARD on DOGE:testnet at 1791061097.
- Armed LIST_META_ACTIVATION on BTC:testnet at 155001.
- Armed LIST_META_ACTIVATION on LTC:testnet at 4906040.
- Armed LIST_META_ACTIVATION on DOGE:testnet at 67962387.

### Fixed
- Verified archived price proofs and used a measured instant for PRICE v1 reads.
- Corrected gated list, dispenser, callback, vote, payout, and mirror-drain behavior.
- Let the list share mirror barrier pass on a drained empty mirror.

## [0.21.2] - 2026-10-02

### Fixed

- A token policy read on a DOGE or LTC indexer now labels a shared list with that chain, so a bridged token whose list lives off BTC binds its policy on BTC.

## [0.21.1] - 2026-10-01

### Added
- Added recovery for archived checkpoints, price batches, bridge transfers, and policy snapshots.
- Registered the controller custody guard and other consensus-bound flag days.
- Added shared lists, union lists, list transfer and coin-qualified list tickers.
- Enforced the hourly oracle price age at every fee consumer.

### Fixed
- Verified archived price proofs and used a measured instant for PRICE v1 reads.
- Corrected gated list, dispenser, callback, vote, payout, and mirror-drain behavior.
- Let the list share mirror barrier pass on a drained empty mirror.

### Changed
- Armed the testnet release train at BTC 154566.
- Armed testnet mirror admission producers at BTC 154234, LTC 4903068 and DOGE 67936053.
- Armed testnet mirror admission consumers at BTC 154291, LTC 4903291 and DOGE 67936888.
- Armed the testnet anchor attestation barrier at BTC 154291.
- Armed testnet token bridges at BTC 154567, LTC 4903068 and DOGE 67951140.
- Armed testnet token policy inheritance at BTC 154567, LTC 4903068 and DOGE 67951140.

## [0.21.0] - 2026-09-29

### Added
- Added recovery for archived checkpoints, price batches, bridge transfers, and policy snapshots.
- Registered the controller custody guard and other consensus-bound flag days.

### Fixed
- Verified archived price proofs and used a measured instant for PRICE v1 reads.
- Corrected gated list, dispenser, callback, vote, payout, and mirror-drain behavior.
- Created the bridged token copy at its first policy apply.

### Changed
- Updated stake roots incrementally instead of rebuilding them per block.
- Armed the testnet release train at BTC 154566.
- Armed testnet mirror admission producers at BTC 154567, LTC 4903068 and DOGE 67951140.
- Armed testnet mirror admission consumers at BTC 154614, LTC 4903291 and DOGE 67952082.
- Armed the testnet anchor attestation barrier at BTC 154614.
- Armed testnet token bridges at BTC 154567, LTC 4903068 and DOGE 67951140.
- Armed testnet token policy inheritance at BTC 154567, LTC 4903068 and DOGE 67951140.

## [0.20.1] - 2026-09-23

### Fixed
- Re-slid BTC/DOGE testnet activations with LTC inert; canonical admission is non-throwing, and INERT legacy-signature mismatches stay on the invalid-row path.


## [0.20.0] - 2026-09-17

### Added
- Schema v7 records admission heights on seven mirror tables.
- Testnet heights arm the mirror producer, mirror consumer, and anchor-attestation barriers.

### Changed
- Live and replay processing enforce mirror admission by per-chain height.
- `carrier_logic_pin_ops --move` can re-pin changed carrier logic and record path and hash transitions atomically.
- Activation modules, fingerprints, sibling maps, and identity pins follow the consolidated consensus layout.

### Fixed
- Mirror watermark reads verify table availability before querying a table.
- The migration CLI refuses unrecognized arguments instead of applying every pending migration.
- The replay witness queries through the indexer's database wrapper.
- The replay witness rejects empty corpora and replays through the production block passes.
- Integration equivalence compares state-tree roots by natural key and reachable roots.

## [0.19.0] - 2026-09-16

### Added
- The PRICE v0 verifier rebuilds the round's per-chain admission map from the canonical behind the mirror-admission activation, byte-matching the hub's two builders.  
- The admission canonical encoder moved into the activation twin, so the hub and every indexer build the signed field from one definition per repo.  
- The PRICE batch action carries a declared per-round admission slot behind the mirror-admission activation, verified against the batch canonical and forwarded to the hub as signed.
- Consensus: the XBRIDGE action handler for lock, burn and settle transfers, with its action table and writers.
- Consensus: a migration for the bridge lifecycle tables and the token-bridge ISSUE fields.
- Consensus: the bridge activation is keyed per chain rather than by one shared network height.
- The settle pass: a quorum checkpoint cross-check, policy snapshots applied in pinned order, and the bridge read handlers.
- Token-bridge ISSUE support with its own activation and reserved-name guards.
- Consensus: the `TRAIN_ACTIVATION` 0.19.0 row and the three per-chain testnet `XCHAIN_BRIDGE_ACTIVATION` heights, sized at the cut from the chain tips and their measured cadences; the consensus identity pin is re-derived to match.

### Changed
- The match, call, bridge, policy and attest-response verifiers rebuild the hub's signed admission map from the mirrored row's admission columns behind the mirror-admission activation, refusing an admission-era row that carries none.  
- The mirrored match, call, bridge, policy and attest-response selects and the attest-response bind predicate bind by admission height above the consumer activation, with a legacy row still binding by effective time at every height.  
- The direct-hub-DB call-presence barrier scopes its coverage read to this coin and, above the activation, waits on the hub's persisted admission height floor instead of the hub clock.
- The vendored xchain-vm is staged in the perf and coverage jobs so bridge actions build there instead of failing at construction.
- Audited transitive packages move to their patched releases (lockfile only).
- The schema-mirror changelog states the hub-first roll order.
- Restructured under the platform code-structure standard (feature directories, snake_case files, split test suites, restored comments); consensus identity byte-identical and pinned.

### Fixed
- The eleven mirror-completeness barriers admit mirrored rows by a per-chain height watermark instead of the block's timestamp, so a future-stamped block no longer holds the block loop.  
- The anchor-reward barrier gains a maturity-horizon bound that can only open it earlier than the clock form it replaces.  
- A NODEPROOF verdict now credits participation at the buried height the hub locked its claimant set at, so a source whose stake deactivated inside the reorg-buffer window keeps the epoch it answered; the eligible-verifier set and quorum divisor stay at the raw epoch, matching the hub.
- The PRICE v0 payload builder now accepts a coinPair-keyed pair the same as a pair-keyed one, matching the hub's v0 payload builders byte for byte.
- The leg-ordinal migration is renamed past every later migration in the tree so it no longer applies out of its dated position and no longer logs a backdating warning at boot.
- The ledger applies at most one settlement per bridge source leg, so a second finalized transfer naming a lock or burn this chain already paid out is refused rather than deferred and leaves the due set; this is a consensus change for the next major release.  
- A source-chain reorg now stages and delivers a bridge_transfers retraction beside the price, call and match ones, so a finalized transfer whose lock or burn was orphaned is retracted on the hub instead of minting on the destination chain.
- The escrow-proof checkpoint is read through the hub-mirror handle, so a distributed deployment can produce one.
- The `.env.example` lists `DOGE_INDEXER_API_URL` and `DOGE_INDEXER_API_KEY`, since a bitcoin indexer on a roll-call network defers every block from the first epoch close without a Dogecoin read.

## [0.18.0] - 2026-09-11

### Added
- Added the stake-key-reuse activation gate so a signing key whose every stake row is deactivated and past cooldown may STAKE v1 again, eviction and voluntary unstake alike.
- Amounts must denote the number the ledger credits, a plain decimal bounded by the tick's decimals and the column width, behind `AMOUNT_REPRESENTABILITY_ACTIVATION`: unarmed on mainnet and testnet, genesis on regtest.
- PRICE actions are bounded to the range the hub accepts behind `PRICE_ZERO_VALIDITY_ACTIVATION`: testnet from 2026-10-01T00:00:00Z, mainnet unarmed, regtest genesis.
- Native-coin fee pricing gains a landed-batch bound behind `PRICE_FEE_BATCH_LANDED_ACTIVATION`, unarmed on every network, and `price_snapshots` gains `batch_block_time` so a hub-connected node and a chain-only node price against the same round once it arms.
- The block loop evaluates the platform-train activation gate before reading a block and halts with a durable marker when the signed release manifest requires a rule set this build does not carry; health publishes the verdict as `train_activation`.

### Changed
- The zero-amount SWEEP leg skip is now a flag day, SWEEP_ZERO_LEG_ACTIVATION, armed on testnet at BTC 156000, LTC 4897000 and DOGE 67920000, at genesis on regtest and inert on mainnet, so the legs already in hashed history are still written below the height.
- The hub-mirror client sync script vendors price_batching_floor_activation.js beside hub_db_sync.js, which requires it, so a resynced consumer loads.

### Fixed
- The price-sync height refresh now runs two single-MAX queries so each resolves from its own index instead of scanning every price_snapshots row.
- An indexer whose isolated-vm binding cannot load now refuses at boot naming the binding and the platform mismatch, instead of parking at the first contract block.
- A market between a token and the chain's native coin keeps its row across reorgs and carries the coin it settles in, so the market API can list and price it; a manual migration restores the rows earlier reorgs removed.
- The DISPENSER freshness check fails closed when the UTXO tracker answers a shapeless first-seen result, behind `DISPENSER_FRESHNESS_SHAPE_ACTIVATION`: mainnet unarmed, testnet and regtest genesis.
- Both price barriers resolve immediately for a block older than the network's price rail instead of waiting out their timeout; the floor ships at 0 on every network, so nothing changes until an operator arms it.
- Boot halts naming the pending validator-rewards round-qualifier migration when the live `reward_unique` key omits `round_qualifier`, and that migration now carries `deploy-precondition=required`.
- Mirrored `capability_snapshots` rows are fenced behind a BTC re-derivation check, and a rebuilt hub source is detected by content contradiction on a drained bootstrap.
- Undeclared live columns and indexes are reported at boot, warn-only and never dropped.
- Destroys and sends carry a leg ordinal so multi-leg broadcast order survives the schema.
- The `pushvalidatorrewards` handler is retired and `WRITE_METHODS` is empty.
- The Docker image no longer tries to bake a `.env` file, so the build succeeds on the legacy builder and configuration reaches the container as environment only.

## [0.17.0] - 2026-09-10

### Added
- The boot-time index reconciler now recognises FULLTEXT indexes, so an aged database self-heals the contracts meta_search index instead of depending on the migration alone.
- Added the CONTRACT_META_REQUIRED flag day: a DEPLOY is rejected unless its contract exports a conforming meta.name and meta.description.
- A contract's own exported name, description and version are extracted at deploy time into searchable columns on the contracts table, with a full-text index over the name and description so a contract can be found by a word instead of only by its index.
- Added the REST_PATTERN_METER rule: the deploy validator refuses the rest positions the allocator meter cannot reach, armed at genesis on testnet and regtest and on 2027-01-01 on mainnet, pinned byte-equal to the VM gate.

### Changed
- CONTRACT_META_REQUIRED arms on testnet at 2026-09-13T00:00:00Z (1789257600); mainnet stays at genesis, regtest at genesis.
- Mainnet activation gates are armed at genesis under the 2026-09-09 ruling, proven identity on the measured mainnet history and on a from-genesis replay witness.
- The VM consensus-epoch pin and its goldens move to epoch 4 with the `banned-rest` deploy rule.

### Fixed
- A hub-mirror stream watermark that froze under healthy heartbeats is bounded, so a stalled mirror surfaces instead of reading as current.
- A -32602 rejection from the hub is a terminal push rather than a retry, so a mis-pointed push stops re-sending forever.
- A marker-stamped ATTEST v5 batch head is reset when the v6 chunk that completed it is reorged out, so the re-mined chunk rejoins a live head instead of a dead window.
- The hub-db-sync bootstrap clears `capability_snapshots` rows the current hub does not serve, so a repointed indexer stops judging against a previous hub's set.
- A reorg that un-lands an ATTEST v5/v6 batch retracts the batch link on the hub instead of leaving it pointing at a transaction the chain no longer carries.
- The empty-archive recovery log names a version that can exist.

## [0.16.1] - 2026-09-09

### Fixed
- The anchor row writer binds every value to fit its column, so a rejected ANCHOR wire (a pre-activation legacy version or a malformed head) is recorded instead of failing the INSERT forever; a from-genesis DOGE testnet replay no longer loops at the first legacy anchor.

## [0.16.0] - 2026-09-08

- Testnet activation heights sized: zero-confirmation ATTEST service from block 151800 and ROLLCALL v1 gates from epoch 152208.
### Added
- Above a new zero-confirmation activation height the responsible set carries one headroom slot from the request block, the mirror applier falls through an inert response row to the next valid one, and a fulfilled request's fee splits among the validators that actually signed the accepted response.
- ROLLCALL v1 is parsed and verified with its gates list, the epoch close records each verified signer's list in a new `rollcall_gates` table, and the attestation capability set drops a validator whose recorded list lacks a rule active at the request block; a request that then falls under its redundancy is refused with a distinct reason.
- The ROLLCALL close line tallies the signers it dropped by reason (no row, foreign ledger hash, wrong form for the epoch, bad signature), so a federation discarded on a canonical mismatch no longer reads as a silent absence.
- The hub mirror refuses cross-chain match, call and capability-snapshot rows stamped with another chain's Bitcoin block-1 hash, learns the expected hash from the Bitcoin chain locally or from the hub's snapshot pages otherwise, and purges rows from a previous chain once the hash is known.
### Fixed
- An unsettleable cross-chain match, one whose local leg is an indexed action that is not an offer, is dismissed once instead of being re-read and re-logged at every block.

## [0.15.5] - 2026-09-08

### Changed
- The testnet activation of order-independent chunked DEPLOY assembly moves earlier, to 2026-09-08T12:00:00Z, now that every testnet indexer runs the release.

## [0.15.3] - 2026-09-08

### Added
- A chunked contract deploys exactly once in the block where its last piece confirms, whatever order the pieces arrived in; an assembling DEPLOY that lands early is held pending with its base fee paid instead of failing. Activation is at genesis on mainnet and regtest and unarmed on testnet until the shipping release pins the instant.
- New federation read `getpricebatches` answers which oracle rounds in a range already ride a valid PRICE batch, so the hub can skip re-publishing windows the chain carries.

## [0.15.0] - 2026-09-07

### Added
- Mirrored ATTEST responses are applied at the block their signed effective time predicts, with a per-block cap and a barrier that holds a block until the mirror has caught up; inert until the response-mirror activation height, which is armed on regtest only.
- ATTEST v5/v6 batch wires are parsed, chunked batches are reassembled per author, and each batch is delivered durably to the hub; an on-chain v1 above the mirror height is invalid.
- The `attestation_responses` mirror table and the `attests` batch link and chunk columns, with dated migrations.
- Hub-mirror health is reported on `/status`.
- A regtest venue can arm its ROLLCALL epoch schedule from the environment.
- SWEEP and CALLBACK are priced on the unified gas schedule, and a fee quote discloses which database its prices came from.

### Fixed
- A reorg no longer aborts on the roll-call tables.
- The price barrier is scoped to consensus, and the `price_snapshots` bootstrap is bounded to the blocks this node will parse and drained in batches.
- A mirror-barrier hold has a named ceiling that forces a resync and is reported on `/health`.
- A hub 429 holds the push queue instead of burning attempts.
- Recovery-restored rewards materialize at their original derive block.
- The two excluded utf8mb4 column groups widen from one shared definition, and the issue transfer-supply recipient is backfilled.
- SLASH membership and delegated owner resolve at the buried snapshot height.
- Finalized price rounds a repointed hub does not hold are cleared.
- A guard-inert controller refusal inside a probed BATCH is reported as unjudged, naming the controller.
- The config oracle is read from its own endpoint.
- An effective time that stringifies in exponent form is rejected, and the `attestation_responses` index creation is idempotent.
- mariadb moved off the cleartext-credential advisory range with the floor pinned in the dependency gate.

### Activation
- The ATTEST response mirror activates on Bitcoin testnet at block 151324 and on regtest from genesis. Mainnet is unratified and the legacy on-chain response path runs there byte for byte.
- ROLLCALL activates on Bitcoin testnet at block 151200, which the chain has already passed, so it is live from the moment a node updates. Mainnet is unratified.
- Both change state derived from existing bytes on testnet, so an updated node and one still on 0.14.0 judge a mirrored response differently once one lands. Update every indexer and hub together.

## [0.14.0] - 2026-09-02

### Added
- The health endpoint publishes a consensus-rules digest that can be compared against the hub federation an indexer follows.

### Fixed
- An attestation response is accepted from the widened responsible set once a request has stalled, and the fulfilled fee split follows the same set.

### Activation
- Attestation responsible-set widening activates on Bitcoin testnet at block 150780 and on regtest from genesis. Mainnet is unratified and the rule is inert there. Below the height, and on an unratified network, behaviour is byte-for-byte unchanged.
- This train changes state derived from existing bytes, so nodes on either side of the height disagree once a widened response lands. Upgrade every indexer and hub before the height.

## [0.12.1] - 2026-08-31

### Fixed
- A reward whose anchor was attested before a restart is judged on the anchor bytes as written, so a chain no longer halts forever at the first such reward and can be replayed from genesis.

## [0.12.0] - 2026-08-30

### Added
- ROLLCALL: the epoch close, its cross-chain proof client, and the tables and migration behind them.
- A source absent across consecutive rolled epochs is deactivated by a synthetic unstake.
- Refused cross-chain calls and refused anchors are recorded as events.

### Fixed
- The MariaDB connector moves to 3.5.3, closing three high-severity advisories against the pinned 3.5.2.
- The hub-state mirror recovers when the hub database is rebuilt.
- An unfiltered anchor lookup returns the checkpoint section rather than a co-located archive head.
- The anchor-reward mint gate reads a frozen depth, and migration SQL splitting honours backslash escapes.
- A mirror that once followed another network can refill itself.

### Changed
- ROLLCALL is inert on regtest: arming a network commits every BTC indexer on it to a wired DOGE peer, which a single-coin regtest venue cannot have.
- The anchor wire version set restarts, and anchors below activation are invalid.
- The mainnet anchor activation height moves above the chain tip, so the restarted set arms as a deliberate flag day.
- Service logging routes through the shared log shim, one line per console call.

## [0.11.0] - 2026-08-25

Consensus-affecting changes in this release ship behind per-chain activation
points; behavior below each activation height is unchanged.

### Added
- The anchor-confirmations read is paged: a truncated response says so and carries a cursor to resume from, so a caller can no longer read a cut-off window as a complete answer.
- A migration guard rejects any additive migration that would widen an indexed column past the key length limit.

### Changed
- On testnet, protocol time is read from median-time-past rather than the block's own timestamp, so a block stamped ahead of the clock is indexed when it arrives instead of waiting for the clock to catch up. Mainnet and regtest keep the block timestamp and are unchanged.
- Updated the BTC mainnet reward pool address.
- Synced the testnet genesis coin registry to its latest values.

### Fixed
- A migration whose end state already holds is recorded as applied without running its statement, so a database built fresh from the schema files no longer leaves it pending forever.
- The validator-reward derive-block migration is recorded as applied where its columns and index are already present, and its header no longer claims a fleet-coordination guarantee the schema reconciler already makes moot.
- A token can be re-issued to change its parameters after its mint window has opened; the mint-window recency checks now apply only to values the issuance itself supplies (activation-gated).
- A dispenser naming a user oracle is checked for an effective oracle price on create even when it escrows nothing. The check previously ran only as part of the escrow-sized usage-fee calculation, so an ownership dispenser — which must escrow nothing and cannot be refilled — opened against an oracle that had published nothing, locking the ticker's ownership behind a dispenser that could never settle (activation-gated).
- Two genuinely distinct archive anchors are paid two rewards. The archive reward was identified by the hub's batch sequence number, a dense counter a wipe-and-replay rebase restarts, so a reissued sequence made a second real, quorum-attested archive anchor either derive nothing at all or lose its reward to the collapse that exists for failover double-publishes. Reward rows now carry the snapshot block as a qualifier on their unique key — the same value the signed attestation tuple already used to tell the two apart — and the derive grouping, reconcile, reorg restore and replica mirror all key on it. Non-archive rewards are unchanged. Requires the accompanying forward migration on every node before this rail is armed.
- A dispenser SEND was matched by comparing amount strings, so a legal overpayment whose decimal sorted below the dispenser price was filtered out and the sender's tokens were stranded; the compare is now numeric (activation-gated).
- The stake-weight source and key cap ordering now uses a pinned collation instead of the general one, since the surviving key set is a consensus-hashed quantity (activation-gated).
- Cumulative log-shipper totals are now reported as counters instead of gauges, so rate queries over them return correct values instead of being undefined.
- The validator-reward push gate now also checks the derived winner, closing a path where a push carrying only the caller-supplied block index could still displace it.

## [0.10.0] - 2026-08-18

Consensus-affecting changes in this release ship behind per-chain activation
points; behavior below each activation height is unchanged.

### Added
- Per-contract and network-wide per-block ceilings on attestation requests, rejected at admission rather than deferred (activation-gated).
- LIST actions carry a MEMO, with multi-destroy and exponential amounts now logged correctly (activation-gated).
- `/status` and the health RPC report the future-stamped-block wait distinctly from stalls (`waitingOnFutureBlock`, `stallClass`, `atProcessableTip`), so a miner riding the future-time cap no longer reads as degradation.
- A surrogate paging cursor on the attestation validator stats table, so rows tied on the same block can no longer split or duplicate across a page boundary.
- An index on the file name column, now that files can be looked up by name from the public API.

### Changed
- The pending testnet flag days are armed at genesis, so a public testnet runs with every rule in force: exact ledger amounts, the widened archive-head gate, snapshot reorg burial, the attestation broadcast-fee carve-out, and the escrow locked-balance leaf.
- Head-side archive reassembly widening is gated behind a per-network flag day.
- The previously dead `invalid_archive` state-hash class is repaired behind a per-chain flag-day gate.
- VM lint global-alias hardening is gated behind a per-coin activation epoch.
- A stale oracle tip stays visible with its price withheld, behind a new activation gate.
- `xchainRequiresHub` moves to `0.10.0`, the hub's version in this release.
- The ledger amount precision flag day is pinned on mainnet, at a height above each chain's tip so the fleet deploy that carries it cannot open a retroactive window.
- The contract state sub-root is armed from genesis on every testnet, and the escrow leaf's unreachable shadow entry is dropped.
- A chunk-carrier DEPLOY weighs as a row write rather than a VM run, so it can share its batch with 249 companions instead of 220 (activation-gated).

### Fixed
- The archive reassembly CRC gate is deterministic across nodes.
- Free-form user-text columns accept any legal UTF-8, so a broadcast carrying a four-byte character can no longer halt every indexer on the chain at the same block.
- An anchor proof is bound to the reward's own chain, and mirror push generation is fenced against being lowered.
- Mirror value coercion keys on the local column type, so operator text that merely looks like a timestamp is no longer rewritten in every distributed mirror.
- Schema shape baselines are anchored to immutable origin fixtures, so a baselined shape can no longer be edited and re-frozen in one commit with no converging migration.
- Orphan-stat reporting no longer materializes the whole state-tree node table on the metric timer.
- The full-node verifier set resolves at the raw epoch height again; the earlier buried-height change misattributed epoch participation and is withdrawn in lockstep with the hub.
- The memo migration's row-format precondition uses a query MariaDB actually provides.
- The auto-gate DML holes are closed and NODEPROOF resolves at one canonical height.
- Batch sub-command capture ordering and the anchor-reward parity omission are corrected, along with three comments that described an armed mainnet gate as unarmed.
- SIGTERM drains instead of hard-killing mid-transaction.
- Code-review round fixes across actions, API, and state code (two rounds, 29 files).

### Security
- Raised the brace-expansion and js-yaml dependency floors and the advisory guards that pin them.

## [0.9.0] - 2026-08-14

First release of the XChain Platform release train. Every component in the train
now shares one platform version, so "XChain 0.9.0" names an exact, reproducible
set of software rather than a rough era.

### Changed
- Adopted the platform version stream. This component moves from `2.7.17` to
  `0.9.0`. **The number is lower but the release is newer**: the platform stream
  starts at 0.9.0 for the testnet series, and 1.0.0 is reserved for mainnet.
- The minimum hub version this component requires (`xchainRequiresHub`) is
  rewritten from `2.2.0` to `0.9.0` for the same reason. Left at `2.2.0` it would
  have refused every hub on the platform stream, since `0.9.0` sorts below it, and
  no indexer update would have installed again.

<!-- ------------------------------------------------------------------------
     Versions BELOW this line are this component's own legacy stream, from
     before the release train. They are kept for history and are NOT comparable
     to the platform versions above: a higher legacy number is an older release.
     ------------------------------------------------------------------------ -->

## [2.7.17] - 2026-08-13

### Fixed
- AIRDROP recipient membership is set-backed instead of two O(n^2) array scans on the synchronous per-block path.
- FIAT dispenser settlement batches its historical oracle-price lookups instead of one query per row in a serial await loop.
- Dispenser close and expire refunds are gated on a terminal-status predicate that fails open on unknown statuses, so escrow cannot be refunded twice.
- Standalone indexes for the bet cancel and resolve tables ship as a new dated migration instead of being folded into the already-applied one.
- A constants header no longer describes three governance params as live-polled when a hub outage silently freezes them.
- `CORS_ORIGIN` now accepts a comma-separated allowlist matched per-origin, instead of echoing a multi-value header that no browser accepts.
- Corrected the protocol-constants oracle-federation header, which claimed the mirrored constants were ungated while the hub-side mirror guard covers this copy.
- PRICE v0, ATTEST v1 and NODEPROOF validation resolve signer capability in one batched query instead of a DB round-trip per signer.
- A hub seq or watermark regression now triggers config re-apply instead of being masked by Math.max, unblocking recovery after a hub restart.
- NODEPROOF verifier-signing builds its canonical PASS list with the pinned byte comparator rather than a bare Array.sort.
- Stake-weighted quorum rejects a validator entry with a missing or non-numeric weight instead of lowering the quorum denominator.
- The migration runner accepts a targeted rollout and carries the decoder fail-closed schema-contract assertions.
- SLASH resolves ATTEST relay-leg equivocation across both canonical XATTEST families.
- Lockfile engines.node now matches the manifest ceiling >=22.0.0 <23, so a reinstall cannot silently resolve on Node 23+.
- Miscellaneous review-round fixes: ATTEST exempt from fee-quote preflight, migration lock-skip reported honestly, boot fails fast on bad DB creds, action-alias single source with guard, DEPLOY halts as host-fault when the VM is unavailable, pubkeys widen migration, consensus-guard test escalations, reorg seeder format.

### Added
- The table-lifecycle registry twin declares advisory content-parity coverage, so every replicated table is committed by a hash or a knowingly-declared exclusion.
- `src/dispenserDivergenceMetrics.js` adds log-only observability counters tracking where the indexer's full DISPENSER lifecycle diverges from the create-only upstream decoder view, plus a read-only `getClosedDispenserAtAddress` helper, with no change to validation or persisted state.
- `DISPENSER_ORIGIN_STANDING` (genesis-activated): the SOURCE of a prior valid dispenser create on an address may open additional dispensers on it without freshness or `DISPENSER_PREFERENCE=2`.
- Armed the contract-era (Cohort A) flag-day at 2026-10-01 00:00 UTC (was the 2027-01-01 placeholder) across all six block_TIME gates, re-anchored the CROSS_CHAIN_ROYALTY create-side date to 2027-01-01 (one quarter after), and armed the four remaining BTC-anchored gates (checkpoint commitment, EQUIV header, stake-weighted quorum, anchor reward) at BTC 961000.
- `STATE_COMMITMENT_ACTIVATION` armed mid-chain with per-chain '<COIN>:<network>' keys (same heights as the state-hash gates); the twin module and its call sites now take the coin, mirroring stateHash.js.
- Armed `CROSS_CHAIN_ROYALTY_ACTIVATION` mainnet at BTC anchor 961000 (~2026-08-04, fleet deploy required first); the create-side `CROSS_CHAIN_ROYALTY` date was re-anchored to 2027-01-01 the same day (entry above).
- `stateHash.js` gains the flag-day-gated `token_supply` class covering in-place supply refreshes (F-1 closure); both state-hash gate maps are now per-chain and ARMED (fleet deploy required before the earliest activation height, DOGE mainnet 6,291,000).
- `src/tableLifecycle.js` table-lifecycle registry: declares replication, rollback, and hash coverage per table, generates the rollback table lists, and gates coverage in tests (twin vendored to xchain-sync).
- `stateHash.js` gains a flag-day-gated `poll_finalize` class covering VOTE poll finalization flips (inert on all networks until `POLL_FINALIZE_STATE_HASH_ACTIVATION` is armed).
- `hub_db_sync.js` exports `ensureTables()` for non-indexer mirror consumers and is now the canonical copy vendored into xchain-explorer via `bin/sync-hub-mirror-client.sh`; indexer runtime behavior is unchanged.

### Fixed
- `/status` (and `/health`) report the container unhealthy only on a genuine wedge, so an indexer deferring the newest block behind an advancing price mirror no longer reads docker-unhealthy, with a `degraded` flag and a tunable no-progress grace period distinguishing that from a real stall.
- `getDecoderBlockData`'s per-output fan-out no longer double-executes a data-bearing action that also pays a dispenser or fee-destination output; `src/output_fanout.js` now collapses such multi-output transactions to one deterministic row, gated by the new `FIX_OUTPUT_FANOUT` contract-era flag-day.
- PRICE v0 stake-weighted-quorum activation now gates on the round's signed BTC anchor instead of the local landing height, since keying on block index armed stake-weighting months early on LTC/DOGE while BTC still used count quorum; the hub and every chain now flip on the same anchor.
- The public unauthenticated `feequote` dry-run no longer enters the controller-guard VM: a `GUARD_INERT` marker refuses at the shared `_invokeController` chokepoint, closing caller-influenced VM-compute on guarded actions while keeping uncontrolled tokens fully quotable.
- `LOCK_MAX_SUPPLY_EXACT` now pins its mainnet activation to the coordinated contract-era flag-day instead of block 0, preventing a fleet fork on ISSUE actions carrying an explicit `LOCK_MAX_SUPPLY=0` (testnet/regtest stay genesis-active).
- `order_match.js` subtracts the running remaining at precision 64 (was bcsub's default 0, which rounded a fractional remaining to an integer, prematurely completing orders with escrow stranded or filling past exhaustion).
- All 12 remaining escrow-release sites (order/swap/coinpay expire+cancel, sweep, cross_settle) negate via `bcsub(0, amount, 64)` instead of JS unary minus, which float-truncated high-decimal amounts and desynced the release from the paired credit; a source-scan regression guards the whole family.
- `pushvalidatorrewards` writes through the new `db.apiView()` pooled-connection view, so a hub push landing mid-block no longer joins the block's open transaction and can't be rolled back after the API acked it.
- `tick_id` is now nullable on the five invalid-tolerant detail tables (`deposits`, `withdrawals`, `contract_stakes`, `contract_unstakes`, `contract_delegations`) via an auto migration, closing a fleet-halt wedge where an invalid DEPOSIT/WITHDRAW/STAKE/UNSTAKE/DELEGATE carrying an unresolvable TICK (empty, or a `^<id>` reference to a non-existent ticker) wrote its row with a NULL `tick_id` and threw `ER_BAD_NULL_ERROR`, hard-looping block processing (F-18 sibling; found by the flag-day transition drill).
- `hub_db_sync.js _applyRow` upgrades mirrored `cross_chain_matches.anchor_txid` in place (first-stamp-wins), so the hub's ANCHOR back-fill re-broadcast lands instead of being dropped by INSERT IGNORE.
- `hub_db_sync.js ensureTables()` gates each SQL file on table existence (probed inside the retry loop), so a mirror consumer restarting against an already-built schema no longer fails with ER_TABLE_EXISTS_ERROR.
- Pin `decimal.js` to `10.4.3` in the indexer's own `overrides` (mirroring the bundled VM) so a fresh install or `npm update` can't silently float the consensus-critical bignumber backend pulled in transitively via `mathjs`, backed by a new freeze-guard assertion on both versions.
- `DISPENSER_EXPIRE` and `DISPENSER_CLOSE` return escrow via `bcsub(0, GIVE_REMAINING, 64)` instead of JS unary minus, which coerced an 18-decimal remaining balance to a float and desynced the escrow debit from the full-precision credit (mirrors the `dispense.js` pattern).
- The orphaned `contract_balances` drop migration is tagged `mode=manual` so its destructive `DROP TABLE` no longer auto-runs at indexer startup across the fleet; it now applies only via an explicit operator migrate run.
- CI integration scenarios 11/14 boot LTC/DOGE test indexers with real fee destinations and pin the xchain fee path post-init (`withCoin` `xchainFeeMode`), replacing the placeholder env override the startup guard now fails closed on.
- Cross-node content-mode equivalence no longer compares `push_generations`: the monotonic reorg fence differs between a survivor and a fresh re-parse by design.
- The SDK fee-fragment parity drift guard moved from the unit tier to integration scenario 15 with a read-only sdk checkout in CI, so the unit tier no longer requires a sibling xchain-sdk checkout.
- The integration launcher shares one config snapshot between the indexer and its Utility, matching production wiring.
- VOTE ballots are stored append-only (unique key gains `action_index`; tally reads each voter's latest set), so a reorg orphaning a re-vote restores the voter's prior ballot instead of losing it forever.
- Amount strings are rendered in normal notation everywhere (`Utility.bcstr`): sub-1e-7 amounts previously stringified exponentially ("3e-8"), which the SMT leaf encoder rejects, hard-wedging the indexer at that block.
- VM-emitted VOTE deposits/gas escrows are classified in the emission amount-truncation map (fixed GAS denomination).
- `getcrosschaincall` now stamps `push_generation`, restoring XCALL dispatch quorum on any source chain that has reorged.

### Added
- `recovery_pending_rewards` staging table: recovery-local scratch for archived validator rewards, not consensus-hashed, rollback-exempt, and excluded from replication.
- Behavioral regression test pinning the `index_addresses`/`index_tickers` rollback delete predicate (`WHERE block_index >= ?`) and its ordering after the data deletes.
- Golden-vector test pinning the stakes-root primitives (`stakeMemberLeaf`/`stakeTotalLeaf`/`sumCanonicalAmounts`) and the `blockMerkleLeaves` cross-kind ordering.

### Changed
- Index-map `state_hash` promotion: per-block `index_addresses`/`index_tickers` preimage class, activation-gated and consensus-inert until flag-day.
- Shared address-reference field map (byte-identical SDK twin): mark `DISPENSER.GET_ADDRESS` `noCompact` and add the per-action `SDK_COMPACTABLE_BY_ACTION` map. Indexer id assignment is unchanged; this only stops the SDK from compacting the delegated dispenser address to an `^<id>` the decoder cannot resolve.

### Security
- Resolve a wire `^<id>` index reference only when it is canonical (`^[1-9][0-9]*`, no leading zero) and backs an existing block-stamped row, across `getAddressId`, `getTickerId`, and `resolveAddressRef`.
- Reject malformed, dangling, and non-canonical caret forms (`^007`, `^1.5`, `^-1`, `^0x10`, `^1e3`) instead of resolving them to a phantom, aliased, or coerced id.
- Skip the deterministic index-id pre-pass for actions rejected before their handler, so a rejected action mints no `index_addresses` id.
- Stamp index ids from a single authoritative `block_index` and warn on out-of-band or NULL-`block_index` ids that would offset the deterministic counter.

## [2.7.14] - 2026-07-16

### Fixed
- ANCHOR replay-guard watermark parameterized from shared ANCHOR_CHECKPOINT_VERSIONS instead of a hand-copied literal.
- getAnchorChunks excludes invalid chunks and dedupes to the lowest action_index per chunk_index, so junk ANCHOR v2 chunks can no longer block disaster-recovery rebuilds.
- capability_snapshots hub mirror converted to a natural-key mirror, closing silent permanent mirror holes.
- Hub-config poll gains a reentrancy guard released in finally.
- DEPLOY COOLDOWN_BLOCKS strict-integer gate, consensus-gated via a new protocol change in the 2.0.0 contract-era cohort.
- reconcileTableIndexes keeps per-column prefixes and warns on prefix-width drift.
- New manual migration repositions state_key_bin so aged and fresh table tails converge.
- tableLifecycle ORPHAN_SWEEPS icons sweep marked replica-mirrored with flag semantics documented.

## [2.7.11] - 2026-06-20

### Security
- Gate `getfullnodeverifiers` behind `INDEXER_API_KEY`, completing the validator-enumeration read auth set.
- Break same-block contract-stake slash reorg-restore ties on `(execution_index, slash_position)` instead of the AUTO_INCREMENT `id`.
- Gate the programmable-policy controller guard behind a `CONTROLLER_GUARD` activation instead of running from genesis.
- Stop applying `ACTIVATION_DELAY_BLOCKS`, `EXPIRATION_FEE_PER_DAY`, and `STAKING` from the live hub-config overlay; they now come only from local per-chain config.
- Write a parent `contract_executions` row for controller-guard runs so guard emissions enter the per-block `contract_hash`.
- Gate inline DEPLOY `CODE_ENCODING` base64 decoding behind a `DEPLOY_BASE64_CODE` activation (hex before, base64 after).
- Gate the VM-emitted-ISSUE issuance-fee exemption behind an `ISSUANCE_FEE_EMISSION_EXEMPT` activation.
- Remove the emitting EXECUTE's `action_index` from the XCALL `call_id` preimage.
- Record structurally-invalid ATTEST v0 requests as `request_status='rejected'` so they no longer flow through the quorum pipeline.
- Create source and destination address records sequentially (not via `Promise.all`) so `address_id` assignment is deterministic across nodes.
- Add a lexicographic address tiebreak to `getHolders()` so equal-balance holders iterate in a stable order.
- Apply the hub's simple-majority quorum floor to PRICE / CROSS_SETTLE / ANCHOR signature verification.
- Re-derive a `GIVE_OWNERSHIP` token's `escrow_action_index` (SET and CLEAR) when a reorg orphans its offer.
- Remove the unused wall-clock `getCurrentTime()` helper and add a `check:consensus-time` build guard against its reintroduction.
- Require `INDEXER_API_KEY` on the federation read RPCs (`getownstake`, `getactivevalidators`, `getcapabilityvalidators`, `getpendingattestation_requests`) when a key is configured.

### Fixed
- Add a direct-hub-DB call-presence barrier so single-host nodes don't fork from a replaying node on cross-chain calls.
- Enforce the write/federation-read API-key gate only when `INDEXER_API_KEY` is set, and warn loudly at startup in no-key mode.
- Persist `encryption_method=1` (ECIES) on decoded MESSAGE v2 rows instead of `NULL`.
- Reset a parent v1 anchor left stamped `invalid_archive` when a reorg orphans the completing chunk.
- Accept an explicit `LOCK_MAX_SUPPLY=0` on an uncapped token instead of rejecting it.
- Correct the DELEGATE file-header comment (only the capability flavors are BTC-only).
- Replace the length-only `isCryptoAddress()` with real base58check and bech32/bech32m validation against the configured coin/network.
- Make `isEnabled()` rethrow on evaluation failure instead of silently returning "disabled", so a transient DB blip no longer invalidates actions.
- Stop a full-cleanup SWEEP from writing two ownership-transfer ISSUEs for an escrowed tick.
- Remove `FEE_PAYMENT_MODE` from the hub-config overlay; the runtime never read it.
- Declare `STAKING.CAPABILITIES` as `{}` (not `[]`) on LTC/DOGE to match BTC's shape.
- Widen the `index_addresses` unique index from a 62-char prefix to the full `address` column.
- Normalize `pubkeys.sql` / `addresses.sql` to the `DROP TABLE IF EXISTS` + `CREATE TABLE` reset pattern.
- Refresh the decoder chain tip after every committed block during catch-up so reported lag and `isSynced` stay accurate.
- Make the ATTEST v0 `request_id` verification unconditional and require `EMITTER_POSITION` / `TX_HASH`.
- Stop applying `GAS_SCHEDULE` and `GAS_PRICE` from the hub-config overlay; these consensus-critical fee inputs now come only from local config.
- Keep an ATTEST v1 response carrying a retryable status (`no_quorum` / `timeout` / `provider_error`) `pending` instead of closing the request.
- Add an `oracle_prices` block-processing sync barrier so distributed nodes settle FIAT dispensers against a consistent mirror.
- Pass per-provider attestation deadline windows to the VM so a contract's over-limit `deadlineBlocks` is rejected at call time.
- Sweep orphaned `icons` rows on reorg.
- Process a reorg whose lowest rolled-back action has `action_index = 0` (the falsy sentinel skipped the whole phase).
- Return an explicit `capability not configured` error from `getcapabilityvalidators` for an unknown capability instead of an empty set.
- Compute `validateNativeCoinFee()` in bignumber math instead of IEEE-754 floats.
- Validate ATTEST v0 emitters with `CONTRACT_INDEX != null` so a legitimate index-0 emitter is accepted.
- Add an optional keyset cursor to `getpendingattestation_requests` so a poller can page the full pending set.
- Rewrite `scripts/repair-validator-stats.js` against the real unified `attests` schema.
- Regenerate `package-lock.json` to capture the `file:`-linked `xchain-vm` transitive dependencies.
- Add a composite `(code, id)` index on `events` for reorg-detection lookups.
- Drop the redundant single-column `address_id` index on `balances` (the composite unique key covers it).
- Order `sweepCompletedCooldowns()` SELECTs by `action_index ASC` for deterministic completion-credit order.
- Assign a stable cross-node `market_id` per pair (sequential `processMarketUpdates` inserts plus a `uq_markets_pair` unique key).
- Add a price-sync barrier so a BTC indexer waits for its `price_snapshots` mirror before validating native-coin fees.
- Exclude zero-credit holders from `DIVIDEND` so `SOURCE` is not over-charged per-recipient fees.
- Let `getValidatorsByCapability` / `getcapabilityvalidators` accept a caller-supplied `min_stake` (override-wins, local fallback, `0`-is-real).
- Extend the `min_stake` override contract to `getActiveCapabilityCount` / `hasCapability` for API symmetry.
- Re-bootstrap both mirrored hub tables on WebSocket reconnect so the mirror can't silently diverge across an outage.
- Reset an ATTEST v0 request to `pending` on reorg when its resolving response or expiry is orphaned.
- Re-derive `attest_validator_stats` on reorg.
- Reverse matured UNSTAKE cooldown completions whose `cooldown_end_block` falls in an orphaned range.
- Detect consecutive reorgs by decoder event identity instead of block-height magnitude.
- Return the full request row (including `gas_escrow`, `fee_payer_id`, `status_id`) from `getPendingAttestationRequests`.

### Added
- `health` now reports a `stallReason` so an operator can tell why the block counter is not advancing.
- `health` and `GET /status` now report `lastHubConfigFetchAt` / `hubConfigAgeSeconds`.
- Warn once when the hub price tables fall back to the local DB, so a misconfigured distributed node is visible.
- Keep the hub-config overlay live via a polling loop instead of applying it only at startup.
- `.env.example` template enumerating every environment variable the indexer reads.
- Bound `getActiveValidators` / `getValidatorsByCapability` with `LIMIT` (`VALIDATOR_QUERY_LIMIT`, default 1000) and warn at the cap.
- Set a MariaDB `queryTimeout` (`DB_QUERY_TIMEOUT`, default 30000) on the connection pool.
- New `health` JSON-RPC method reporting sync state and decoder/indexer DB circuit-breaker status.
- New `GET /status` REST endpoint returning `{ indexerBlock, decoderBlock, lag, isSynced }`.
- Durable hub-push queue (`pending_hub_pushes`) with backoff retry for the best-effort PRICE pushes.
- `token_controllers` / `address_controllers` event-log tables (controller-bound tokens).
- `contract_permissions` table (controller-bound tokens Phase E).
- `capability_slash_events` / `capability_slash_debits` tables (WI-2 equivocation slashing) plus `finalizing_view` columns.
- `full_node_verifications` table (NODEPROOF full-node verified reward tier, BTC-only).
- Per-block `state_hash_id` integrity hash (`src/stateHash.js`) covering five in-place mutation classes.
- `deploy_chunks` table for the chunked DEPLOY v4 carrier format.
- Operator-runnable migration for the four new `dispensers` columns (`give_ownership` plus the oracle-price trio).
- Rollback-coverage guard test asserting every owned table is handled on reorg.
- One-off `scripts/repair-validator-stats.js` operator tool that rebuilds `attest_validator_stats`.
- Regression test for the `attest_validator_stats` reorg recompute.
- Operator-runnable migration for the SWEEP three-flag restructure (`orders` / `swaps` / `dispensers`, drop `escrows`).
- Operator-runnable migration adding `uq_markets_pair` to `markets`.

### Changed
- Pin `mariadb` to exact `3.5.2` (drop the caret) to match the lockfile.
- Pin `mathjs` to exact `15.2.0` and add a matching `overrides` entry so the whole tree resolves one bignumber implementation.
- Align the `mariadb` driver to the platform-wide `^3.5.2` range.
- Build the Docker image with `npm ci` instead of `npm install`.
- Hoist `MAX_CODE_SIZE` (64 KiB) to an exported constant for cross-service drift checks.
- Log the caught error when the optional `xchain-vm` require fails.
- Calibrate `STAKING.ACTIVATION_DELAY_BLOCKS` per chain (BTC 6, LTC 24, DOGE 60) for ~60 minutes of reorg protection.
- Read the chain-sourced `ACTIVATION_DELAY_BLOCKS` instead of a literal `6` fallback in the staking handlers.

### Removed
- Remove the `fs` dependency (a no-op registry-squat placeholder; Node's built-in always wins).
- Remove the `contract_balances` table; contract balances now derive from the standard credits/debits ledger (auto migration drops it).

## [2.7.9] - 2026-05-29

### Fixed
- Floor dispenser unit counts in bignumber space via a new `bcfloor()` helper, fixing a precision bug that `Math.floor(Number(...))` and `parseInt()` on `bcdiv` results both got wrong.

## [2.7.8] - 2026-05-29

### Fixed
- Fix FIAT/COINPAY dispenser unit calculation that could dispense tokens for a dust payment (`parseInt` misread exponential `bcdiv` output); raise COINPAY division precision to 64 decimals.

## [2.7.7] - 2026-05-29

### Fixed
- Add `ORDER BY action_index ASC` to three expiration/obligation gather queries so same-block expiries process in a deterministic order across nodes.

### Added
- Integration test asserting the expiry-ordering queries return rows ascending by `action_index`.

## [2.7.6] - 2026-05-29

### Fixed
- Add a well-formed `STAKING` config block to LTC/DOGE (was `undefined`); `CAPABILITIES` is empty because capability staking is BTC-only.

## [2.7.5] - 2026-05-29

### Fixed
- Roll back `price_snapshots` on reorg (`DELETE ... WHERE reference_block >= ?`); it was outside the `block_index`-keyed delete loop.
- Reclassify `price_snapshots` in the rollback-coverage test from exempt to special-case.

## [2.7.4] - 2026-05-28

### Fixed
- Gather affected addresses/tickers for the contract-staking tables (`contract_stakes` / `contract_unstakes` / `contract_delegations`) in the reorg pre-scan so the post-rollback balance recompute is correct.

## [2.7.3] - 2026-05-28

### Fixed
- Correct `FEE_PAYMENT_MODE` from `'xchain'` to `'native'` on DOGE/LTC to match the detected runtime behaviour (informational only today).

## [2.7.2] - 2026-05-28

### Security
- Add the missing `VM_ATTEST_REQUEST: 5000` gas-schedule entry to LTC/DOGE; the undefined cost let ATTEST v0 emissions flood the federation queue for free.

## [2.7.1] - 2026-05-28

### Fixed
- Advance the catch-up block counter only after a successful commit (and retry the failed block) so a block that fails to process is never silently skipped, leaving a permanent gap in chain history.

## [2.7.0] - 2026-05-28

### Fixed
- Make every `index_*` lookup-table upsert in `db.js` race-safe with `INSERT IGNORE` + refetch instead of a SELECT-then-INSERT (TOCTOU duplicate-key race).

## [2.6.7] - 2026-05-28

### Fixed
- Add `contract_unstakes` and `contract_delegations` to the `dataTables` rollback list so reorgs purge orphaned contract-staking rows (notably stale `cooldown_end_block`s).

## [2.6.6] - 2026-05-28

### Fixed
- Add `ORDER BY m.action_index ASC` to `findCancelledDispensers` so same-block dispenser closes process deterministically across nodes.

## [2.6.5] - 2026-05-28

### Fixed
- Add `prices` to the `dataTables` rollback list so reorgs purge orphaned on-chain PRICE rows.
- Signal the hub on rollback (new `pushpricereorg` RPC) to retract `price_snapshots` / `oracle_prices` seeded from orphaned PRICE actions; best-effort, logs and continues on hub failure.
- Handle hub `row:deleted` events in `hub_db_sync.js` to prune rolled-back prices from the local mirror (delete column resolved locally, never from the wire).

## [2.6.4] - 2026-05-28

### Fixed
- Validate the requested `block_index` against the latest indexed block in `getactivevalidators` / `getcapabilityvalidators`, returning an explicit error instead of a mislabelled snapshot for a future block.

## [2.6.3] - 2026-05-28

### Fixed
- Add `slash_events` to the `blockTables` rollback list so reorgs purge phantom slash events.

## [2.6.2] - 2026-05-28

### Fixed
- Add `gated_files` to the `dataTables` rollback list so reorgs purge it alongside `files`; orphaned rows had blocked all further SENDs of the gated token.

## [2.6.1] - 2026-04-24

### Security
- Apply `npm audit fix` to clear 8 transitive advisories in the `express` dependency chain (no `package.json` range changes; `express` resolved to the latest 4.x patch).

## [2.6.0] - 2026-04-24

### Added
- `actions/address.js` adds a `DISPENSER_PREFERENCE` field on `ADDRESS` format `0` (1=owner only default, 2=anyone), validated and persisted via `createAddressOption()`, defaulting to 1 on first lookup.
- `actions/dispenser.js` gates opening a dispenser on a non-`SOURCE` `GET_ADDRESS` to targets with `DISPENSER_PREFERENCE=2` or no prior on-chain activity, rejecting otherwise (owner self-open via `GET_ADDRESS == SOURCE` bypasses the check).
- `UtxoTracker.js` is a new thin JSON-RPC client for `xchain-utxo-tracker` exposing `getFirstSeen(address)` for the DISPENSER fresh-address check, gated on `UTXO_TRACKER_URL`/`UTXO_TRACKER_API_PORT` and rejecting non-owner dispensers when disabled.
- `XChainIndexer.js` / `api.js`: plumb `UTXO_TRACKER_URL` and `UTXO_TRACKER_API_PORT` env vars through to the new `UtxoTracker` client; startup warning when the client is disabled.
- `db.js getDispenserCanceller()`: returns the address recorded on the most recent `cancelling` status row for a dispenser, used by `dispenser_close` to route escrow per spec.
- `sql/dispenser_statuses.sql`: new `cancelled_by_id` column (FK to `index_addresses`) recording the address that triggered a cancel; indexed for lookup.

### Changed
- `actions/dispenser.js` (format 1 cancel) and `actions/sweep.js` (dispenser cancel branch), now pass `SOURCE` as the canceller when writing the `cancelling` status row, so `dispenser_close` has the canceller identity available.
- `actions/dispenser_close.js` resolves the escrow destination in priority order: SWEEP destination, recorded canceller, then dispenser SOURCE, matching the spec's close-path escrow rules.
- `db.js createDispenserStatus()`: accepts optional `cancelled_by` address; writes/updates the new `cancelled_by_id` column.
- `db.js createAddressOption()` / `getAddressPreferences()` read/write the new `dispenser_preference` column, defaulting to 1 (owner only) when unset.
- `sql/addresses.sql`: added `dispenser_preference BIGINT UNSIGNED` column.
- `test/unit/actions/address.test.js` / `test/fixtures/mocks.js`: parameter helper and `makeParams()` signature updated for the new `DISPENSER_PREFERENCE` field position; `getDispenserCanceller` stub added to the mock DB.

## [2.5.0] - 2026-04-08

### Added
- `actions/price.js` is a new PRICE action handler supporting v0 (validator COIN/FIAT snapshots with PBFT-quorum-verified Ed25519 signatures) and v1 (user TOKEN/FIAT oracles), pushing validated results to `xchain-hub` for cross-chain aggregation.
- `sql/prices.sql` is a new action table storing one row per PRICE transaction, covering both v0 (`round_number`, `pairs_json`, `sigs_json`) and v1 (`coin_id`, `tick_id`, `fiat_id`, `value`, `fee`) fields.
- `ed25519.js` is a lightweight Ed25519 verification helper on Node's built-in `crypto`, providing `pubkeyFromHex()`, `verify()`, and `buildPriceV0Payload()` for canonical payload construction matching the hub signer format.
- `hub_client.js` is a dependency-free JSON-RPC client (Node's built-in `http`/`https`) for pushing chain-tip, price-round, and oracle-price data to `xchain-hub`.
- `hub_db_sync.js` is a WebSocket sync client that bootstraps and maintains a local, idempotent copy of the hub's `price_snapshots`/`oracle_prices` tables, falling back to polling when `ws` is unavailable and opt-in via `HUB_DB_SYNC_ENABLED=true`.
- Adds a third database connection in `XChainIndexer.js` (`hubDb`), a local read-only copy of hub cross-chain infrastructure tables, created when `HUB_DB_HOST`/`HUB_DB_NAME` are set.
- Tier 3 oracle publisher staking support in `configs/BTC.js`: `STAKING.TIERS[3]` = 500 XCHAIN, `STAKING.ACTIVATION_DELAY_BLOCKS` = 6.
- `DOGE_ADDRESS` field on Tier 3 STAKE actions validates D-prefix, 34-char base58 format and is recorded in `stakes.doge_address`.
- Adds a 6-block activation delay for all validator state changes (STAKE, UNSTAKE, DELEGATE, REVOKE_DELEGATION) via new `activation_block`/`deactivation_block` columns, filtering active-stake queries by both to eliminate reorg edge cases up to 5 blocks.
- `createValidatorReward()` in `db.js` resolves a signing pubkey to its staking source address and writes to `validator_rewards`, called by the new `pushvalidatorrewards` JSON-RPC endpoint when the hub's RewardTracker pushes reward records.
- `getActiveStakeCount(tier, blockIndex)` in `db.js`: counts active stakes at a given tier for PBFT quorum calculation in PRICE v0 signature validation.
- `getOraclePrice()` and `getOraclePricesInTimeRange()` in `db.js`: query helpers for `oracle_prices` with `effective_at` gating (enforces the 24-hour price lock window).
- `reverseOraclePriceMatch()` in `utility.js` performs user-oracle reverse price matching for FIAT dispensers, combining PRICE v1 (TOKEN/FIAT) with PRICE v0 (COIN/FIAT) and walking historical prices newest-first within a 24-hour window.
- `ORACLE_ADDRESS` field on DISPENSER (format 0) references a user PRICE v1 oracle for TOKEN/FIAT pricing, making `FIAT_AMOUNT` optional and routing `dispense.js` to the oracle price-match path when set.
- `oracle_address_id` column on `dispensers` table (FK to `index_addresses`).
- New `pushvalidatorrewards` JSON-RPC endpoint on indexer `api.js` (requires `INDEXER_API_KEY`) receives reward pushes from the hub's `RewardTracker` and writes to `validator_rewards`.
- `HubClient.pushChainTip()` called after every successful block commit in `XChainIndexer.js`: anchors oracle rounds to BTC chain tip (fire-and-forget, never blocks indexing).
- `EUR` and `KRW` added to `config.FIATS` and `sql/index_fiats.sql`: 12 supported FIAT currencies total.
- `PRICE` action registered in `protocol_changes.js`, `actions.js`, and decoder `VALID_ACTION_NAMES`.

### Changed
- `getLatestPrice(coinPair, blockHeight)` in `db.js` now filters `reference_block <= blockHeight`, so two nodes processing the same block always see the same price.
- `utility.js validateNativeCoinFee()`: passes `data['BLOCK_INDEX']` to `getLatestPrice()` and prefers the local hub DB connection (`db.indexer.hubDb`) when available.
- `utility.js reversePriceMatch()`: same hub DB preference for price snapshots.
- `db.js` `Database` constructor, now stores `this.indexer` reference so dependent code can resolve `db.indexer.hubDb` automatically.
- `actions/stake.js` format expands to `VERSION|TIER|CHAINS|SIGNING_PUBKEY|DOGE_ADDRESS`, adding tier 3 (empty CHAINS, required DOGE_ADDRESS; tiers 1/2 require empty DOGE_ADDRESS) and computing `ACTIVATION_BLOCK = BLOCK_INDEX + 6`.
- `actions/unstake.js` accepts tier 3 with a block-gated active-stake lookup, setting `deactivation_block = BLOCK_INDEX + 6` on the parent stake when valid.
- `actions/delegate.js` accepts new delegations with a 6-block activation delay and a block-gated active-stake lookup.
- `actions/revoke_delegation.js` sets `deactivation_block = BLOCK_INDEX + 6` on the parent delegation when valid, with a block-gated active-delegation lookup.
- `actions/claim_rewards.js`: active-stake lookup gated by block index.
- `actions/dispense.js`: FIAT dispenser flow now branches on `dispenser.ORACLE_ADDRESS`: uses `reverseOraclePriceMatch()` (user oracle path) when set, otherwise uses existing `reversePriceMatch()` (validator path).
- `actions/dispenser.js` adds an `ORACLE_ADDRESS` parser and validation, requiring `FIAT_CODE` and making `FIAT_AMOUNT` optional when set.
- `actions/deploy.js` and `actions/execute.js`: `getOracleDataForVM()` calls now prefer `actions.hubDb || indexerDb`.
- `sql/stakes.sql`: added `doge_address`, `activation_block`, `deactivation_block` columns with indexes.
- `sql/delegations.sql`: added `activation_block`, `deactivation_block` columns with indexes.
- `sql/dispensers.sql`: added `oracle_address_id` column with index.
- `sql/index_fiats.sql`: added EUR and KRW rows; fixed spelling (Australian, Britain, Brazilian).
- `db.js createStake()` / `setStakeDeactivation()` / `createDelegation()` / `setDelegationDeactivation()`: write and update the new activation/deactivation block columns.
- `db.js createDispenser()` / `getDispenserInfo()`: write and return `oracle_address_id` / `oracle_address`.
- `XChainIndexer.js` constructor accepts hub DB connection parameters and creates a `HubClient` for fire-and-forget pushes plus an opt-in `HubDbSync` for local hub DB maintenance.
- `api.js` adds the `pushvalidatorrewards` write endpoint (optional `INDEXER_API_KEY` auth) and passes hub DB env vars through to `XChainIndexer`.
- `actions.js`: `Actions` class now exposes `hubDb` and `hubClient` to action instances via the constructor.

## [2.4.0] - 2026-04-07

### Added
- `getPricesInTimeRange()` in `db.js`: queries finalized oracle price snapshots within a time range (newest-first)
- `reversePriceMatch()` in `utility.js`: floor-based reverse price matching for FIAT dispensers against historical oracle snapshots within a 24-hour window
- `FIAT_DISPENSER_PRICE_WINDOW` config (86400 seconds), configurable price matching window for FIAT dispensers
- FIAT-aware dispense logic in `dispense.js`: uses reverse price matching to determine token units for FIAT-priced dispensers

### Fixed
- `createDispenser()` in `db.js`: `data['FIAT']` changed to `data['FIAT_CODE']` so `fiat_id` is stored correctly
- `dispensers.sql`: `fiat_amount` column changed from `BIGINT UNSIGNED` to `VARCHAR(250)` to preserve decimal values (e.g., "0.05")

### Changed
- `findMatchingDispensers()` in `db.js`: FIAT dispensers are now included regardless of `coin_amount` vs `get_amount` comparison; actual matching deferred to `dispense.js`

## [2.3.0] - 2026-04-07

### Added
- `coin` column in `messages` table for cross-chain messaging, identifies the destination address network (BTC, LTC, DOGE)
- COIN field validation in MESSAGE action parser

### Changed
- MESSAGE format strings updated to include COIN field: `VERSION|COIN|DESTINATION|...`
- `createMessage()` stores the COIN value alongside other message fields

## [2.2.2] - 2026-04-07

### Changed
- `MESSAGE_ENCRYPTION_METHODS` config updated to `[1, 2, 3]`: reordered to 1=ECIES, 2=ECDH, 3=AES
- Updated encryption method comment in `message.js` action handler

## [2.2.1] - 2026-04-06

### Changed
- Move coverage badge to its own line in README.md for cleaner formatting

### Changed
- README: update features list to reflect all 29 action types, VM integration, hub staking, COINPay, unified gas fees, contract derived addresses, and three block hashes

## [2.2.0] - 2026-04-03

### Added
- VM runtime integration, EXECUTE actions now run contract code in sandboxed V8 isolates via xchain-vm
- Full emission routing, contracts can emit 16 action types (SEND, DESTROY, ISSUE, etc.) processed through existing handlers
- `processEmission()`, `getActionHandler()`, `buildActionParams()` methods in execute.js for routing emitted actions
- Savepoint-based atomicity for VM execution, state changes and emissions roll back together on failure
- `getContractState()`, `createContractState()`, `createContractEmission()` DB methods for VM state persistence
- `createSavepoint()`, `releaseSavepoint()`, `rollbackToSavepoint()` DB methods for nested transaction control
- `deleteContract()` DB method for constructor failure rollback
- `getOracleDataForVM()` and `getCrossChainDataForVM()` stubs (return null until Track B / Phase 4)
- `api_version` column on `contracts` table (default 1) for future gateway versioning
- Deploy-time syntax validation via `vm.validateSyntax()`: rejects invalid code before charging gas
- Deploy-time float usage warnings via `vm.checkFloatWarnings()`
- Contract derived address creation (`C:<CHAIN>:<action_index>`) in deploy.js
- Constructor execution, DEPLOY with CONSTRUCTOR_PARAMS runs `initialize` method through the VM
- Per-block VM compilation cache lifecycle (`beginBlock()`/`endBlock()`) in XChainIndexer.js
- Deterministic block hash derivation from block_index + block_time (until decoder provides real hashes)
- Gas fee recalculation based on actual VM gas usage (not just base gas)
- `emission_params.test.js`: mandatory format validation for all 16 emittable action types

### Changed
- execute.js: replaced TODO block with full VM execution, savepoint atomicity, and emission processing
- deploy.js: added syntax validation, derived address creation, constructor execution, api_version support
- deposit.js: migrated from `contract_balances` table to derived address credits/debits in standard ledger
- withdraw.js: migrated from `contract_balances` solvency check to `getAddressBalances()` on derived address
- actions.js: instantiates XChainVM at startup (graceful fallback if xchain-vm not installed)
- actions.test.js: added VM/staking handler stubs, updated DEPLOY routing test (no longer aliased to ISSUE)

## [2.1.0] - 2026-04-02

### Added
- Per-block contract hash (SHA-256) covering contracts, contract_state, contract_executions, contract_emissions, deposits, and withdrawals tables
- `contract_hash_id` column on `blocks` table, following the existing ledger_hash/actions_hash pattern
- Contract hash displayed in block parsing log output alongside ledger and actions hashes

## [2.0.0] - 2026-04-02

### Added
- Hub staking actions: STAKE, UNSTAKE, DELEGATE, REVOKE_DELEGATION, CLAIM_REWARDS (BTC-only)
- VM actions: DEPLOY, EXECUTE, DEPOSIT, WITHDRAW (all chains)
- Unified gas fee schedule with GAS_PRICE, GAS_SCHEDULE config across all chains
- New shared table: index_pubkeys for Ed25519 signing key normalization
- Staking tables: stakes, unstakes, delegations, validator_rewards, reward_claims
- VM tables: contracts, contract_state (append-only), contract_executions, contract_emissions, contract_balances, deposits, withdrawals
- DB methods: getPubkeyId, getOrCreatePubkeyId, createStake, createUnstake, createDelegation, createRevokeDelegation, createRewardClaim, getActiveStakeBySource, getActiveStakeByPubkey, getActiveDelegation, getUnclaimedRewardTotal
- DB methods: createContract, getContract, getStatusString, createContractExecution, createDeposit, createWithdrawal, updateContractBalance, getContractBalance, updateContractBalances
- Fee utility methods: getUnifiedTransactionFee, getUnifiedExpirationFee, getFeePaymentMode, validateNativeCoinFee (stub for Track B)
- Protocol changes: STAKE, UNSTAKE, DELEGATE, REVOKE_DELEGATION, CLAIM_REWARDS, DEPLOY, EXECUTE, DEPOSIT, WITHDRAW, UNIFIED_FEES, VM_ACTIONS
- Rollback support for all new tables including contract_emissions deletion and contract_balances recalculation

### Changed
- Fee schedule: unified gas model replaces per-chain fee constants (gated by UNIFIED_FEES protocol change)
- Expiration free days reduced from 182 to 90 across all chains (unified schedule)
- Flat fee rate across all chains (~2 XCHAIN/yr via gas schedule)
- Updated fee handlers in issue.js, airdrop.js, dividend.js, order.js, dispenser.js, swap.js with UNIFIED_FEES gating
- Fees table schema: added gas_cost, gas_price, xchain_amount, payment_mode, fee_preference, fee_version columns
- Removed DEPLOY → ISSUE alias (DEPLOY reclaimed for VM contract deployment)

## [1.15.0] - 2026-04-02

### Added
- COINPAY action handler: processes native coin payments that fulfill COINPay obligations
- Per-output processing pattern (dispense-style): only the output matching payee address and amount triggers settlement
- Settlement logic: releases escrowed tokens to buyer, records payment in coinpays table, updates obligation/match/order statuses
- Order finalization on COINPAY: marks orders complete when fully filled, finalizes cancelling/expiring orders when all obligations resolve
- Database methods: createCoinpay, getOrderMatchAmounts

## [1.14.0] - 2026-04-02

### Changed
- ORDER action: detect native coin sides (null/empty TICK), skip token validation, balance check, and escrow for native coin GIVE; use COIN_DECIMALS for amount format validation; reject coin-for-coin orders
- ORDER cancel (format 1): two-phase cancel with pending COINPay obligations (cancelling status)
- ORDER_MATCH: detect native coin matches, create COINPay obligations instead of instant settlement, set settlement_type='coinpay' and status='pending_coinpay'
- ORDER_EXPIRE: two-phase expiration with pending COINPay obligations (expiring status)
- getOrderInfo query: LEFT JOIN on ticker tables for null tick support
- findOrderMatches query: NULL-safe tick comparison for native coin order matching
- getOrderAmountsRemaining: include pending_coinpay status in remaining calculation
- createOrderMatch: add settlement_type column support
- Test mocks: add all coinpay DB method stubs

## [1.13.0] - 2026-04-02

### Added
- COINPay Phase 1: core infrastructure for native coin DEX pairs (BTC/LTC/DOGE)
- Database tables: coinpay_obligations, coinpays, coinpay_expires, coinpay_statuses
- settlement_type column on order_matches table (instant/coinpay)
- COINPAY and COINPAY_EXPIRE protocol change registrations
- COINPAY_EXPIRE action handler with obligation expiration, escrow release, and order state finalization
- Database methods: createCoinpayObligation, createCoinpayStatus, createCoinpayExpire, getCoinpayObligationInfo, getExpiredCoinpayObligations, getOrderMatchOrders, getPendingCoinpayObligationsByOrder
- Expired COINPay obligation processing in block expiration loop
- Rollback support for all coinpay tables with market pair recalculation
- COIN_DECIMALS (8) and COINPAY_EXPIRATION (7200s) config values

## [1.12.1] - 2026-04-01

### Changed
- Rewrite README with features, quick start, scripts, documentation links, and test suite breakdown
- Remove inline ACTION commands table in favor of xchain-documentation/indexer/ACTIONS.md reference

## [1.12.0] - 2026-04-01

### Added
- Regression testing suite with tiered tag-based execution across all existing test suites
- @regression @tier1 tags on core state integrity tests (ISSUE, SEND, MINT, DESTROY, balance arithmetic, fees)
- @regression @tier2 tags on lifecycle and matching tests (ORDER, DISPENSER, SWAP, AIRDROP, DIVIDEND)
- @regression @tier3 tags on infrastructure tests (block discovery, reorg, rollback, routing, config, protocol changes)
- @regression @tier4 tags on all security tests (SQL safety, input validation, arithmetic integrity, config validation)
- npm scripts: test:regression (all tiers), test:regression:fast (tier1+tier4 only, <60s), test:regression:full (all tiers with extended timeout)
- 958 unit-level regression tests passing across all four tiers
- 442 fast regression tests (tier1+tier4) passing in ~2 seconds
- Comprehensive regression testing plan documented separately

## [1.11.0] - 2026-04-01

### Added
- Mutation testing suite with 125 tests across 5 suites assessing test suite effectiveness
- Custom mutation testing engine with runtime monkey-patching via sinon stubs
- 12 mutation operator types: AOR, ROR, LCR, UOI, SVR, SDL, BCR, SBR, EMR, ACR, PRM, EHR
- Tier 1 math mutations (36 tests): bcadd/bcsub/bcmul/bcdiv operator swaps, boundary conditions, parameter reorder
- Tier 1 validation mutations (28 tests): isValidAmountFormat, isCryptoAddress, hasBalance, isNull negation and boundary
- Tier 1 action mutations (32 tests): Send/Destroy/Issue parse() guard deletion, value replacement, logical connector bypass
- Tier 2 balance mutations (18 tests): getTokenSupply formula mutations, createLedgerChangeRecord whitelist, SQL filter verification
- Tier 2 state mutations (11 tests): consolidateLedgerRecords array/separator mutations, debitBalances arithmetic, rollback boundary
- MutationRegistry singleton for cross-suite result accumulation and reporting
- Console mutation report with per-operator breakdown and survived mutant identification
- JSON report generation via MUTATION_REPORT=1 environment variable
- npm scripts: test:mutation, test:mutation:tier1, test:mutation:report
- Mutation score: 90.4% (113/125 killed; 12 survived are confirmed equivalent mutants)

## [1.10.0] - 2026-04-01

### Added
- Chaos engineering test suite with 42 tests across 5 suites verifying resilience mechanisms
- Circuit breaker state machine tests (12 tests): closed/open/half-open transitions, threshold, cooldown, per-instance isolation
- Exponential backoff and retry tests (8 tests): delay doubling, jitter, max cap, attempt limits
- Query error propagation tests (8 tests): re-throw in transactions, safe fallback outside, connection release
- Watchdog timeout tests (6 tests): resolve/reject behavior, label inclusion, timer cleanup
- Block processing resilience tests (8 tests): rollback on failure, watchdog timeout, recovery, multi-tx blocks
- Chaos test harness with FakePool and FakeConnection for controlled fault injection
- npm script: test:chaos

## [1.9.1] - 2026-04-01

### Added
- safeToString() utility for defensive string conversion of objects with broken or missing toString

### Fixed
- normalizeDataValues() crash on objects with toString overridden to a non-function, now uses safeToString(), falls back to null
- isValidAmountFormat() crash on objects/arrays with broken toString, now uses safeToString(), rejects unconvertible values while still accepting mathjs bignumbers

## [1.9.0] - 2026-04-01

### Added
- Block processing watchdog timeout (5 min), detects deadlocks and infinite loops, rolls back stalled blocks
- Circuit breaker on database connections, opens after 10 consecutive failures, 30s cooldown before retry
- Exponential backoff with jitter on connection retries, prevents thundering herd on database recovery
- Connection pool validation via minDelayValidation (3s), detects stale/half-open connections after network partitions
- withTimeout() utility for promise-based timeout enforcement

### Fixed
- doQuery() now re-throws errors inside ACID transactions instead of silently returning empty results

## [1.8.1] - 2026-04-01

### Fixed
- bcnum() no longer crashes on non-numeric, NaN, or Infinity inputs, returns bignumber(0) as safe fallback
- bcnum() trims whitespace from string inputs before parsing to prevent mathjs DecimalError
- bcdiv() returns bignumber(0) on division by zero instead of returning Infinity
- isInteger() no longer crashes on objects with broken toString, returns false for non-primitive types, supports bignumber objects via toNumber()
- getFormatVersion() no longer crashes on object inputs, returns null; correctly rejects decimal strings like '1.5' instead of truncating to integer
- setNumberFormats() uses isNumeric() guard instead of try/catch for bcnum() calls
- Address handler validates numeric input before bcnum() conversion to prevent DecimalError crash
- Issue and Dividend handlers use Object.assign() instead of structuredClone() to prevent DataCloneError on bignumber objects during BATCH processing
- normalizeDataValues() removed redundant ENCRYPTION_METHOD truncation that conflicted with NUMBER_FIELDS validation
- bcgt/bclt/bcgte/bclte and hasBalance() routed through bcnum() for consistent input validation

## [1.8.0] - 2026-04-01

### Added
- Property-based fuzz testing suite with 123 tests across 8 test files using fast-check
- Custom fast-check arbitraries for amounts, tick names, addresses, hashes, and ACTION data strings
- Tier 1 suites: validation functions, BigNumber math, normalizeDataValues, processTransaction crash safety, BATCH handler invariants
- Tier 2 suites: tick name handling through Issue handler, ISSUE+MINT lifecycle crash safety
- Tier 3 suites: Send handler, balance operations, lock validation, ledger consolidation, getFormatVersion edge cases
- Crash report logging in processTransaction fuzz suite documenting known error patterns
- npm scripts: test:fuzz, test:fuzz:quick (@tier1 only), test:fuzz:full (10K runs)
- fast-check devDependency for property-based testing

### Discovered
- getFormatVersion crashes on objects with null toString (utility.js:198)
- isInteger crashes on objects with broken toString (utility.js:165)
- bcnum silently accepts 'NaN' and 'Infinity' strings via mathjs
- bcdiv returns Infinity on division by zero instead of throwing
- structuredClone fails in Issue handler when data contains bignumber objects (issue.js:108)
- normalizeDataValues MESSAGE truncation re-introduces strings after NUMBER_FIELDS nullification
- Address handler calls bcnum on non-numeric data without validation (address.js:90)
- getFormatVersion truncates decimal strings (e.g., '1.5' → 1) due to isFloat type mismatch

## [1.7.0] - 2026-04-01

### Added
- Performance and load testing suite with 15 tests across 5 scenario files measuring indexer throughput, latency, and resource utilization
- Baseline throughput benchmarks for empty, light, normal, and heavy block loads
- Per-action-type benchmarks comparing SEND, ISSUE+MINT, ORDER, and mixed workloads
- Sustained load test with configurable duration and degradation detection
- Spike load tests simulating sudden traffic surges and bursty patterns
- Scaling tests measuring sanity check and market update cost across 10-200 tokens
- Instrumented block processor with per-phase timing (decoderRead, actionProcessing, expirations, cancellations, blockCreation, marketUpdates, sanityCheck, commit)
- Metrics collector tracking block timing distributions (min/avg/p50/p95/p99/max), memory usage, and event loop delay
- Report generator producing console summaries, JSON data files, and Markdown reports
- Bulk data generator with 5 action profiles: send-only, normal, token-launch, heavy-dex, mixed-heavy
- `npm run test:perf` and per-scenario scripts (`test:perf:baseline`, `test:perf:benchmarks`, `test:perf:sustained`, `test:perf:spike`, `test:perf:scaling`)

## [1.6.0] - 2026-04-01

### Added
- Security test suite with 47 tests across 6 files validating vulnerability fixes and regression guards
- Tests cover negative amount rejection, parameter injection, DECIMAL precision clamping, ledger table whitelist, balance arithmetic integrity, and startup configuration validation
- `npm run test:security` script for running security tests in isolation

## [1.5.1] - 2026-04-01

### Fixed
- Reject negative amounts in `isValidAmountFormat()` to prevent balance inflation via sign bypass
- Clamp token decimal precision to [0, 18] in `getTokenDecimalPrecision()` to prevent SQL injection via DECIMAL CAST
- Whitelist table names in `createLedgerChangeRecord()` to prevent SQL injection
- Validate database name format in `createDatabase()` and use backtick quoting
- Mask SQL error details in logs to prevent information disclosure

### Changed
- Add `connectTimeout`, `acquireTimeout`, `idleTimeout` to MariaDB connection pool
- Restrict CORS to configured origin (defaults to `http://localhost`, POST-only)
- Validate all required environment variables at startup with fail-fast behavior

## [1.5.0] - 2026-04-01

### Added
- Smoke test suite with 15 tests across 6 files validating service startup, DB connectivity, API liveness, action processing, and indexer lifecycle
- Unit smoke mode (`npm run test:smoke:unit`) runs in ~1s with no external dependencies
- Connected smoke mode (`npm run test:smoke:connected`) validates DB pools, schema, tables, JSON-RPC ping, and start/stop lifecycle against MariaDB
- Combined `npm run test:smoke` script for running all smoke tests

## [1.4.0] - 2026-04-01

### Added
- Boundary test suite with 91 tests across 12 files covering amount precision, string limits, timestamp/expiration edges, batch composition, order matching, dispenser dispense, token state machine, fee activation, and address validation
- `npm run test:boundary` script for running boundary tests in isolation
- Tests document production behavior findings: mathjs precision loss at 10^21+1, DESCRIPTION/MEMO off-by-one asymmetry, SLEEP RESUME_BLOCK boundary semantics

## [1.3.0] - 2026-04-01

### Added
- End-to-end test suite with 43 tests across 6 scenario files validating the full data pipeline through xchain-explorer API
- E2E test infrastructure: explorer launcher, HTTP API client, API assertion helpers
- `npm run test:e2e` script for running E2E tests against MariaDB + explorer API
- Coverage for token lifecycle, DEX orders, dispensers, reorgs, error handling, pagination, and query patterns via Explorer HTTP endpoints

## [1.2.1] - 2026-04-01

### Fixed
- Integration test DB connection reads credentials from `.env` file instead of hardcoded `root`/`test` defaults
- `seedGasToken` ISSUE had wrong MAX_MINT (8 instead of 999999999), causing MINT and downstream actions to fail
- Multi-block YTOKEN ISSUE MAX_MINT too low (100) for MINT of 200
- Block count assertion corrected from 4 to 103 (accounts for gas setup blocks 1-3 plus indexer gap-fill)

## [1.2.0] - 2026-04-01

### Added
- Integration test suite with 109 tests across 6 scenario files (97 passing)
- Test infrastructure: decoder seeder, indexer launcher, assertion helpers, DB connection manager
- `npm run test:integration` script for running integration tests against MariaDB
- Coverage for block discovery, token lifecycle, DEX orders, dispensers, reorgs, and error handling

### Fixed
- Rollback used `block_index > ?` instead of `>= ?`, leaving data at the reorg block uncleaned
- `normalizeDataValues()` nullified LOCK fields when values were bignumber or string (broke all LOCK_* flags set via protocol actions)
- `isValidValue()` could not match bignumber objects against valid value arrays (broke SWEEP action)

## [1.1.0] - 2026-03-31

### Added
- Comprehensive unit test suite with 820 tests across 34 test files
- Test coverage for all 9 core modules and 27 action handlers
- Mock infrastructure (MockDatabase, fixtures, config loader) for isolated testing
- Mocha and Sinon as dev dependencies
- `npm test` script for running the full unit test suite
- `.mocharc.yml` configuration file
- `.env` added to `.gitignore`
