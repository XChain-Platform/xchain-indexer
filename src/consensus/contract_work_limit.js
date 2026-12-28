'use strict';

const gateRegistry = require('./gate_registry.js');
const COIN_CAPS = Object.freeze({
    BTC: 100000000,
    LTC: 25000000,
    DOGE: 10000000,
});

const ACTIVATION_KEY = 'contract_work_limit_activation.CONTRACT_WORK_LIMIT_ACTIVATION';
const BULK_REFUSAL_ACTIVATION_KEY =
    'contract_bulk_emission_refusal_activation.CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION';
const BLOCK_LIMIT_STATUS = 'invalid: BLOCK_LIMIT';
const BLOCK_LIMIT_REASON = 'BLOCK_LIMIT';
const ROOT_RUN_UNITS = 60000;
const EMISSION_UNITS = 40000;
const ORDER_MATCH_UNITS = 15000;
const ORDER_READ_UNITS = 60;
const MAX_CALL_WORK_UNITS = 5320000;
const MAX_EMISSIONS_PER_TRANSACTION = 100;
const DISPENSER_SERVICE_UNITS = 6600;
const ATTEST_EXPIRY_CALLBACK = 'IS_ATTESTATION_EXPIRY_CALLBACK';
const ITEM_UNITS = Object.freeze({
    VOTE_OPTION: 3000,
    VOTE_SELECTION: 3000,
});
const BLOCKED_EMISSION_ERRORS = Object.freeze({
    AIRDROP: 'invalid: AIRDROP (contract emissions disabled)',
    DIVIDEND: 'invalid: DIVIDEND (contract emissions disabled)',
    CALLBACK: 'invalid: CALLBACK (contract emissions disabled)',
    SWEEP: 'invalid: SWEEP (contract emissions disabled)',
});
const CALL_WORK_LEDGER = 'CONTRACT_CALL_WORK_LEDGER';
// Ordinary admission reserves the full 5,320,000-unit call maximum, so it cannot
// cross the coin cap. An exempt attestation expiry can still add that maximum;
// 25 expiries make the true block maxima BTC 233,000,000, LTC 158,000,000 and
// DOGE 143,000,000 units.

function active(config, data){
    return gateRegistry.activeAt(ACTIVATION_KEY, config['NETWORK'], config['COIN'],
        Number(data['BLOCK_INDEX']), null);
}

function rootRun(data){
    return (Number(data['CALL_DEPTH']) || 0) === 0;
}

function exemptExpiryRun(data){
    return data[ATTEST_EXPIRY_CALLBACK] === true;
}

function resetBlock(db){
    let generation = Number(db._contractWorkGeneration);
    if(!Number.isSafeInteger(generation) || generation < 0) generation = 0;
    if(generation === Number.MAX_SAFE_INTEGER)
        throw new Error('contract work generation exhausted');
    db._contractWorkGeneration = generation + 1;
    db._contractWorkUnits = 0;
}

function chargeCallWork(handler, data, units){
    if(!active(handler.config, data)) return 0;
    let amount = Number(units);
    if(!Number.isSafeInteger(amount) || amount < 0)
        throw new Error('contract work: invalid work charge');
    let call = callWorkLedger(data);
    if(call.units + amount > MAX_CALL_WORK_UNITS){
        consumeRemainingReservation(data);
        throw new Error('contract work: call limit exceeded');
    }
    call.units += amount;
    emissionLedger(data).workUnits += amount;
    return amount;
}

function chargeContractDispenserServices(handler, data, count){
    if(data['IS_EMISSION'] !== true || !active(handler.config, data)) return 0;
    let services = Number(count);
    if(!Number.isSafeInteger(services) || services < 0)
        throw new Error('dispenser work: invalid contract service count');
    return chargeCallWork(handler, data, services * DISPENSER_SERVICE_UNITS);
}

function contractDispenserCandidateReadLimit(handler, data){
    if(data['IS_EMISSION'] !== true || !active(handler.config, data)) return null;
    let call = callWorkLedger(data);
    let remaining = Math.max(0, MAX_CALL_WORK_UNITS - call.units);
    return Math.floor(remaining / DISPENSER_SERVICE_UNITS) + 1;
}

function blockGeneration(db){
    let generation = Number(db._contractWorkGeneration);
    return Number.isSafeInteger(generation) && generation >= 0 ? generation : 0;
}

function blockUnits(db){
    let units = Number(db._contractWorkUnits);
    return Number.isFinite(units) && units >= 0 ? units : 0;
}

function emissionLedger(data){
    let ledger = data['EMISSION_LIMIT_LEDGER'];
    if(!ledger || typeof ledger !== 'object'){
        ledger = { count: 0 };
        data['EMISSION_LIMIT_LEDGER'] = ledger;
    }
    let count = Number(ledger.count);
    ledger.count = Number.isInteger(count) && count >= 0 ? count : 0;
    let workUnits = Number(ledger.workUnits);
    ledger.workUnits = Number.isInteger(workUnits) && workUnits >= 0 ? workUnits : 0;
    if(data['DRY_RUN'] === true) ledger.dryRun = true;
    return ledger;
}

function callWorkLedger(data, create = true){
    let ledger = data[CALL_WORK_LEDGER];
    if((!ledger || typeof ledger !== 'object') && create){
        ledger = { units: ROOT_RUN_UNITS };
        data[CALL_WORK_LEDGER] = ledger;
    }
    if(!ledger) return null;
    let units = Number(ledger.units);
    ledger.units = Number.isInteger(units) && units >= 0 ? units : ROOT_RUN_UNITS;
    return ledger;
}

function beginRootRun(handler, data, options = {}){
    let enabled = active(handler.config, data);
    let root = options.forceRoot === true || rootRun(data);
    let ledger = enabled ? emissionLedger(data) : null;
    let counts = enabled && root && !(ledger && ledger.dryRun === true);
    let withinReservedCall = counts && options.forceRoot === true &&
        callWorkLedger(data, false) !== null;
    if(counts && rootRun(data) && options.forceRoot !== true)
        data[CALL_WORK_LEDGER] = { units: ROOT_RUN_UNITS };
    // The expiry exemption covers the complete synchronous subtree it starts.
    // Nested emission data shares this ledger by reference, while deliberately
    // not inheriting the expiry-only marker itself.
    if(ledger && exemptExpiryRun(data)) ledger.exempt = true;
    let exempt = exemptExpiryRun(data) || Boolean(ledger && ledger.exempt === true);
    let configured = handler.config['CONTRACT_WORK_CAP'];
    let cap = Number(configured === undefined ? COIN_CAPS[handler.config['COIN']] : configured);
    if(counts && (!Number.isFinite(cap) || cap < 0))
        throw new Error('CONTRACT_WORK_CAP must be a non-negative finite number');
    // Admission is checked before a root runs and holds headroom for its full possible
    // work. Only the actual work is charged when the synchronous call finishes.
    let ticket = {
        counts,
        generation: blockGeneration(handler.indexerDb),
        exempt,
        withinReservedCall,
        cap,
        countEmissions: options.countEmissions !== false,
        workUnitsBefore: counts ? ledger.workUnits : 0,
    };
    Object.defineProperty(ticket, 'admitted', {
        enumerable: true,
        get: () => ticketAdmitted(handler, ticket),
    });
    return ticket;
}

function ticketAdmitted(handler, ticket){
    if(!ticket || !ticket.counts) return true;
    if(ticket.generation !== blockGeneration(handler.indexerDb)) return false;
    return ticket.exempt || ticket.withinReservedCall ||
        blockUnits(handler.indexerDb) + MAX_CALL_WORK_UNITS <= ticket.cap;
}

function finishRootRun(handler, data, ticket, gasUsed){
    if(!ticket || !ticket.counts) return blockUnits(handler.indexerDb);
    if(ticket.generation !== blockGeneration(handler.indexerDb))
        return blockUnits(handler.indexerDb);
    let gas = Number(gasUsed);
    if(!Number.isFinite(gas) || gas < 0) gas = 0;
    gas = Math.floor(gas);
    let emissionWork = ticket.countEmissions
        ? Math.max(0, emissionLedger(data).workUnits - ticket.workUnitsBefore) : 0;
    let added = ROOT_RUN_UNITS + gas + emissionWork;
    handler.indexerDb._contractWorkUnits = blockUnits(handler.indexerDb) + added;
    return added;
}

function noteCallGas(handler, data, gas, options = {}){
    if(!active(handler.config, data)) return;
    let amount = Number(gas);
    if(!Number.isFinite(amount) || amount < 0) amount = 0;
    amount = Math.floor(amount);
    let existing = callWorkLedger(data, false);
    let ledger = existing || callWorkLedger(data);
    let added = amount + (options.root === true && existing ? ROOT_RUN_UNITS : 0);
    if(ledger.units + added > MAX_CALL_WORK_UNITS)
        throw new Error('contract work: call limit exceeded');
    ledger.units += added;
}

function itemUnits(items){
    let total = 0;
    for(let kind of Object.keys(items || {})){
        if(!Object.prototype.hasOwnProperty.call(ITEM_UNITS, kind))
            throw new Error('contract work: unknown item kind ' + kind);
        let count = Number(items[kind]);
        if(!Number.isInteger(count) || count < 0)
            throw new Error('contract work: invalid item count for ' + kind);
        total += ITEM_UNITS[kind] * count;
    }
    return total;
}

function reserveEmission(handler, data, items = null){
    if(!active(handler.config, data)) return;
    let ledger = emissionLedger(data);
    if(ledger.count >= MAX_EMISSIONS_PER_TRANSACTION){
        consumeRemainingReservation(data);
        throw new Error('contract limit: at most 100 emissions per transaction');
    }
    ledger.count++;
    let units = itemUnits(items);
    let call = callWorkLedger(data);
    if(call.units + EMISSION_UNITS + units > MAX_CALL_WORK_UNITS){
        consumeRemainingReservation(data);
        throw new Error('contract work: call limit exceeded');
    }
    call.units += EMISSION_UNITS + units;
    ledger.workUnits += EMISSION_UNITS + units;
}

function consumeRemainingReservation(data){
    let call = callWorkLedger(data);
    let remaining = Math.max(0, MAX_CALL_WORK_UNITS - call.units);
    call.units = MAX_CALL_WORK_UNITS;
    emissionLedger(data).workUnits += remaining;
    return remaining;
}

function blockedEmissionError(config, data, action){
    if(!Object.prototype.hasOwnProperty.call(BLOCKED_EMISSION_ERRORS, action)) return null;
    let armed = gateRegistry.activeAt(BULK_REFUSAL_ACTIVATION_KEY, config['NETWORK'],
        config['COIN'], Number(data['BLOCK_INDEX']), null);
    return armed ? BLOCKED_EMISSION_ERRORS[action] : null;
}

function refuseBlockedEmission(handler, data, action){
    // Ordinary emissions must reach their host-bound validation without touching
    // handler state. The four blocked actions still refuse before permission or DB reads.
    if(!Object.prototype.hasOwnProperty.call(BLOCKED_EMISSION_ERRORS, action)) return;
    let error = blockedEmissionError(handler.config, data, action);
    if(!error) return;
    // A refused emission did only its fixed admission work. Count each attempt as
    // one emission and 40,000 units without consuming work that never happened.
    reserveEmission(handler, data);
    throw new Error(error);
}

function chargeOrderMatch(handler, data, settledMatches){
    if(data['IS_EMISSION'] !== true || !active(handler.config, data) || settledMatches < 1)
        return 0;
    let call = callWorkLedger(data);
    if(call.units + ORDER_MATCH_UNITS > MAX_CALL_WORK_UNITS)
        throw new Error('contract work: call limit exceeded');
    call.units += ORDER_MATCH_UNITS;
    emissionLedger(data).workUnits += ORDER_MATCH_UNITS;
    return ORDER_MATCH_UNITS;
}

function chargeOrderReads(handler, data, offers, fills){
    if(data['IS_EMISSION'] !== true || !active(handler.config, data)) return 0;
    let offerCount = Number(offers);
    let fillCount = Number(fills);
    if(!Number.isSafeInteger(offerCount) || offerCount < 0 ||
       !Number.isSafeInteger(fillCount) || fillCount < 0)
        throw new Error('contract work: invalid ORDER read count');
    let units = (offerCount + fillCount) * ORDER_READ_UNITS;
    if(!Number.isSafeInteger(units))
        throw new Error('contract work: invalid ORDER read count');
    let call = callWorkLedger(data);
    if(call.units + units > MAX_CALL_WORK_UNITS)
        throw new Error('contract work: call limit exceeded');
    call.units += units;
    emissionLedger(data).workUnits += units;
    return units;
}

function orderReadCapacity(handler, data, limit){
    let cap = Number(limit);
    if(!Number.isSafeInteger(cap) || cap < 0)
        throw new Error('contract work: invalid ORDER read count');
    if(data['IS_EMISSION'] !== true || !active(handler.config, data)) return cap;
    let remaining = Math.max(0, MAX_CALL_WORK_UNITS - callWorkLedger(data).units);
    return Math.min(cap, Math.floor(remaining / ORDER_READ_UNITS));
}

function refundOrderReads(handler, data, rows){
    if(data['IS_EMISSION'] !== true || !active(handler.config, data)) return 0;
    let count = Number(rows);
    if(!Number.isSafeInteger(count) || count < 0)
        throw new Error('contract work: invalid ORDER read count');
    let units = count * ORDER_READ_UNITS;
    let call = callWorkLedger(data);
    let ledger = emissionLedger(data);
    if(call.units < units || ledger.workUnits < units)
        throw new Error('contract work: invalid ORDER read refund');
    call.units -= units;
    ledger.workUnits -= units;
    return units;
}

async function countEmissionItems(handler, action, params){
    if(action === 'VOTE'){
        let text = Number(params.version) === 1 ? params.ballot : params.options;
        let count = String(text || '').split(',').map(part => part.trim())
            .filter(part => part.length > 0).length;
        return Number(params.version) === 1
            ? { VOTE_SELECTION: count } : { VOTE_OPTION: count };
    }
    return null;
}

function gasBought(util, balance, gasPrice, ceiling){
    if(!util.bcgt(gasPrice, 0)) return ceiling;
    if(!util.bcgt(balance, 0)) return 0;
    let bought = Number(util.bcmuldivfloor(balance, '1', gasPrice, 0));
    if(!Number.isFinite(bought) || bought < 0) return 0;
    return Math.min(Math.floor(bought), ceiling);
}

module.exports = {
    ACTIVATION_KEY,
    BULK_REFUSAL_ACTIVATION_KEY,
    BLOCK_LIMIT_STATUS,
    BLOCK_LIMIT_REASON,
    ROOT_RUN_UNITS,
    EMISSION_UNITS,
    ORDER_MATCH_UNITS,
    ORDER_READ_UNITS,
    MAX_CALL_WORK_UNITS,
    ITEM_UNITS,
    BLOCKED_EMISSION_ERRORS,
    MAX_EMISSIONS_PER_TRANSACTION,
    DISPENSER_SERVICE_UNITS,
    ATTEST_EXPIRY_CALLBACK,
    active,
    resetBlock,
    beginRootRun,
    ticketAdmitted,
    finishRootRun,
    noteCallGas,
    chargeCallWork,
    chargeContractDispenserServices,
    contractDispenserCandidateReadLimit,
    reserveEmission,
    consumeRemainingReservation,
    blockedEmissionError,
    refuseBlockedEmission,
    chargeOrderMatch,
    chargeOrderReads,
    orderReadCapacity,
    refundOrderReads,
    countEmissionItems,
    gasBought,
};
