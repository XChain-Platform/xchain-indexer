/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const LIVE_OFFERS_SQL =
    `SELECT tk.tick, 'order' AS offer_type, o.action_index
       FROM orders o
       INNER JOIN index_tickers tk ON tk.id=o.give_tick_id
       INNER JOIN order_statuses st ON st.order_action_index=o.action_index
       INNER JOIN index_statuses si ON si.id=st.status_id
      WHERE o.give_ownership=1
        AND st.action_index=(SELECT MAX(x.action_index) FROM order_statuses x WHERE x.order_action_index=o.action_index)
        AND si.status IN ('open','cancelling','expiring')
      UNION ALL
     SELECT tk.tick, 'swap' AS offer_type, s.action_index
       FROM swaps s
       INNER JOIN index_tickers tk ON tk.id=s.give_tick_id
       INNER JOIN swap_statuses st ON st.swap_action_index=s.action_index
       INNER JOIN index_statuses si ON si.id=st.status_id
      WHERE s.give_ownership=1
        AND st.action_index=(SELECT MAX(x.action_index) FROM swap_statuses x WHERE x.swap_action_index=s.action_index)
        AND si.status IN ('open','cancelling','expiring')
      UNION ALL
     SELECT tk.tick, 'dispenser' AS offer_type, d.action_index
       FROM dispensers d
       INNER JOIN index_tickers tk ON tk.id=d.give_tick_id
       INNER JOIN dispenser_statuses st ON st.dispenser_action_index=d.action_index
       INNER JOIN index_statuses si ON si.id=st.status_id
      WHERE d.give_ownership=1
        AND st.action_index=(SELECT MAX(x.action_index) FROM dispenser_statuses x WHERE x.dispenser_action_index=d.action_index)
        AND si.status IN ('open','cancelling')
      ORDER BY action_index ASC`;

const COINPAY_COMMITMENTS_SQL =
    `SELECT DISTINCT tk.tick, o.action_index AS offer_action_index,
            om.action_index AS commitment_index, 'coinpay' AS commitment_type,
            CASE WHEN (give_order.give_tick_id IS NULL OR give_tk.tick=?) =
                           (get_order.give_tick_id IS NULL OR get_tk.tick=?)
                 THEN 1 ELSE 0 END AS ambiguous_role
       FROM orders o
       INNER JOIN index_tickers tk ON tk.id=o.give_tick_id
       INNER JOIN order_matches om ON (om.give_action_index=o.action_index OR om.get_action_index=o.action_index)
       INNER JOIN orders give_order ON give_order.action_index=om.give_action_index
       INNER JOIN orders get_order ON get_order.action_index=om.get_action_index
       LEFT JOIN index_tickers give_tk ON give_tk.id=give_order.give_tick_id
       LEFT JOIN index_tickers get_tk ON get_tk.id=get_order.give_tick_id
       INNER JOIN index_statuses oms ON oms.id=om.status_id
       INNER JOIN coinpay_statuses cs ON cs.coinpay_action_index=om.action_index
       INNER JOIN index_statuses cps ON cps.id=cs.status_id
      WHERE o.give_ownership=1
        AND oms.status='pending_coinpay'
        AND cs.action_index=(SELECT MAX(x.action_index) FROM coinpay_statuses x WHERE x.coinpay_action_index=om.action_index)
        AND cps.status='pending_coinpay'
      ORDER BY offer_action_index ASC, commitment_index ASC`;

function chunks(values, size){
    let out = [];
    for(let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
    return out;
}

module.exports = {
    async getLiveOwnershipOffers(){
        let rows = await this.doQuery(LIVE_OFFERS_SQL, []);
        return (rows || []).map(row => ({
            tick: String(row.tick), offer_type: String(row.offer_type),
            action_index: Number(row.action_index)
        }));
    },

    async getPendingOwnershipCoinpayCommitments(){
        let coin = this.config['COIN'];
        let rows = await this.doQuery(COINPAY_COMMITMENTS_SQL, [coin, coin]);
        return (rows || []).map(row => ({
            tick: String(row.tick), offer_action_index: Number(row.offer_action_index),
            commitment_index: String(row.commitment_index), commitment_type: 'coinpay',
            ambiguous_role: Number(row.ambiguous_role) === 1
        }));
    },

    async getPendingOwnershipCrossChainCommitments(blockTime, blockIndex){
        let network = this.config['NETWORK'];
        let coin = this.config['COIN'];
        let bind = this.mirrorBindClause(blockTime, blockIndex);
        let matches = await this.mirrorDb().doQueryStrict(
            `SELECT match_id, a_chain, a_action_index, a_ownership,
                    b_chain, b_action_index, b_ownership
               FROM cross_chain_matches
              WHERE status='finalized' AND network=? AND ${bind.sql}
                AND ((a_chain=? AND a_ownership=1) OR (b_chain=? AND b_ownership=1))
              ORDER BY snapshot_block ASC, match_id ASC`,
            [network].concat(bind.args, [coin, coin]));
        if(!matches || matches.length === 0) return [];

        let settledIds = new Set();
        for(let part of chunks(matches.map(row => row.match_id), 500)){
            let marks = part.map(() => '?').join(',');
            let settled = await this.doQuery(
                `SELECT match_id FROM cross_chain_settlements WHERE match_id IN (${marks})`, part);
            for(let row of (settled || [])) settledIds.add(String(row.match_id));
        }

        let commitments = [];
        for(let row of matches){
            if(settledIds.has(String(row.match_id))) continue;
            if(String(row.a_chain) === String(coin) && Number(row.a_ownership) === 1)
                commitments.push({ offer_action_index: Number(row.a_action_index),
                    commitment_index: String(row.match_id), commitment_type: 'cross_chain' });
            if(String(row.b_chain) === String(coin) && Number(row.b_ownership) === 1)
                commitments.push({ offer_action_index: Number(row.b_action_index),
                    commitment_index: String(row.match_id), commitment_type: 'cross_chain' });
        }
        return commitments;
    }
};
