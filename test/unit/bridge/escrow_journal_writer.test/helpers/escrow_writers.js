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
 * Finds every file under src/ that writes an escrow ledger row, and the
 * action types those rows can carry, for the owner-rule guard in
 * escrow_journal_writer.test.js. It reads the CALL that writes the row, never
 * how the rows were built: a search for `escrows.push(` missed VOTE and ATTEST,
 * whose rows are array literals.
 *
 ********************************************************************/

'use strict';

const acorn = require('acorn');
const fs    = require('fs');
const path  = require('path');

const SRC = path.resolve(__dirname, '../../../../../src');

// The ledger writers themselves: every row reaches them through a call this scan reads.
const SINKS = ['utility/ledger.js', 'db/database/ledger_checks.js', 'db/misc/index.js'];

// The action loader requires every handler and is none itself.
const LOADERS = ['actions_class', 'index'];

// Writers that belong to no src/actions/ handler, with the action types they write under.
const OUTSIDE_ACTIONS = { 'utility.js': ['UNSTAKE'] };

function sourceFiles(dir, prefix){
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
        ? sourceFiles(path.join(dir, e.name), prefix + e.name + '/')
        : (e.name.endsWith('.js') ? [prefix + e.name] : []));
}

function walkSyntax(node, visit){
    if(!node || typeof node !== 'object') return;
    if(typeof node.type === 'string') visit(node);
    for(const value of Object.values(node)){
        if(Array.isArray(value)) value.forEach(child => walkSyntax(child, visit));
        else if(value && typeof value === 'object') walkSyntax(value, visit);
    }
}

function parse(source){
    return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
}

function nameOf(node){
    if(!node) return null;
    if(node.type === 'Identifier') return node.name;
    if(node.type === 'Literal') return node.value;
    if(node.type === 'MemberExpression') return nameOf(node.property);
    return null;
}

// True when a call can write an escrow row. An absent or literally empty escrows
// argument writes none; a spread argument cannot be read, so it counts as a writer.
function writesEscrow(call){
    const name = nameOf(call.callee);
    if(name === 'createEscrow') return true;
    if(name === 'createLedgerChangeRecord') return nameOf(call.arguments[0]) === 'escrows';
    if(name !== 'processTransactionLedgerChanges' && name !== 'writeLedgerChangesById') return false;
    if(call.arguments.some(a => a.type === 'SpreadElement')) return true;
    const rows = call.arguments[4];
    return !!rows && !(rows.type === 'ArrayExpression' && rows.elements.length === 0);
}

function sourceWritesEscrow(source){
    let found = /INSERT\s+(IGNORE\s+)?INTO\s+`?escrows\b/i.test(source);
    walkSyntax(parse(source), node => { if(node.type === 'CallExpression' && writesEscrow(node)) found = true; });
    return found;
}

// The names one source mints: the types an action row is renamed to, the types an
// `ACTION: 'X'` record creates, and the handler files it requires.
function readNames(source){
    const out = { renamed: [], created: [], requires: [] };
    walkSyntax(parse(source), node => {
        if(node.type === 'Property' && nameOf(node.key) === 'ACTION' && node.value.type === 'Literal')
            out.created.push(node.value.value);
        if(node.type !== 'CallExpression') return;
        if(nameOf(node.callee) === 'updateActionIndex' && node.arguments[1])
            out.renamed.push(node.arguments[1].type === 'Literal' ? node.arguments[1].value : '(computed name)');
        if(nameOf(node.callee) === 'require' && node.arguments[0] && node.arguments[0].type === 'Literal')
            out.requires.push(node.arguments[0].value);
    });
    return out;
}

// The handler a file belongs to: `<name>.js`, or `<name>/` with named parts.
// execute/slash_emission.js is part of EXECUTE, not an action of its own.
function handlerOf(file){
    const m = /^actions\/([^/]+?)(\.js$|\/)/.exec(file);
    return m && !LOADERS.includes(m[1]) ? m[1] : null;
}

function resolveRequire(file, target, files){
    if(target[0] !== '.') return null;
    const base = path.posix.join(path.posix.dirname(file), target);
    return [base, base + '.js', base + '/index.js'].find(f => files.includes(f)) || null;
}

// Map of action type -> the writer files that can put it on an escrow row.
// A handler's renames are read across its whole directory, and a handler that
// requires another handler's writer can write under its own name as well.
function escrowWriters(){
    const files = sourceFiles(SRC, '');
    const names = new Map(files.map(f => [f, readNames(fs.readFileSync(path.join(SRC, f), 'utf8'))]));
    const owners = new Map();
    const add = (type, file) => owners.set(type, (owners.get(type) || new Set()).add(file));
    const unowned = [];
    for(const file of files){
        if(SINKS.includes(file) || !sourceWritesEscrow(fs.readFileSync(path.join(SRC, file), 'utf8'))) continue;
        const handlers = new Set([handlerOf(file)]);
        for(const user of files)
            if(handlerOf(user) && names.get(user).requires.some(r => resolveRequire(user, r, files) === file))
                handlers.add(handlerOf(user));
        handlers.delete(null);
        for(const type of OUTSIDE_ACTIONS[file] || []) add(type, file);
        if(!handlers.size && !OUTSIDE_ACTIONS[file]) unowned.push(file);
        for(const handler of handlers){
            add(handler.toUpperCase(), file);
            for(const part of files.filter(f => handlerOf(f) === handler))
                names.get(part).renamed.forEach(type => add(type, file));
        }
    }
    return { owners, unowned };
}

// Every action type a row can be recorded under: dispatched, renamed or created.
function recordedTypes(){
    const types = new Set(require('../../../../../src/actions/actions_class/dispatch.js').DISPATCHED_ACTIONS);
    for(const file of sourceFiles(SRC, '')){
        const { renamed, created } = readNames(fs.readFileSync(path.join(SRC, file), 'utf8'));
        renamed.concat(created).forEach(type => types.add(type));
    }
    return types;
}

module.exports = { SRC, SINKS, OUTSIDE_ACTIONS, sourceWritesEscrow, escrowWriters, recordedTypes };
