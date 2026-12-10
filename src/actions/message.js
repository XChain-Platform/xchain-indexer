const { getLogger } = require('../observability/index.js');
const { logField } = require('../util/log_field.js');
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
 * XChain Platform Action - MESSAGE
 * 
 * This action allows for the sending of plaintext and encrypted messages between addresses.
 * 
 * PARAMS:
 * - VERSION            - Format Version
 * - COIN               - Destination coin network (BTC, LTC, DOGE)
 * - DESTINATION        - Address of the message or key recipient
 * - ENCRYPTION_METHOD  - Encryption Method (1=ECIES, 2=ECDH, 3=AES)
 * - ENCRYPTION_KEY     - public key to be used to exchange messages
 * - ENCRYPTED_MESSAGE  - Message encryted with shared key
 * - PLAINTEXT_MESSAGE  - Plaintext message (visible to all!)
 *
 * FORMATS:
 * - 0 = Sender Key
 * - 0 = Receiver Key
 * - 0 = Encrypted Message
 * - 0 = Plaintext Message
 * 
 ********************************************************************/

const { exceedsCodePoints } = require('../db/column_text.js');

class Message {

    // Handle constructing a class instance
    constructor(action){
        // Setup short aliases
        this.actions   = action;
        this.config    = action.config;
        this.decoderDb = action.decoderDb;
        this.indexerDb = action.indexerDb;
        this.util      = action.util;
        this.mapper    = action.mapper;

        this.formats = {};
        this.formats[0] = 'VERSION|COIN|DESTINATION|ENCRYPTION_METHOD|ENCRYPTION_KEY';
        this.formats[1] = 'VERSION|COIN|DESTINATION|ENCRYPTION_METHOD|ENCRYPTION_KEY';
        this.formats[2] = 'VERSION|COIN|DESTINATION|ENCRYPTED_MESSAGE';
        this.formats[3] = 'VERSION|COIN|DESTINATION|PLAINTEXT_MESSAGE';
    }

    // Handle parsing the ADDRESS transaction
    async parse(params, data, error){
        /*****************************************************************
         * DEBUGGING - Force params
         ****************************************************************/
        // Example payloads by FORMAT version:
        // params = String(str).split('|');
        // data['FORMAT'] = this.util.getFormatVersion(params[0]);

        // Validate that format is known
        let format = data['FORMAT'];
        if(!error && (format===null || this.formats[format] === undefined ))
            error = 'invalid: VERSION (unknown)';

        // Parse PARAMS using given VERSION format and update transaction data object
        if(!error)
            data = this.util.setActionParams(data, params, this.formats, format);

        // Convert NUMBER fields from string value to number value so comparisons are mathematical
        if(!error)
            data = this.util.setNumberFormats(data);

        // Resolve a compacted ^<id> DESTINATION back to its canonical address before
        // validation/use (see resolveAddressRefChecked). At/after the address-ref
        // resolution flag-day an unresolvable reference is a hard reject; below it
        // the value is left as-is and rejected by isCryptoAddress.
        if(!error){
            let destRef = await this.indexerDb.resolveAddressRefChecked(data['DESTINATION'], data['BLOCK_INDEX']);
            data['DESTINATION'] = destRef.value;
            if(destRef.rejected)
                error = 'invalid: DESTINATION (unresolvable ^id)';
        }

        // MESSAGE v2 (VERSION|COIN|DESTINATION|ENCRYPTED_MESSAGE) carries no
        // ENCRYPTION_METHOD on the wire; absence implies ECIES (1) by protocol.
        // Stamp it so v2 rows persist a concrete method rather than null and the
        // reader's decrypt gate stays reachable.
        if(!error && format===2 && this.util.isNull(data['ENCRYPTION_METHOD']))
            data['ENCRYPTION_METHOD'] = 1;

        // ENCRYPTION_METHOD is checked as numeric-or-null in validateMessageFormats.

        error = this.validateMessageFormats(data, error);

        error = await this.validateFields(data, error);

        // Determine final status
        let status = (error) ? error : 'valid';
        data['STATUS'] = status;

        // Print status message
        getLogger().info("\t MESSAGE : " + logField(data['DESTINATION']) + ' : ' + logField(data['STATUS']));

        await this.storeMessage(data);

    }

    // FORMAT Validations
    validateMessageFormats(data, error){

        // Verify COIN is a valid coin
        if(!error && !this.util.isNull(data['COIN']) && !this.config['COINS'].includes(String(data['COIN']).toUpperCase()))
            error = "invalid: COIN (value)";

        // Verify DESTINATION address format against the COIN network, NOT this
        // indexer's broadcast chain: a MESSAGE may be broadcast on any chain
        // regardless of the destination's chain (e.g. a BTC-addressed message
        // sent over DOGE for cheap fees; see protocol/actions/MESSAGE.md). So a
        // BTC destination must be validated with BTC's address params even on a
        // DOGE node. Fall back to the node's own coin when COIN is absent.
        let destCoin = this.util.isNull(data['COIN']) ? null : String(data['COIN']).toUpperCase();
        if(!error && !this.util.isNull(data['DESTINATION']) && !this.util.isCryptoAddress(data['DESTINATION'], destCoin))
            error = "invalid: DESTINATION (format)";

        // Verify ENCRYPTION_METHOD format
        if(!error && !this.util.isNull(data['ENCRYPTION_METHOD']) && !this.util.isNumeric(data['ENCRYPTION_METHOD']))
            error = 'invalid: ENCRYPTION_METHOD (format)';

        return this.fitEncryptionMethod(data, error);
    }

    // messages.encryption_method is VARCHAR(1), and numeric text such as '01' or '1.0' both
    // passes the checks (Number() reads it as a listed method) and survives storage
    // normalization as written, so the INSERT failed on every retry. Any such value halted
    // the block whatever the verdict, so refusing it here changes no recorded action. The
    // value is cleared on every verdict, which is also what lets a refused row be stored.
    fitEncryptionMethod(data, error){
        let method = data['ENCRYPTION_METHOD'];
        if(!this.util.isNull(method) && this.util.isNumeric(method) && exceedsCodePoints(method, 1)){
            if(!error)
                error = 'invalid: ENCRYPTION_METHOD (length)';
            data['ENCRYPTION_METHOD'] = null;
        }
        return error;
    }

    // General Validations
    async validateFields(data, error){

        // Verify SOURCE is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
            error = 'invalid: SOURCE (sleeping)';
        
        // Verify ENCRYPTION_METHOD format
        if(!error && !this.util.isNull(data['ENCRYPTION_METHOD']) && !this.config['MESSAGE_ENCRYPTION_METHODS'].includes(Number(data['ENCRYPTION_METHOD'])))
            error = 'invalid: ENCRYPTION_METHOD (value)';

        // Verify ENCRYPTION_KEY is shorter than MAX_MESSAGE_KEY_LENGTH
        if(!error && String(data['ENCRYPTION_KEY']).length > this.config['MAX_MESSAGE_KEY_LENGTH'])
            error = 'invalid: ENCRYPTION_KEY (length)';

        // Verify ENCRYPTED_MESSAGE is shorter than MAX_MESSAGE_LENGTH
        if(!error && String(data['ENCRYPTED_MESSAGE']).length > this.config['MAX_MESSAGE_LENGTH'])
            error = 'invalid: ENCRYPTED_MESSAGE (length)';

        // Verify PLAINTEXT_MESSAGE is shorter than MAX_MESSAGE_LENGTH
        if(!error && String(data['PLAINTEXT_MESSAGE']).length > this.config['MAX_MESSAGE_LENGTH'])
            error = 'invalid: PLAINTEXT_MESSAGE (length)';

        return error;
    }

    // Write the message row, register the sender, and map the action
    async storeMessage(data){

        // Create record in messages table
        await this.indexerDb.createMessage(data);

        // Store the SOURCE in addresses list
        this.util.addAddressTicker(data['SOURCE']);

        // Create action mappings
        await this.mapper.createMappings(data);

    }
}

module.exports = Message;
