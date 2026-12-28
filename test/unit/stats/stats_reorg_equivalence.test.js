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
 *********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { getTestConfig } = require('../../fixtures/config.js');
const { toSqlite } = require('../../helpers/sqlMigrationDb.js');
const Database = require('../../../src/db');
const Utility = require('../../../src/utility');
const addressFamily = require('../../../src/stats/families/address.js');
const { SHARED_BUCKET_OWNERS } = require('../../../src/stats/rows.js');

const SQL_DIR = path.join(__dirname, '..', '..', '..', 'src', 'sql');

const TABLES = [
    'blocks.sql', 'transactions.sql', 'actions.sql',
    'index_statuses.sql', 'index_coins.sql', 'index_tickers.sql', 'index_addresses.sql',
    'index_actions.sql', 'index_transactions.sql',
    'addresses.sql', 'issues.sql', 'sends.sql', 'balances.sql', 'credits.sql', 'debits.sql',
    'escrows.sql',
    'tokens.sql', 'dispensers.sql', 'dispenses.sql', 'dispenser_statuses.sql',
    'dispenser_edits.sql', 'markets.sql', 'orders.sql', 'order_statuses.sql',
    'order_matches.sql', 'coinpay_statuses.sql', 'swaps.sql', 'swap_statuses.sql',
    'swap_edits.sql', 'swap_matches.sql', 'validator_rewards.sql',
    'anchor_reward_reconcile_log.sql', 'stakes.sql', 'unstakes.sql',
    'capability_slash_debits.sql', 'attest_validator_stats.sql', 'contracts.sql',
    'contract_stakes.sql', 'contract_executions.sql', 'contract_state.sql',
    'contract_emissions.sql', 'deposits.sql', 'withdrawals.sql', 'polls.sql', 'votes.sql',
    'vote_delegations.sql', 'stats_counts.sql', 'stats_members.sql', 'stats_token.sql',
    'stats_address.sql', 'stats_dispenser.sql', 'stats_market.sql'
];
const STATS_TABLES = [
    'stats_counts', 'stats_members', 'stats_token',
    'stats_address', 'stats_dispenser', 'stats_market'
];
const READY_FAMILIES = [
    'address', 'contract', 'dispense_week', 'dispenser', 'execution', 'governance',
    'market', 'order', 'reward', 'staking', 'swap', 'token'
];
const CURSOR_BUCKETS = new Set([
    'contract.cursor', 'dispense_week.cursor', 'dispenser.cursor', 'execution.cursor',
    'governance.cursor', 'market.cursor', 'order.cursor', 'reward.cursor',
    'staking.cursor', 'swap.cursor', 'token.cursor'
]);
const PATH_LAST_INDEXES = new Set(READY_FAMILIES.map(name => 'meta.' + name + '.ready').concat([
    'gov.ballots', 'reward_day.20466:anchor_bundle',
    'reward_day_amount.20466:anchor_bundle', 'reward_type_amount.anchor_bundle',
    'reward_type_count.anchor_bundle', 'total.addresses_used', 'total.markets',
    'total.markets_active', 'total.markets_native_volume_24h', 'total.markets_priced',
    'total.rewards', 'total.tokens'
]));
const SNAPSHOT_ORDER = {
    stats_counts: 'scope, bucket',
    stats_members: 'scope, entity_id',
    stats_token: 'tick_id',
    stats_address: 'source_id',
    stats_dispenser: 'dispenser_action_index',
    stats_market: 'market_tick1_id, market_tick2_id'
};
const SNAPSHOT_PRIMARY_KEYS = {
    stats_counts: ['scope', 'bucket'],
    stats_members: ['scope', 'entity_id'],
    stats_token: ['tick_id'],
    stats_address: ['source_id'],
    stats_dispenser: ['dispenser_action_index'],
    stats_market: ['market_tick1_id', 'market_tick2_id']
};
const MONDAY = Date.UTC(2026, 0, 5) / 1000;
const STATUS = Object.freeze({
    valid: 1,
    invalid: 2,
    open: 3,
    complete: 4,
    cancelled: 5,
    pendingCoinpay: 6,
    fulfilled: 7,
    expired: 8,
    reverted: 9,
    completed: 10,
    refused: 11
});
const LIVE_BACKFILL_UPDATED_BLOCKS = updatedBlockExpectations(30, {
    0: [
        'stats_counts:meta/address.ready', 'stats_counts:meta/contract.ready',
        'stats_counts:meta/dispense_week.ready', 'stats_counts:meta/dispenser.ready',
        'stats_counts:meta/execution.ready', 'stats_counts:meta/governance.ready',
        'stats_counts:meta/market.ready', 'stats_counts:meta/order.ready',
        'stats_counts:meta/reward.ready', 'stats_counts:meta/staking.ready',
        'stats_counts:meta/swap.ready', 'stats_counts:meta/token.ready'
    ],
    1: ['stats_counts:total/addresses_registered', 'stats_members:address_reg/101'],
    2: ['stats_counts:total/tokens'],
    4: [
        'stats_counts:order_day/1767830400', 'stats_counts:total/markets',
        'stats_counts:total/markets_active', 'stats_counts:total/markets_native_volume_24h',
        'stats_counts:total/markets_priced', 'stats_members:order/401', 'stats_market:0/1'
    ],
    6: [
        'stats_counts:order_day/1768003200', 'stats_counts:order_state/open',
        'stats_counts:order_week/1767571200', 'stats_counts:total/orders',
        'stats_members:order/601'
    ],
    7: [
        'stats_counts:swap_pair/TBTC\tALL\tTBTC\tOTHER', 'stats_counts:swap_state/open',
        'stats_counts:total/swaps', 'stats_members:swap/701'
    ],
    8: [
        'stats_counts:reward_day/20465:anchor_bundle',
        'stats_counts:reward_day_amount/20465:anchor_bundle'
    ],
    10: ['stats_counts:stake_key_valid/1', 'stats_counts:stake_source_valid/1'],
    11: [
        'stats_counts:stake_key_active/2', 'stats_counts:stake_key_valid/2',
        'stats_counts:stake_month/2026-01', 'stats_counts:stake_rows/all',
        'stats_counts:stake_source_valid/2', 'stats_counts:stake_version/1',
        'stats_counts:total/stake_signing_keys', 'stats_counts:total/stakers'
    ],
    13: ['stats_counts:exec_caller/00000000000000000003', 'stats_counts:exec_status/valid'],
    15: ['stats_members:gov_ballot/1501', 'stats_address:5'],
    22: [
        'stats_counts:contract_code/deferred-code', 'stats_counts:contract_deployer/3',
        'stats_counts:contract_feature/cooldown',
        'stats_counts:contract_feature/owner_withdraw_optin',
        'stats_counts:contract_status/valid', 'stats_counts:dispense_buyer/6',
        'stats_counts:dispense_week_tries/1769385600',
        'stats_counts:dispense_week_valid/1769385600',
        'stats_counts:total/contract_code_hashes', 'stats_counts:total/contract_deployers',
        'stats_counts:total/contracts', 'stats_counts:total/contracts_valid',
        'stats_counts:total/dispense_buyers', 'stats_counts:total/dispenses',
        'stats_counts:total/dispenses_valid', 'stats_members:contract/1201', 'stats_token:1'
    ],
    23: [
        'stats_counts:gov/ballots', 'stats_counts:match_bucket/coinpay_waiting',
        'stats_counts:total/order_matches', 'stats_members:gov_ballot/2302',
        'stats_members:order_match/2301', 'stats_address:6'
    ],
    24: [
        'stats_counts:gov_delegations/1', 'stats_counts:total/swap_matches',
        'stats_members:swap_match/2401', 'stats_address:3', 'stats_address:7'
    ],
    25: [
        'stats_counts:reward_type_amount/anchor_bundle',
        'stats_counts:reward_type_count/anchor_bundle', 'stats_counts:total/rewards'
    ],
    26: [
        'stats_counts:stake_amount/deactivated', 'stats_counts:stake_rows/active',
        'stats_counts:stake_rows/deactivated', 'stats_counts:total/stake_active_signing_keys',
        'stats_counts:unstake_amount/completed', 'stats_counts:unstake_month/2026-01',
        'stats_counts:unstake_rows/completed', 'stats_members:stake/1001',
        'stats_members:unstake/2601', 'stats_address:1'
    ],
    27: ['stats_members:stake/1101', 'stats_address:8'],
    28: [
        'stats_counts:exec_caller/00000000000000000004',
        'stats_counts:exec_contract_callers/00000000000000001201',
        'stats_counts:exec_contract_calls/00000000000000001201',
        'stats_counts:exec_contract_last/00000000000000001201',
        'stats_counts:exec_method/accept',
        'stats_counts:exec_pair/00000000000000001201:00000000000000000004',
        'stats_counts:exec_status/reverted'
    ],
    29: ['stats_counts:gov/polls_finalized', 'stats_members:gov_poll/1401', 'stats_address:4']
});
const ROLLBACK_SHORT_UPDATED_BLOCKS = updatedBlockExpectations(20, {
    0: [
        'stats_counts:meta/address.ready', 'stats_counts:meta/contract.ready',
        'stats_counts:meta/dispense_week.ready', 'stats_counts:meta/dispenser.ready',
        'stats_counts:meta/execution.ready', 'stats_counts:meta/governance.ready',
        'stats_counts:meta/market.ready', 'stats_counts:meta/order.ready',
        'stats_counts:meta/reward.ready', 'stats_counts:meta/staking.ready',
        'stats_counts:meta/swap.ready', 'stats_counts:meta/token.ready'
    ],
    1: ['stats_counts:total/addresses_registered', 'stats_members:address_reg/101'],
    2: ['stats_counts:total/tokens'],
    4: [
        'stats_counts:order_day/1767830400', 'stats_counts:total/markets',
        'stats_counts:total/markets_active', 'stats_counts:total/markets_native_volume_24h',
        'stats_counts:total/markets_priced', 'stats_members:order/401', 'stats_market:0/1'
    ],
    6: [
        'stats_counts:order_day/1768003200', 'stats_counts:order_state/open',
        'stats_counts:order_week/1767571200', 'stats_counts:total/orders',
        'stats_members:order/601'
    ],
    7: [
        'stats_counts:swap_pair/TBTC\tALL\tTBTC\tOTHER', 'stats_counts:swap_state/open',
        'stats_counts:total/swaps', 'stats_members:swap/701'
    ],
    8: [
        'stats_counts:reward_day/20465:anchor_bundle',
        'stats_counts:reward_day_amount/20465:anchor_bundle'
    ],
    10: ['stats_counts:stake_key_valid/1', 'stats_counts:stake_source_valid/1'],
    11: [
        'stats_counts:stake_key_active/2', 'stats_counts:stake_key_valid/2',
        'stats_counts:stake_month/2026-01', 'stats_counts:stake_rows/all',
        'stats_counts:stake_source_valid/2', 'stats_counts:stake_version/1',
        'stats_counts:total/stake_signing_keys', 'stats_counts:total/stakers'
    ],
    13: ['stats_counts:exec_caller/00000000000000000003', 'stats_counts:exec_status/valid'],
    15: ['stats_members:gov_ballot/1501', 'stats_address:5'],
    26: ['stats_counts:stake_rows/active', 'stats_counts:total/stake_active_signing_keys']
});

function makeVenue(){
    const sql = makeAcceptanceDb();
    let statements = 0;
    const db = Object.create(Database.prototype);
    db.config = getTestConfig();
    db.util = new Utility();
    db.transactionConnection = null;
    db._statusActionIdCache = {
        committed: { status: new Map(), action: new Map() },
        pending: { status: new Map(), action: new Map() }
    };
    const query = async function(text, args){
        statements += 1;
        const sqliteText = text.replace(/\s+COLLATE\s+utf8(?:mb4)?_bin/gi, ' COLLATE BINARY');
        try {
            const statement = sql.db.prepare(sqliteText);
            if(/^\s*(SELECT|WITH)\b/i.test(sqliteText))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        } catch(error){
            if(/no such table/i.test(error.message)) error.errno = 1146;
            if(/no such column/i.test(error.message)) error.errno = 1054;
            throw error;
        }
    };
    db.doQuery = async function(){ return []; };
    db.doQueryStrict = query;
    seedLookups(sql);
    return {
        db,
        sql,
        query,
        statements(){ return statements; },
        resetStatements(){ statements = 0; },
        close(){ sql.close(); }
    };
}

function makeAcceptanceDb(){
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    for(const file of TABLES){
        const ddl = toSqlite(fs.readFileSync(path.join(SQL_DIR, file), 'utf8'))
            .replace(/^\s*CREATE\s+FULLTEXT\s+INDEX[^;]*;\s*$/gim, '');
        db.exec(ddl);
    }
    return {
        db,
        insert(table, row){
            const columns = Object.keys(row);
            db.prepare(
                'INSERT INTO ' + table + ' (' + columns.join(',') + ') VALUES (' +
                columns.map(() => '?').join(',') + ')'
            ).run(...columns.map(column => row[column]));
        },
        rows(statement, args){
            return db.prepare(statement).all(...(args || [])).map(row => Object.assign({}, row));
        },
        close(){ db.close(); }
    };
}

function seedLookups(sql){
    const statuses = [
        [STATUS.valid, 'valid'],
        [STATUS.invalid, 'invalid: insufficient funds'],
        [STATUS.open, 'open'],
        [STATUS.complete, 'complete'],
        [STATUS.cancelled, 'cancelled'],
        [STATUS.pendingCoinpay, 'pending_coinpay'],
        [STATUS.fulfilled, 'fulfilled'],
        [STATUS.expired, 'expired'],
        [STATUS.reverted, 'reverted'],
        [STATUS.completed, 'completed'],
        [STATUS.refused, 'refused']
    ];
    for(const [id, status] of statuses) sql.insert('index_statuses', { id, status });
    sql.insert('index_actions', { id: 1, action: 'ACCEPT' });
    sql.insert('index_coins', { id: 1, coin: 'TBTC' });
    sql.insert('index_coins', { id: 2, coin: 'TLTC' });
    sql.insert('index_tickers', { id: 1, tick: 'ALL', block_index: 2 });
    sql.insert('index_tickers', { id: 2, tick: 'OTHER', block_index: 4 });
    for(let id = 1; id <= 8; id++)
        sql.insert('index_addresses', { id, address: 'mAcceptance' + id, block_index: 1 });
}

function actionIndex(block, ordinal){
    return block * 100 + ordinal;
}

function addBlock(venue, block){
    venue.sql.insert('blocks', {
        id: block,
        block_index: block,
        block_time: MONDAY + ((block - 1) * 86400)
    });
}

function addAction(venue, block, ordinal, sourceId = 1, data = 'ACCEPT'){
    const index = actionIndex(block, ordinal);
    venue.sql.insert('transactions', {
        tx_index: index,
        block_index: block,
        tx_hash_id: index,
        source_id: sourceId,
        fee: 1,
        data
    });
    venue.sql.insert('actions', {
        action_index: index,
        block_index: block,
        tx_index: index,
        tx_vout: ordinal,
        action_id: 1,
        action_format: 0,
        source_id: sourceId
    });
    return index;
}

function seedAddressEvent(venue, block){
    if(block !== 1) return;
    const index = addAction(venue, block, 1, 1, 'ADDRESS');
    venue.sql.insert('addresses', { action_index: index, status_id: STATUS.valid });
}

function seedTokenEvent(venue, block){
    if(block !== 2) return;
    const sql = venue.sql;
    const index = addAction(venue, block, 1, 1, 'ISSUE');
    sql.insert('issues', {
        action_index: index, tick_id: 1, max_supply: '1000', max_mint: '100',
        decimals: '0', mint_supply: '100', status_id: STATUS.valid
    });
    sql.insert('tokens', {
        id: 1, tick_id: 1, action_index: index, last_action_index: index,
        supply: '100', max_supply: '1000', max_mint: '100', decimals: 0, owner_id: 1
    });
    sql.insert('credits', { action_index: index, address_id: 1, tick_id: 1, amount: '100' });
    sql.insert('balances', { id: 1, address_id: 1, tick_id: 1, amount: '100' });
}

function seedOrderEvent(venue, block){
    const sql = venue.sql;
    if(block === 4){
        const index = addAction(venue, block, 1, 1, 'ORDER');
        sql.insert('markets', {
            id: 1, tick1_id: 0, tick2_id: 1, tick1_24hr_volume: '4',
            tick2_price: '2', tick2_24hr_change: '0.5', tick2_24hr_volume: '8'
        });
        sql.insert('orders', {
            action_index: index, give_coin_id: 1, give_tick_id: 1, give_amount: '10',
            get_coin_id: 1, get_tick_id: null, get_amount: '1',
            give_ownership: 0, get_ownership: 0, status_id: STATUS.valid
        });
        sql.insert('order_statuses', {
            action_index: index, order_action_index: index, status_id: STATUS.open
        });
    }
    if(block === 6){
        const index = addAction(venue, block, 1, 2, 'ORDER');
        sql.insert('orders', {
            action_index: index, give_coin_id: 1, give_tick_id: 2, give_amount: '3',
            get_coin_id: 1, get_tick_id: 1, get_amount: '6',
            give_ownership: 0, get_ownership: 0, status_id: STATUS.valid
        });
        sql.insert('order_statuses', {
            action_index: index, order_action_index: index, status_id: STATUS.open
        });
    }
    if(block === 23){
        const index = addAction(venue, block, 1, 2, 'ORDER_MATCH');
        sql.insert('order_matches', {
            action_index: index, give_action_index: actionIndex(4, 1), give_coin_id: 1,
            give_tick_id: 1, give_amount: '2', get_action_index: actionIndex(6, 1),
            get_coin_id: 1, get_tick_id: null, get_amount: '1',
            settlement_type: 'coinpay', status_id: STATUS.pendingCoinpay
        });
        sql.insert('coinpay_statuses', {
            action_index: index, coinpay_action_index: index, status_id: STATUS.pendingCoinpay
        });
    }
}

function seedDispenserEvent(venue, block){
    const sql = venue.sql;
    if(block === 5){
        const index = addAction(venue, block, 1, 2, 'DISPENSER');
        sql.insert('dispensers', {
            action_index: index, give_tick_id: 1, give_amount: '5', give_escrow: '25',
            give_ownership: 0, get_coin_id: 1, get_amount: '1', status_id: STATUS.valid
        });
        sql.insert('dispenser_statuses', {
            action_index: index, dispenser_action_index: index, status_id: STATUS.open
        });
    }
    if(block === 22){
        const index = addAction(venue, block, 2, 6, 'DISPENSE');
        sql.insert('dispenses', {
            action_index: index, dispenser_action_index: actionIndex(5, 1),
            give_tick_id: 1, give_amount: '5', get_coin_id: 1, get_amount: '1',
            destination_id: 6, status_id: STATUS.valid
        });
    }
    if(block === 30){
        const index = addAction(venue, block, 1, 2, 'DISPENSER');
        sql.insert('dispenser_statuses', {
            action_index: index, dispenser_action_index: actionIndex(5, 1),
            cancelled_by_id: 2, status_id: STATUS.cancelled
        });
    }
}

function seedSwapEvent(venue, block){
    const sql = venue.sql;
    if(block === 7){
        const index = addAction(venue, block, 1, 3, 'SWAP');
        sql.insert('swaps', {
            action_index: index, give_coin_id: 1, give_tick_id: 1, give_amount: '2',
            get_coin_id: 1, get_tick_id: 2, get_amount: '4', give_ownership: 0,
            get_ownership: 0, status_id: STATUS.valid
        });
        sql.insert('swap_statuses', {
            action_index: index, swap_action_index: index, status_id: STATUS.open
        });
    }
    if(block === 24){
        const index = addAction(venue, block, 1, 3, 'SWAP_MATCH');
        sql.insert('swap_matches', {
            action_index: index, give_action_index: actionIndex(7, 1), give_coin_id: 1,
            give_tick_id: 1, give_amount: '1', get_action_index: actionIndex(7, 1),
            get_coin_id: 1, get_tick_id: 2, get_amount: '2', status_id: STATUS.valid
        });
    }
}

function seedRewardEvent(venue, block){
    const sql = venue.sql;
    if(block === 8) sql.insert('validator_rewards', {
        id: 1, source_id: 1, signing_pubkey_id: 1, reward_type: 'anchor_bundle',
        round_reference: 7, round_qualifier: 0, amount: '3.5', block_index: 8
    });
    if(block === 9) sql.insert('validator_rewards', {
        id: 2, source_id: 2, signing_pubkey_id: 2, reward_type: 'anchor_bundle',
        round_reference: 7, round_qualifier: 0, amount: '2.5', block_index: 9
    });
    if(block === 25){
        sql.insert('anchor_reward_reconcile_log', {
            id: 1, anchor_action_index: null, reward_type: 'anchor_bundle',
            round_reference: 7, round_qualifier: 0, source_id: 2, signing_pubkey_id: 2,
            amount: '2.5', reward_block_index: 9, reward_derive_block_index: null,
            block_index: 25
        });
        sql.db.prepare('DELETE FROM validator_rewards WHERE id=?').run(2);
    }
}

function seedStakingEvent(venue, block){
    const sql = venue.sql;
    if(block === 10 || block === 11){
        const source = block === 10 ? 1 : 2;
        const index = addAction(venue, block, 1, source, 'STAKE');
        sql.insert('stakes', {
            action_index: index, source_id: source, version: 1, signing_pubkey_id: source,
            amount: block === 10 ? '100' : '50', status_id: STATUS.valid, block_index: block,
            activation_block: block === 10 ? 21 : 11, deactivation_block: null
        });
    }
    if(block === 26){
        const index = addAction(venue, block, 1, 1, 'UNSTAKE');
        sql.insert('unstakes', {
            action_index: index, source_id: 1, signing_pubkey_id: 1,
            cooldown_end_block: 32, amount: '100', status_id: STATUS.completed,
            block_index: 26
        });
        sql.db.prepare('UPDATE stakes SET deactivation_block=? WHERE action_index=?')
            .run(26, actionIndex(10, 1));
    }
    if(block === 27){
        addAction(venue, block, 1, 8, 'SLASH');
        sql.db.prepare('UPDATE stakes SET amount=? WHERE action_index=?')
            .run('0', actionIndex(11, 1));
        sql.insert('capability_slash_debits', {
            slash_action_index: actionIndex(27, 1), target_table: 'stakes',
            stake_action_index: actionIndex(11, 1), prev_amount: '50', amount: '50',
            block_index: 27
        });
    }
}

function seedContractEvent(venue, block){
    const sql = venue.sql;
    if(block === 12) addAction(venue, block, 1, 3, 'DEPLOY');
    if(block === 13){
        const index = addAction(venue, block, 1, 3, 'DEPLOY');
        sql.insert('contract_executions', {
            action_index: index, contract_index: index, caller_id: 3,
            method_name: 'constructor', gas_used: 10, gas_limit: 20,
            status_id: STATUS.valid, emitted_count: 0, block_index: 13
        });
    }
    if(block === 22) sql.insert('contracts', {
        action_index: actionIndex(12, 1), source_id: 3, code: 'return true',
        code_hash: 'deferred-code', api_version: 1, status_id: STATUS.valid,
        block_index: 22, cooldown_blocks: 10, meta_json: '{"ownerWithdraw":true}'
    });
    if(block === 28){
        const index = addAction(venue, block, 1, 4, 'EXECUTE');
        sql.insert('contract_executions', {
            action_index: index, contract_index: actionIndex(12, 1), caller_id: 4,
            method_name: 'accept', gas_used: 7, gas_limit: 20,
            status_id: STATUS.reverted, emitted_count: 0, block_index: 28
        });
    }
}

function seedGovernanceEvent(venue, block){
    const sql = venue.sql;
    if(block === 14){
        const index = addAction(venue, block, 1, 4, 'VOTE');
        sql.insert('polls', {
            action_index: index, block_index: 14, tick_id: 1, end_block: 29,
            options: '["yes","no"]', max_selections: 1, tally_mode: 'approval',
            weight_mode: 'flat', poll_status: 'open', status_id: STATUS.valid
        });
    }
    if(block === 15 || block === 23){
        const ordinal = block === 15 ? 1 : 2;
        const voter = block === 15 ? 5 : 6;
        const index = addAction(venue, block, ordinal, voter, 'VOTE');
        sql.insert('votes', {
            action_index: index, block_index: block, poll_index: actionIndex(14, 1),
            voter_address_id: voter, choice: block === 15 ? 0 : 1,
            share: '1', status_id: STATUS.valid
        });
    }
    if(block === 24){
        const index = addAction(venue, block, 2, 7, 'VOTE');
        sql.insert('vote_delegations', {
            action_index: index, block_index: 24, tick_id: 1,
            delegator_address_id: 7, delegate_address_id: 5, status_id: STATUS.valid
        });
    }
    if(block === 29){
        addAction(venue, block, 1, 4, 'VOTE');
        sql.db.prepare(
            "UPDATE polls SET poll_status='finalized', resolved_block=?, finalized_action_index=? " +
            'WHERE action_index=?'
        ).run(29, actionIndex(29, 1), actionIndex(14, 1));
    }
}

function seedSendEvent(venue, block){
    if(block !== 22) return;
    const sql = venue.sql;
    const index = addAction(venue, block, 1, 1, 'SEND');
    sql.insert('sends', {
        action_index: index, tick_id: 1, destination_id: 2,
        amount: '40', status_id: STATUS.valid, leg_ordinal: 0
    });
    sql.insert('debits', { action_index: index, address_id: 1, tick_id: 1, amount: '40' });
    sql.insert('credits', { action_index: index, address_id: 2, tick_id: 1, amount: '40' });
    sql.db.prepare('UPDATE balances SET amount=? WHERE address_id=? AND tick_id=?').run('60', 1, 1);
    sql.insert('balances', { id: 2, address_id: 2, tick_id: 1, amount: '40' });
}

function seedEvent(venue, block){
    seedAddressEvent(venue, block);
    seedTokenEvent(venue, block);
    seedOrderEvent(venue, block);
    seedDispenserEvent(venue, block);
    seedSwapEvent(venue, block);
    seedRewardEvent(venue, block);
    seedStakingEvent(venue, block);
    seedContractEvent(venue, block);
    seedGovernanceEvent(venue, block);
    seedSendEvent(venue, block);
}


function seedChain(venue, tip){
    for(let block = 1; block <= tip; block++){
        addBlock(venue, block);
        if(block <= 30) seedEvent(venue, block);
    }
}

function seedReady(venue){
    for(const name of READY_FAMILIES){
        venue.sql.insert('stats_counts', {
            scope: 'meta', bucket: name + '.ready', value: 1,
            last_index: 0, updated_block: 0
        });
    }
}

function rekeyMarket(venue, priorId, nextId){
    venue.sql.db.prepare('UPDATE stats_market SET market_id=? WHERE market_id=?')
        .run(nextId, priorId);
    venue.sql.db.prepare('UPDATE markets SET id=? WHERE id=?').run(nextId, priorId);
}

function updatedBlockExpectations(rightBlock, rowsByLeftBlock){
    const result = {};
    for(const [leftBlock, rows] of Object.entries(rowsByLeftBlock))
        for(const row of rows) result[row] = [String(leftBlock), String(rightBlock)];
    return result;
}

function normalizeSnapshotRow(table, row){
    const result = Object.assign({}, row);
    const name = table === 'stats_counts' ? result.scope + '.' + result.bucket : '';
    if(PATH_LAST_INDEXES.has(name)) result.last_index = '<build-path>';
    return result;
}

function rawDataSnapshot(venue){
    const result = {};
    for(const table of STATS_TABLES){
        const select = table === 'stats_market'
            ? 'SELECT sm.*, m.tick1_id AS market_tick1_id, m.tick2_id AS market_tick2_id ' +
                'FROM stats_market sm INNER JOIN markets m ON m.id=sm.market_id'
            : 'SELECT * FROM ' + table;
        result[table] = venue.sql.rows(select + ' ORDER BY ' + SNAPSHOT_ORDER[table])
            .filter(row => table !== 'stats_counts' || row.scope !== 'meta' ||
                !CURSOR_BUCKETS.has(row.bucket)).map(row => Object.fromEntries(
                Object.entries(row).filter(([key]) => table !== 'stats_market' || key !== 'market_id')
                    .map(([key, value]) => [key, value == null ? null : String(value)])));
    }
    return result;
}

function dataSnapshot(venue){
    return Object.fromEntries(Object.entries(rawDataSnapshot(venue)).map(([table, rows]) =>
        [table, rows.map(row => normalizeSnapshotRow(table, row))]));
}

function snapshotRowIdentity(table, row){
    return SNAPSHOT_PRIMARY_KEYS[table].map(column => row[column]).join('/');
}

function assertEquivalentSnapshots(leftVenue, rightVenue, expectedUpdatedBlocks){
    const left = dataSnapshot(leftVenue);
    const right = dataSnapshot(rightVenue);
    const seenUpdatedBlocks = new Set();
    for(const table of STATS_TABLES){
        assert.strictEqual(left[table].length, right[table].length, table + ' row count');
        left[table].forEach((leftRow, index) => {
            const rightRow = right[table][index];
            const identity = snapshotRowIdentity(table, leftRow);
            assert.strictEqual(snapshotRowIdentity(table, rightRow), identity, table + ' row identity');
            for(const column of Object.keys(leftRow)){
                const expectedKey = table + ':' + identity;
                if(column === 'updated_block' && expectedUpdatedBlocks[expectedKey]){
                    assert.deepStrictEqual(
                        [leftRow[column], rightRow[column]], expectedUpdatedBlocks[expectedKey],
                        expectedKey + ' updated_block'
                    );
                    seenUpdatedBlocks.add(expectedKey);
                } else {
                    assert.deepStrictEqual(
                        leftRow[column], rightRow[column], expectedKey + ' ' + column
                    );
                }
            }
        });
    }
    assert.deepStrictEqual(
        Array.from(seenUpdatedBlocks).sort(), Object.keys(expectedUpdatedBlocks).sort(),
        'updated_block expectation coverage'
    );
}

function assertWrongUpdatedBlocksRejected(live, rebuilt){
    const mutations = [
        ['stats_counts', "scope='total' AND bucket='addresses_registered'", 1],
        ['stats_members', "scope='address_reg' AND entity_id=101", 1],
        ['stats_token', 'tick_id=1', 22],
        ['stats_address', 'source_id=5', 15],
        ['stats_market', 'market_id=(SELECT id FROM markets WHERE tick1_id=0 AND tick2_id=1)', 4]
    ];
    for(const [table, predicate, original] of mutations){
        const statement = live.sql.db.prepare(
            'UPDATE ' + table + ' SET updated_block=? WHERE ' + predicate
        );
        statement.run(999);
        try {
            assert.throws(
                () => assertEquivalentSnapshots(live, rebuilt, LIVE_BACKFILL_UPDATED_BLOCKS),
                error => error.message.includes(table + ':') && error.message.includes('updated_block')
            );
        } finally {
            statement.run(original);
        }
    }
}

function differingColumns(leftVenue, rightVenue){
    const left = rawDataSnapshot(leftVenue);
    const right = rawDataSnapshot(rightVenue);
    const result = new Set();
    for(const table of STATS_TABLES) left[table].forEach((row, index) => {
        for(const key of Object.keys(row))
            if(row[key] !== right[table][index][key]) result.add(table + '.' + key);
    });
    return Array.from(result).sort();
}

function cursorSnapshot(venue){
    const buckets = Array.from(CURSOR_BUCKETS).sort();
    return Object.fromEntries(venue.sql.rows(
        "SELECT bucket, value, last_index, updated_block FROM stats_counts WHERE scope='meta' " +
        'AND bucket IN (' + buckets.map(() => '?').join(',') + ') ORDER BY bucket', buckets
    ).map(row => [row.bucket, {
        value: String(row.value), last_index: String(row.last_index),
        updated_block: String(row.updated_block)
    }]));
}

function expectedCursors(values, block){
    return Object.fromEntries(Object.entries(values).map(([bucket, value]) => [bucket, {
        value, last_index: String(block), updated_block: String(block)
    }]));
}

function pathLastIndexSnapshot(venue){
    return Object.fromEntries(venue.sql.rows(
        'SELECT scope, bucket, last_index FROM stats_counts ORDER BY scope, bucket'
    ).filter(row => PATH_LAST_INDEXES.has(row.scope + '.' + row.bucket))
        .map(row => [row.scope + '.' + row.bucket, String(row.last_index)]));
}

function expectedPathLastIndexes(readyBlock, state){
    const result = Object.fromEntries(READY_FAMILIES.map(name =>
        ['meta.' + name + '.ready', String(readyBlock)]));
    Object.assign(result, {
        'gov.ballots': state.ballots,
        'reward_type_amount.anchor_bundle': state.reward,
        'reward_type_count.anchor_bundle': state.reward,
        'total.addresses_used': state.addresses,
        'total.markets': state.market,
        'total.markets_active': state.market,
        'total.markets_native_volume_24h': state.market,
        'total.markets_priced': state.market,
        'total.rewards': state.reward,
        'total.tokens': state.tokens
    });
    if(state.rewardDay != null){
        result['reward_day.20466:anchor_bundle'] = state.rewardDay;
        result['reward_day_amount.20466:anchor_bundle'] = state.rewardDay;
    }
    return result;
}

async function getRealBlockHashes(venue, block){
    const ordinaryQuery = venue.db.doQuery;
    venue.db.doQuery = venue.query;
    try {
        return await venue.db.getBlockHashes(block);
    } finally {
        venue.db.doQuery = ordinaryQuery;
    }
}

async function assertReady(venue, tip){
    const readiness = await venue.db.statsReadiness();
    assert.deepStrictEqual(Object.keys(readiness).sort(), [
        'address', 'contract', 'dispense_week', 'dispenser', 'execution', 'governance',
        'market', 'order', 'reward', 'staking', 'swap', 'token'
    ]);
    for(const [name, state] of Object.entries(readiness))
        assert.strictEqual(state.ready, true, name + ' is not ready at block ' + tip);
    const applied = venue.sql.rows(
        "SELECT value FROM stats_counts WHERE scope='meta' AND bucket='applied_block'"
    );
    assert.strictEqual(String(applied[0].value), String(tip));
}

async function buildLive(tip, compareHashes = false){
    const venue = makeVenue();
    const hashPeer = compareHashes ? makeVenue() : null;
    seedReady(venue);
    if(hashPeer){
        seedReady(hashPeer);
        hashPeer.db.refreshStatsForBlock = async function(){};
        assert.strictEqual(
            venue.db.buildBlockStateHashData,
            Database.prototype.buildBlockStateHashData,
            'hash comparison must use the production state-hash inputs'
        );
        assert.strictEqual(
            hashPeer.db.buildBlockStateHashData,
            Database.prototype.buildBlockStateHashData,
            'no-op stats peer must use the production state-hash inputs'
        );
    }
    try {
        for(let block = 1; block <= tip; block++){
            addBlock(venue, block);
            seedEvent(venue, block);
            await venue.db.refreshStatsForBlock(block);
            if(hashPeer){
                addBlock(hashPeer, block);
                seedEvent(hashPeer, block);
                await hashPeer.db.refreshStatsForBlock(block);
                assert.deepStrictEqual(
                    await getRealBlockHashes(venue, block),
                    await getRealBlockHashes(hashPeer, block),
                    'stats hook changed getBlockHashes at block ' + block
                );
                if(block === 22){
                    assert.ok(venue.db._lastGatheredBlockRows.ledger.credits.length > 0);
                    assert.ok(venue.db._lastGatheredBlockRows.actions.length > 0);
                }
                if(block === 13)
                    assert.ok(venue.db._lastGatheredBlockRows.contracts.executions.length > 0);
            }
        }
        await assertReady(venue, tip);
        return venue;
    } catch(error){
        venue.close();
        throw error;
    } finally {
        if(hashPeer) hashPeer.close();
    }
}

async function buildBackfill(tip){
    const venue = makeVenue();
    seedChain(venue, tip);
    await backfillAddress(venue, tip);
    process.env.XCHAIN_STATS_BACKFILL_BATCH = '2';
    process.env.XCHAIN_STATS_BACKFILL_MS = '10000';
    try {
        await venue.db.refreshStatsForBlock(tip);
    } finally {
        delete process.env.XCHAIN_STATS_BACKFILL_BATCH;
        delete process.env.XCHAIN_STATS_BACKFILL_MS;
    }
    await assertReady(venue, tip);
    return venue;
}

async function backfillAddress(venue, tip){
    let cursor = '0';
    for(let turn = 0; turn < 100; turn++){
        const batch = await addressFamily.backfillBatch(venue.db, cursor, 2, { asOfBlock: tip });
        await addressFamily.apply(venue.db, batch.keys, {
            asOfBlock: tip, direction: 1, backfill: true, cursor
        });
        cursor = batch.nextCursor;
        if(batch.done){
            venue.sql.insert('stats_counts', {
                scope: 'meta', bucket: 'address.ready', value: 1,
                last_index: tip, updated_block: tip
            });
            return;
        }
    }
    throw new Error('address backfill did not finish');
}

function purgeOrphans(venue, fromBlock){
    const sql = venue.sql;
    assert.strictEqual(fromBlock, 21);
    sql.db.prepare('UPDATE balances SET amount=? WHERE address_id=? AND tick_id=?').run('100', 1, 1);
    sql.db.prepare('DELETE FROM balances WHERE address_id=? AND tick_id=?').run(2, 1);
    sql.db.prepare('UPDATE stakes SET deactivation_block=NULL WHERE action_index=?')
        .run(actionIndex(10, 1));
    sql.db.prepare('UPDATE stakes SET amount=? WHERE action_index=?')
        .run('50', actionIndex(11, 1));
    sql.db.prepare(
        "UPDATE polls SET poll_status='open', resolved_block=NULL, finalized_action_index=NULL " +
        'WHERE resolved_block>=?'
    ).run(fromBlock);
    sql.insert('validator_rewards', {
        id: 2, source_id: 2, signing_pubkey_id: 2, reward_type: 'anchor_bundle',
        round_reference: 7, round_qualifier: 0, amount: '2.5', block_index: 9
    });

    const childTables = [
        'sends', 'credits', 'debits', 'dispenses', 'dispenser_statuses', 'dispenser_edits',
        'orders', 'order_statuses', 'order_matches', 'coinpay_statuses', 'swaps',
        'swap_statuses', 'swap_edits', 'swap_matches', 'addresses', 'issues'
    ];
    for(const table of childTables) sql.db.prepare(
        'DELETE FROM ' + table + ' WHERE action_index IN ' +
        '(SELECT action_index FROM actions WHERE block_index>=?)'
    ).run(fromBlock);
    for(const [table, column] of [
        ['contracts', 'block_index'],
        ['contract_stakes', 'block_index'],
        ['contract_executions', 'block_index'],
        ['unstakes', 'block_index'],
        ['capability_slash_debits', 'block_index'],
        ['anchor_reward_reconcile_log', 'block_index'],
        ['votes', 'block_index'],
        ['vote_delegations', 'block_index']
    ]) sql.db.prepare('DELETE FROM ' + table + ' WHERE ' + column + '>=?').run(fromBlock);
    sql.db.prepare('DELETE FROM actions WHERE block_index>=?').run(fromBlock);
    sql.db.prepare('DELETE FROM transactions WHERE block_index>=?').run(fromBlock);
    sql.db.prepare('DELETE FROM blocks WHERE block_index>=?').run(fromBlock);
}

async function measuredRefresh(history){
    const venue = makeVenue();
    try {
        seedChain(venue, history);
        seedReady(venue);
        venue.resetStatements();
        await venue.db.refreshStatsForBlock(22);
        return venue.statements();
    } finally {
        venue.close();
    }
}

function assertCursorPaths(live, rebuilt, rolled, shorter){
    // Live refresh starts ready, so it never creates a backfill cursor.
    assert.deepStrictEqual(cursorSnapshot(live), {});
    // A block-30 backfill records each family's exact final cursor at block 30.
    assert.deepStrictEqual(cursorSnapshot(rebuilt), expectedCursors({
        'contract.cursor': '-1', 'dispense_week.cursor': '2202',
        'dispenser.cursor': '501', 'execution.cursor': '2801',
        'governance.cursor': '2302', 'market.cursor': '1', 'order.cursor': '601',
        'reward.cursor': '1', 'staking.cursor': '36893488147419103000',
        'swap.cursor': '-2402', 'token.cursor': '1'
    }, 30));
    // Rollback preserves the ready live path and therefore has no backfill cursor.
    assert.deepStrictEqual(cursorSnapshot(rolled), {});
    // A block-20 backfill records only families with a cursor at that shorter tip.
    assert.deepStrictEqual(cursorSnapshot(shorter), expectedCursors({
        'contract.cursor': '-1', 'dispenser.cursor': '501',
        'execution.cursor': '1301', 'market.cursor': '1', 'order.cursor': '601',
        'reward.cursor': '2', 'staking.cursor': '36893488147419103000',
        'swap.cursor': '-1', 'token.cursor': '1'
    }, 20));
}

function assertPathProvenance(live, rebuilt, rolled, shorter){
    // Live counters retain event or reconcile indexes while backfills recompute at their tip.
    assert.deepStrictEqual(pathLastIndexSnapshot(live), expectedPathLastIndexes(0, {
        ballots: '2302', market: '4', reward: '25', addresses: '3001', tokens: '2'
    }));
    assert.deepStrictEqual(pathLastIndexSnapshot(rebuilt), expectedPathLastIndexes(30, {
        ballots: '2302', market: '30', reward: '8', addresses: '3001', tokens: '30'
    }));
    // Rollback restores values but retains maximum contributor indexes from the traversed path.
    assert.deepStrictEqual(pathLastIndexSnapshot(rolled), expectedPathLastIndexes(0, {
        ballots: '2302', market: '4', rewardDay: '25', reward: '25',
        addresses: '3001', tokens: '2'
    }));
    assert.deepStrictEqual(pathLastIndexSnapshot(shorter), expectedPathLastIndexes(20, {
        ballots: '1501', market: '20', rewardDay: '9', reward: '9',
        addresses: '1501', tokens: '20'
    }));
    assert.strictEqual(String(live.sql.rows(
        'SELECT updated_block FROM stats_token WHERE tick_id=1')[0].updated_block), '22');
    assert.strictEqual(String(rebuilt.sql.rows(
        'SELECT updated_block FROM stats_token WHERE tick_id=1')[0].updated_block), '30');
    assert.strictEqual(String(rolled.sql.rows(
        'SELECT sm.updated_block FROM stats_market sm INNER JOIN markets m ON m.id=sm.market_id ' +
        'WHERE m.tick1_id=0 AND m.tick2_id=1')[0].updated_block), '4');
    assert.strictEqual(String(shorter.sql.rows(
        'SELECT sm.updated_block FROM stats_market sm INNER JOIN markets m ON m.id=sm.market_id ' +
        'WHERE m.tick1_id=0 AND m.tick2_id=1')[0].updated_block), '20');
}

function assertBuildPathColumns(live, rebuilt, rolled, shorter){
    // Backfill stamps its tip, while live refreshes stamp each row's contributing block.
    assert.deepStrictEqual(differingColumns(live, rebuilt), [
        'stats_address.updated_block', 'stats_counts.last_index',
        'stats_counts.updated_block', 'stats_market.updated_block',
        'stats_members.updated_block', 'stats_token.updated_block'
    ]);
    // Rollback preserves contributor stamps, while the shorter backfill stamps block 20.
    assert.deepStrictEqual(differingColumns(rolled, shorter), [
        'stats_address.updated_block', 'stats_counts.last_index',
        'stats_counts.updated_block', 'stats_market.updated_block',
        'stats_members.updated_block'
    ]);
}

function assertSnapshotCoverage(venue){
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: 'future.cursor', value: 7, last_index: 8, updated_block: 9
    });
    try {
        const row = dataSnapshot(venue).stats_counts.find(item => item.bucket === 'future.cursor');
        assert.deepStrictEqual(row, {
            scope: 'meta', bucket: 'future.cursor', value: '7',
            last_index: '8', updated_block: '9'
        });
    } finally {
        venue.sql.db.prepare("DELETE FROM stats_counts WHERE scope='meta' AND bucket='future.cursor'").run();
    }
}

function valueSnapshot(venue){
    const result = {};
    for(const [table, rows] of Object.entries(rawDataSnapshot(venue)))
        result[table] = rows.filter(row => row.scope !== 'meta').map(row => {
            const value = Object.assign({}, row);
            delete value.updated_block;
            if(table === 'stats_counts') delete value.last_index;
            return value;
        });
    return result;
}

function totals(venue){
    return venue.sql.rows("SELECT bucket, value FROM stats_counts WHERE scope='total' ORDER BY bucket");
}

// The acceptance chain has no contract stake or attestation, whose totals need an owner too.
function seedRemainingTotals(venue, block){
    addBlock(venue, block);
    venue.sql.insert('contract_stakes', {
        action_index: addAction(venue, block, 1, 2, 'STAKE'), source_id: 2, version: 3, signing_pubkey_id: 2,
        target_contract_index: actionIndex(12, 1), tick_id: 1, amount: '5', status_id: STATUS.valid, block_index: block
    });
    venue.sql.insert('attest_validator_stats', {
        id: 1, validator_pubkey: 'ab', provider_id: 'http_get', fulfilled_count: 1, last_updated_block: block
    });
}

describe('stats full-family reorg equivalence @regression @tier1', function(){
    this.timeout(60000);

    afterEach(function(){
        delete process.env.XCHAIN_STATS_BACKFILL_BATCH;
        delete process.env.XCHAIN_STATS_BACKFILL_MS;
        Database.statsFamiliesOverride = null;
    });

    it('makes live, backfill and rollback builds identical without entering block hashes', async function(){
        const live = await buildLive(30, true);
        const rebuilt = await buildBackfill(30);
        const rolled = await buildLive(30);
        const shorter = await buildBackfill(20);
        rekeyMarket(rebuilt, 1, 101);
        rekeyMarket(shorter, 1, 201);
        try {
            assert.notStrictEqual(
                String(live.sql.rows('SELECT market_id FROM stats_market')[0].market_id),
                String(rebuilt.sql.rows('SELECT market_id FROM stats_market')[0].market_id)
            );
            assert.strictEqual(live.sql.rows('SELECT COUNT(*) AS n FROM issues')[0].n, 1);
            assert.strictEqual(live.sql.rows('SELECT COUNT(*) AS n FROM sends')[0].n, 1);
            assert.strictEqual(live.sql.rows('SELECT COUNT(*) AS n FROM contracts WHERE block_index=22')[0].n, 1);
            assert.strictEqual(live.sql.rows("SELECT COUNT(*) AS n FROM contract_executions WHERE method_name='constructor'")[0].n, 1);
            assert.strictEqual(live.sql.rows('SELECT COUNT(*) AS n FROM anchor_reward_reconcile_log')[0].n, 1);
            assert.strictEqual(live.sql.rows('SELECT COUNT(*) AS n FROM unstakes')[0].n, 1);
            assert.strictEqual(live.sql.rows('SELECT COUNT(*) AS n FROM capability_slash_debits')[0].n, 1);
            assert.strictEqual(live.sql.rows("SELECT COUNT(*) AS n FROM order_matches WHERE settlement_type='coinpay'")[0].n, 1);
            assert.strictEqual(live.sql.rows("SELECT COUNT(*) AS n FROM polls WHERE poll_status='finalized'")[0].n, 1);
            assert.ok(dataSnapshot(live).stats_counts.length > 0);
            assert.ok(dataSnapshot(live).stats_counts.some(row =>
                row.scope === 'meta' && row.bucket === 'applied_block'));
            assertSnapshotCoverage(live);
            assertWrongUpdatedBlocksRejected(live, rebuilt);
            assertEquivalentSnapshots(live, rebuilt, LIVE_BACKFILL_UPDATED_BLOCKS);

            const collected = await rolled.db.collectStatsRange(21, 30);
            purgeOrphans(rolled, 21);
            await rolled.db.applyStatsRollback(collected, 20);
            await assertReady(rolled, 20);
            assertBuildPathColumns(live, rebuilt, rolled, shorter);
            assertCursorPaths(live, rebuilt, rolled, shorter);
            assertPathProvenance(live, rebuilt, rolled, shorter);
            assertEquivalentSnapshots(rolled, shorter, ROLLBACK_SHORT_UPDATED_BLOCKS);
        } finally {
            live.close();
            rebuilt.close();
            rolled.close();
            shorter.close();
        }
    });

    it('keeps one block refresh statement count independent of seeded history', async function(){
        assert.strictEqual(await measuredRefresh(30), await measuredRefresh(3000));
    });
});

describe('stats single-family reset @regression @tier1', function(){
    this.timeout(60000);

    afterEach(function(){
        delete process.env.XCHAIN_STATS_BACKFILL_BATCH;
        delete process.env.XCHAIN_STATS_BACKFILL_MS;
    });

    it('rebuilds each family after its own reset and leaves every other family total in place', async function(){
        const venue = await buildLive(30);
        let block = 31;
        seedRemainingTotals(venue, block);
        await venue.db.refreshStatsForBlock(block);
        const owners = SHARED_BUCKET_OWNERS.total;
        const before = valueSnapshot(venue);
        const allTotals = totals(venue);
        assert.deepStrictEqual(allTotals.map(row => row.bucket), Object.keys(owners).sort());
        process.env.XCHAIN_STATS_BACKFILL_BATCH = '2';
        process.env.XCHAIN_STATS_BACKFILL_MS = '0';
        try {
            for(const name of READY_FAMILIES){
                await venue.db.restartStatsFamily(name);
                assert.deepStrictEqual(totals(venue), allTotals.filter(row => owners[row.bucket] !== name), name);
                block += 1;
                addBlock(venue, block);
                await venue.db.refreshStatsForBlock(block);
                await assertReady(venue, block);
                assert.deepStrictEqual(valueSnapshot(venue), before, name + ' rebuilt to different values');
            }
        } finally {
            venue.close();
        }
    });
});
