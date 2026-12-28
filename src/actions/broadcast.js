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
 * XChain Platform Action - BROADCAST
 * 
 * This action broadcasts a message, and can also be used to create oracles and betting feeds.
 * 
 * PARAMS:
 * - VERSION                - Format Version
 * - MESSAGE                - A text string
 * - VALUE                  - Numerical value
 * - FEE                    - Indicates usage percentage fee (1=1%, 2=2%, etc)
 * - MEMO                   - An optional memo to include
 * - BROADCAST_ACTION_INDEX - `ACTION_INDEX` of broadcast action
 *
 * FORMATS:
 * - 0 = Broadcast Message
 * - 1 = Broadcast Oracle
 * - 2 = Broadcast Feed
 * - 3 = Broadcast Feed Results
 * 
 ********************************************************************/

class Broadcast {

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
        this.formats[0] = 'VERSION|MESSAGE|VALUE';
        this.formats[1] = 'VERSION|MESSAGE|VALUE|FEE|MEMO';
        this.formats[2] = 'VERSION|MESSAGE|FEE|MEMO';
        this.formats[3] = 'VERSION|BROADCAST_ACTION_INDEX|VALUE|MEMO';
    }

    // Handle parsing the ADDRESS transaction
    async parse(params, data, error){
        /*****************************************************************
         * DEBUGGING - Force params
         ****************************************************************/
        // Lists VERSION formats 0 to 3 in this.formats, each keyed by its leading VERSION field.
        // Expects params already split on the pipe delimiter and FORMAT already resolved, so the
        // lines below only matter when forcing a sample string by hand.
        // params = String(str).split('|');
        // data['FORMAT'] = this.util.getFormatVersion(params[0]);

        let format = data['FORMAT'];

        // Validate that format is known
        if(!error && (format===null || this.formats[format] === undefined ))
            error = 'invalid: VERSION (unknown)';

        // Parse PARAMS using given VERSION format and update transaction data object
        if(!error)
            data = this.util.setActionParams(data, params, this.formats, format);

        // VALUE carries the oracle reading itself, so it is stored verbatim and never
        // coerced here; a feed consumer decides how to read it.

        // Convert NUMBER fields from string to number so comparisons below are mathematical, not lexical.
        if(!error)
            data = this.util.setNumberFormats(data);

        error = this.validateFieldFormats(data, error);

        error = await this.validateFields(data, error);

        // Determine final status
        let status = (error) ? error : 'valid';
        data['STATUS'] = status;

        // Print status message
        getLogger().info("\t BROADCAST : " + logField(data['MESSAGE']) + ' : ' +  logField(data['VALUE']) + ' : ' + logField(data['STATUS']));

        await this.storeBroadcast(data);

    }

    // Write the broadcast row, register the address, and map the action
    async storeBroadcast(data){

        // Create record in broadcasts table
        await this.indexerDb.createBroadcast(data);

        // Store the SOURCE in addresses list
        this.util.addAddressTicker(data['SOURCE']);

        // Create action mappings
        await this.mapper.createMappings(data);

    }

    /*****************************************************************
     * FORMAT Validations
     ****************************************************************/
    validateFieldFormats(data, error){

        // Verify VALUE format
        if(!error && !this.util.isNull(data['VALUE']) && !this.util.isNumeric(data['VALUE']))
            error = 'invalid: VALUE (format)';

        // Verify FEE format
        if(!error && !this.util.isNull(data['FEE']) && !this.util.isNumeric(data['FEE']))
            error = 'invalid: FEE (format)';

        // Verify BROADCAST_ACTION_INDEX format
        if(!error && !this.util.isNull(data['BROADCAST_ACTION_INDEX']) && !this.util.isNumeric(data['BROADCAST_ACTION_INDEX']))
            error = 'invalid: BROADCAST_ACTION_INDEX (format)';

        return error;
    }

    /*****************************************************************
     * General Validations
     ****************************************************************/
    async validateFields(data, error){

        // Verify SOURCE is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
            error = 'invalid: SOURCE (sleeping)';

        // Verify BROADCAST_ACTION_INDEX is valid
        if(!error && !this.util.isNull(data['BROADCAST_ACTION_INDEX']) && await this.indexerDb.isActionIndexValid(data['BROADCAST_ACTION_INDEX']) == false)
            error = 'invalid: BROADCAST_ACTION_INDEX (status)';

        // Refuse a BROADCAST_ACTION_INDEX the broadcasts row would bind in a spelling the server refuses
        if(!error && this.util.keepsPrefixedSpelling(data['BROADCAST_ACTION_INDEX'], this.config['INTEGER_FIELDS']['BROADCAST_ACTION_INDEX']))
            error = 'invalid: BROADCAST_ACTION_INDEX (format)';

        // Verify MESSAGE is shorter than MAX_BROADCAST_MESSAGE_LENGTH
        if(!error && String(data['MESSAGE']).length > this.config['MAX_BROADCAST_MESSAGE_LENGTH'])
            error = 'invalid: MESSAGE (length)';

        // Verify VALUE is shorter than MAX_BROADCAST_VALUE_LENGTH
        if(!error && String(data['VALUE']).length > this.config['MAX_BROADCAST_VALUE_LENGTH'])
            error = 'invalid: VALUE (length)';

        if(!error && !this.util.isNull(data['FEE'])
           && String(data['FEE']).length > this.config['MAX_BROADCAST_FEE_LENGTH']
           && await this.actions.protocolChanges.isEnabled('BROADCAST_FEE_LENGTH', data['BLOCK_INDEX']))
            error = 'invalid: FEE (length)';

        // Verify no pipe in MEMO (pipe is field delimiter)
        if(!error && String(data['MEMO']).indexOf('|')!=-1)
            error = 'invalid: MEMO (pipe)';

        // Verify no semicolon in MEMO (semicolon is action delimiter)
        if(!error && String(data['MEMO']).indexOf(';')!=-1)
            error = 'invalid: MEMO (semicolon)';

        // Verify MEMO is shorter than MAX_MEMO_LENGTH
        if(!error && String(data['MEMO']).length > this.config['MAX_MEMO_LENGTH'])
            error = 'invalid: MEMO (length)';

        return error;
    }
}

module.exports = Broadcast;
