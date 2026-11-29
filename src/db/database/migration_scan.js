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
 * XChain Indexer - Database class part: migration scan
 *
 * Reads of a migration file and its ledger: the mode tag, the destructive-DDL scan for the
 * auto path, the id-repair carve-out, the ledger table and the precondition lookup.
 *
 * A part of the Database class body: db/index.js installs it onto Database.prototype,
 * non-enumerable and in the order the class declared it, so call sites stay
 * this.db.<method>().
 *
 ********************************************************************/

// Strict, as the class body these methods came from was.
'use strict';

// Module-level state and pure helpers that the split keeps in one place, so the class
// and every mixin read the same instance of each.
const { opensBackslashEscape } = require('../shared.js');
const { retypeLedgerAppliedAt } = require('./ledger_retype.js');
const { stripBlockComments, alterSpecs, blankLiterals } = require('./migration_live_schema_guard.js');
const { qualifiedWriteTarget } = require('./migration_guards/column_change_safety.js');
// The class itself, for the statics these methods read. db/index.js publishes it before it
// requires any part, so this resolves to the finished class rather than a half-built export.
const Database = require('../index.js');

    // Drops that remove metadata only; anything else after DROP inside an
    // ALTER (COLUMN, PARTITION, or a bare column identifier) loses data.
    const SAFE_ALTER_DROP = new Set(['INDEX', 'KEY', 'FOREIGN', 'CONSTRAINT', 'CHECK', 'DEFAULT', 'PRIMARY']);
    // True when a `#` sits outside every quoted span - a line comment
    // stripSqlLineComments should already have removed. Quote-aware so a `#`
    // inside a string literal or a backtick identifier is not mistaken for one.
    // Local rather than a method: runMigrations' callers build partial `this`
    // objects, and a second prototype hop would break the guard on those.
    const hasUnquotedHash = (s) => {
        let q = null;
        for(let i = 0; i < s.length; i++){
            const c = s[i];
            if(q){
                if(opensBackslashEscape(s, i, q)){ i++; continue; }
                if(c === q){
                    if(s[i + 1] === q){ i++; }
                    else { q = null; }
                }
                continue;
            }
            if(c === "'" || c === '"' || c === '`'){ q = c; continue; }
            if(c === '#') return true;
        }
        return false;
    };

// True for the only session SETs an auto file may carry: SET NAMES and a single UTC time_zone,
// the zone the pool is configured for (timezone 'Z'), so neither can relax a strict-mode check.
function autoEligibleSet(stmt){
    if(/^SET\s+NAMES\s+['"]?\w+['"]?(?:\s+COLLATE\s+['"]?\w+['"]?)?$/i.test(stmt)) return true;
    return /^SET\s+(?:SESSION\s+|LOCAL\s+|@@SESSION\.|@@LOCAL\.|@@)?time_zone\s*=\s*'\+00:00'$/i.test(stmt);
}

// destructiveAutoStatement, the statement-prefix keyword checks: true when the statement
// itself can lose, rewrite or smuggle data past the classifier.
function keywordDestroys(self, stmt){
    // Server-side indirection escapes a statement-prefix classifier: a mode=auto
    // file can smuggle destructive SQL past every keyword check below via dynamic
    // SQL (`SET @s = 'DROP TABLE balances'; PREPARE stmt FROM @s; EXECUTE stmt;`)
    // or a `CALL proc()` whose body the scanner cannot see. None of these are used
    // by any committed auto migration, so treat them as non-auto-eligible. SET of a
    // user variable (`SET @s = ...`) exists to stage dynamic SQL for PREPARE, so
    // flag it too.
    if(/^PREPARE\b/i.test(stmt))                         return true;
    if(/^EXECUTE\b/i.test(stmt))                         return true;
    if(/^CALL\b/i.test(stmt))                            return true;
    if(/^SET\s+@(?!@)/i.test(stmt))                      return true;
    // Any other SET is an allow-list, not a deny-list: only SET NAMES and a single
    // UTC time_zone stay auto-eligible. A SET sql_mode (or foreign_key_checks, ...) turns
    // off the strict-mode backstop, so a later narrowing MODIFY in the same file truncates
    // silently instead of failing; and SET STATEMENT v=x FOR <stmt> hides a statement
    // behind the SET keyword from every check below.
    if(/^SET\b/i.test(stmt) && !autoEligibleSet(stmt))   return true;
    // DROP is an allow-list like CREATE: only a standalone index drop and a session temporary-table
    // drop stay auto-eligible, since a sequence, trigger, view, event or routine drop loses state or behaviour.
    if(/^DROP\b/i.test(stmt) && !/^DROP\s+(?:INDEX|TEMPORARY\s+TABLE)\b/i.test(stmt)) return true;
    // CREATE OR REPLACE TABLE is an atomic DROP TABLE IF EXISTS + CREATE: it destroys
    // every existing row. Plain CREATE TABLE / CREATE TABLE IF NOT EXISTS are additive
    // and stay unflagged (see the CREATE note below); only the OR REPLACE form loses
    // data. DROP TABLE is already flagged, so an author must not be able to slip the
    // data-losing idempotent-create variant past the auto guard.
    if(/^CREATE\s+OR\s+REPLACE\s+(TEMPORARY\s+)?TABLE\b/i.test(stmt)) return true;
    if(/^TRUNCATE\b/i.test(stmt))                        return true;
    if(/^RENAME\s+TABLE\b/i.test(stmt))                  return true;
    // Any DELETE removes row data - there is no non-destructive form - so match the
    // bare keyword, not `DELETE FROM`. The narrower form let valid-but-non-canonical
    // syntax slip the auto guard: `DELETE LOW_PRIORITY FROM`, `DELETE IGNORE FROM`,
    // and multi-table `DELETE t1 FROM t1 JOIN t2 ...` all delete rows yet omit an
    // immediate FROM. No false positive: a statement starting with DELETE is always DML.
    if(/^DELETE\b/i.test(stmt))                          return true;
    // REPLACE INTO is an atomic DELETE+INSERT on every existing-key row it
    // touches - the same data-loss profile as DELETE, with no non-destructive
    // form - so match the bare keyword like DELETE above.
    if(/^REPLACE\b/i.test(stmt))                         return true;
    // INSERT IGNORE disables strict conversion errors for one statement, so it can
    // clamp values that a plain INSERT would reject. CREATE TABLE ... IGNORE or
    // REPLACE SELECT has the same conversion or replacement hazard.
    if(/^INSERT\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY)\s+)*IGNORE\b/i.test(stmt)) return true;
    if(/^CREATE\s+(?:TEMPORARY\s+)?TABLE\b/i.test(stmt)){
        const bare = blankLiterals(stmt);
        if(/\b(?:IGNORE|REPLACE)\b\s*(?:AS\b\s*)?\(?\s*(?:SELECT|WITH)\b/i.test(bare)) return true;
    }
    // INSERT ... ON DUPLICATE KEY UPDATE overwrites columns of every existing
    // duplicate-key row it touches. Plain INSERT without IGNORE only adds rows.
    if(/^INSERT\b[\s\S]*\bON\s+DUPLICATE\s+KEY\s+UPDATE\b/i.test(stmt)) return true;
    // LOAD DATA ... REPLACE INTO TABLE is a DELETE+INSERT on every key collision,
    // and the rows come from a file the classifier cannot read, so no form of it
    // can be judged safe from the statement text. No committed auto migration
    // loads a file; treat the whole form as non-auto-eligible.
    if(/^LOAD\s+DATA\b/i.test(stmt))                     return true;
    // A bare UPDATE can rewrite arbitrary row data. The one committed auto
    // pattern is the AUTO_INCREMENT id repair (`UPDATE <table> SET id = (...)
    // WHERE id = 0;` in 2026-06-10-mirror-id-autoincrement-repair.sql), which
    // touches only the sentinel id=0 row; carve exactly that shape out and
    // flag every other UPDATE.
    if(/^UPDATE\b/i.test(stmt) && !self.isIdRepairUpdate(stmt)) return true;
    return false;
}

// destructiveAutoStatement, the closing allow-list: true unless the statement opens with a form
// an auto file may use. Any other form (BINLOG, DO, SELECT, PURGE, RESET, INSTALL, ...) can make
// the server do something this prefix classifier cannot see, the same blind spot as CALL above.
function statementOutsideAllowList(stmt){
    return !/^(?:ALTER\s+(?:ONLINE\s+)?TABLE|CREATE\s+(?:TEMPORARY\s+)?TABLE|CREATE\s+(?:(?:UNIQUE|FULLTEXT|SPATIAL)\s+)?INDEX|DROP\s+(?:INDEX|TEMPORARY\s+TABLE)|INSERT|UPDATE|SET)\b/i.test(stmt);
}

// destructiveAutoStatement, the CREATE TABLE engine check: true when any ENGINE option names
// an engine other than InnoDB. MEMORY loses every row on restart, and MyISAM or Aria sit
// outside the transaction a reorg rollback undoes.
function createNamesNonInnoDb(stmt){
    const engineRe = /\bENGINE\b\s*=?\s*[`'"]?(\w*)/gi;
    let m;
    while((m = engineRe.exec(stmt)) !== null){
        if(m[1].toLowerCase() !== 'innodb') return true;
    }
    return false;
}

// destructiveAutoStatement, the CREATE allow-list: true for any CREATE other than an InnoDB
// table or an index. A trigger, event, routine or view carries SQL this classifier never reads,
// and the server runs it later (a trigger on every row write), the same blind spot as CALL above.
function createOutsideAllowList(stmt){
    if(!/^CREATE\b/i.test(stmt))                                      return false;
    // Allow the additive forms committed auto migrations use: [TEMPORARY] TABLE and INDEX.
    if(/^CREATE\s+(?:TEMPORARY\s+)?TABLE\b/i.test(stmt))              return createNamesNonInnoDb(stmt);
    return !/^CREATE\s+(?:(?:UNIQUE|FULLTEXT|SPATIAL)\s+)?INDEX\b/i.test(stmt);
}

// destructiveAutoStatement, the constraint check: true for a FOREIGN KEY, REFERENCES or CHECK
// definition, which changes how later writes and deletes behave (reorg rollback ones too), like a trigger.
function addsDeferredConstraint(stmt){
    const text = blankLiterals(stmt);
    return /\bREFERENCES\b/i.test(text) || /(?<!\bDROP\s+)\bFOREIGN\s+KEY\b/i.test(text) || /\bCHECK\s*\(/i.test(text);
}

// destructiveAutoStatement, the ALTER TABLE DROP check: true unless every DROP is followed by a
// bare, unquoted metadata keyword. A quoted name is always a column to the server, a word that
// only starts with a keyword (key1) is a column, and a token the scan cannot read is not safe.
function dropTargetDestroys(stmt, safeDrop){
    const dropRe = /\bDROP\b/gi;
    while(dropRe.exec(stmt) !== null){
        const next = /^\s+([A-Za-z_]+)(?=[\s,;()`]|$)/.exec(stmt.slice(dropRe.lastIndex));
        if(!next || !safeDrop.has(next[1].toUpperCase())) return true;
    }
    return false;
}

// destructiveAutoStatement, the ALTER TABLE clause checks: true when any clause can lose or
// rename data.
function alterTableDestroys(stmt){
    // Partition and tablespace clauses move or discard row data while carrying
    // none of the keywords the checks below look for: TRUNCATE PARTITION empties
    // a partition, EXCHANGE PARTITION swaps its rows out to another table,
    // DISCARD TABLESPACE deletes the table's data file. The additive members of
    // the class (ADD PARTITION, IMPORT TABLESPACE) are not separable from the
    // destructive ones by prefix, and no committed migration partitions anything,
    // so the whole class is non-auto-eligible - re-tag mode=manual to run one.
    if(/\bPARTITION(?:ING)?\b/i.test(stmt))          return true;
    if(/\bTABLESPACE\b/i.test(stmt))                 return true;
    // Any ENGINE option rebuilds the whole table by copy, and a non-InnoDB engine loses rows on
    // restart (MEMORY) or escapes the reorg rollback (MyISAM, Aria), so it runs manual only.
    if(/\bENGINE\b/i.test(stmt))                     return true;
    // Every DROP inside the ALTER must target a safe (metadata-only) object.
    if(dropTargetDestroys(stmt, SAFE_ALTER_DROP))    return true;
    // RENAME TO / RENAME COLUMN / bare RENAME lose the old name; only
    // RENAME INDEX/KEY is a metadata-only rename.
    if(/\bRENAME\b(?!\s+(INDEX|KEY)\b)/i.test(stmt)) return true;
    // CHANGE [COLUMN] renames and retypes in one clause - manual only.
    if(/\bCHANGE\b/i.test(stmt))                     return true;
    // CONVERT TO CHARACTER SET rewrites every text column of the table and can truncate or
    // re-encode row data.
    if(/\bCONVERT\s+TO\b/i.test(stmt))               return true;
    // Read each alter_spec past the head and any WAIT n / NOWAIT (an unparsed head is one spec).
    const parsed = alterSpecs(stmt);
    for(const spec of (parsed ? parsed.specs : [stmt])){
        const bare = blankLiterals(spec);
        // MODIFY that adds NOT NULL narrows the column domain, except an AUTO_INCREMENT
        // repair. Quote-aware specs keep literals from joining or exempting clauses.
        if(/\bMODIFY\b[\s\S]*\bNOT\s+NULL\b/i.test(bare) &&
           !/\bAUTO_INCREMENT\b/i.test(bare))        return true;
        // Restating id without AUTO_INCREMENT strips the attribute, so later inserts lose their key.
        if(/^\s*MODIFY\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?`?id`?(?=\s|$)/i.test(spec) &&
           !/\bAUTO_INCREMENT\b/i.test(bare))        return true;
        // A MODIFY keyword that does not open its spec is one no check here can place.
        if(/\bMODIFY\b/i.test(bare) && !/^\s*MODIFY\b/i.test(spec)) return true;
    }
    return false;
}

module.exports = {

    // Read a migration file's `-- xchain:migration mode=auto` or `mode=manual` header tag.
    // Defaults to 'manual' when absent (conservative - unknown DDL never auto-runs).
    migrationMode(raw){
        // The mode tag is a leading-prologue directive: it may only sit in the run of
        // blank and `--`-comment lines BEFORE the first SQL statement. Scanning the
        // whole file (the old /m behavior) let a `mode=auto` token buried in body prose
        // or a data literal silently arm auto-apply for a destructive migration. A fixed
        // first-N-lines window (the old slice(0,10)) fixed that but was too tight: the
        // standard multi-line license banner pushes the tag past line 10, so every
        // banner-prefixed `mode=auto` migration was silently read as the `manual`
        // default and never auto-applied. Anchoring to the comment prologue keeps the
        // body-buried protection (the scan stops at the first non-comment, non-blank
        // line, so no data literal or trailing prose can be seen) while accommodating
        // any length of leading comment banner. Keep this parser aligned with
        // xchain-decoder/src/db/migration_statements.js, xchain-node/src/services/
        // migration_precondition_service/migration_scan.js, and xchain-hub/src/db/schema/sql_migration_files.js.
        const lines    = String(raw).split('\n');
        const prologue = [];
        for(const line of lines){
            const trimmed = line.trim();
            if(trimmed === '' || trimmed.startsWith('--')){ prologue.push(line); continue; }
            break;   // first non-blank, non-comment line ends the prologue
        }
        const modes = [];
        for(const line of prologue){
            const header = /^\s*--\s*xchain:migration\b(.*)$/i.exec(line);
            if(!header) continue;
            for(const token of header[1].matchAll(/\bmode\s*=\s*(\S+)/gi))
                modes.push(token[1].toLowerCase());
        }
        return modes.length > 0 && modes.every(mode => mode === 'auto') ? 'auto' : 'manual';
    },

    // Destructive-DDL scan for the auto-apply path. Given a migration file's
    // statement list (already line-comment-stripped and ';'-split), returns the
    // first statement that can lose, truncate, or rename data - or null when the
    // file is safe to auto-run. Pure string logic (no DB), unit-tested directly.
    //
    // Flagged as destructive: any top-level DROP other than DROP INDEX and DROP TEMPORARY
    // TABLE (sequences, triggers, views, events and routines too), TRUNCATE, RENAME TABLE,
    // DELETE (any form), REPLACE INTO (atomic DELETE+INSERT), INSERT IGNORE,
    // INSERT ... ON DUPLICATE KEY UPDATE, CREATE TABLE ... IGNORE/REPLACE SELECT,
    // LOAD DATA (rows from a file the scanner cannot read), UPDATE (except the committed AUTO_INCREMENT
    // id=0 repair), ALTER TABLE ... DROP <column|partition|bare identifier>, ALTER TABLE ... RENAME
    // (except RENAME INDEX/KEY), ALTER TABLE ... CHANGE (rename+retype), MODIFY ... NOT NULL (the
    // statically detectable narrowing; a width reduction cannot be seen without the live schema and stays
    // covered by the manual-tag convention), MODIFY id without AUTO_INCREMENT, a MODIFY not opening its
    // alter_spec (WAIT n / NOWAIT belongs to the head), any ALTER TABLE PARTITION, TABLESPACE or ENGINE
    // clause, a schema-qualified write target, ALTER IGNORE TABLE (deletes duplicate-key rows), any other
    // ALTER than ALTER [ONLINE] TABLE, a CREATE TABLE naming an engine other than InnoDB,
    // any FOREIGN KEY, REFERENCES or CHECK constraint definition (cascades, restricts or
    // rejects later writes and deletes), and any CREATE other than [TEMPORARY] TABLE and
    // [UNIQUE|FULLTEXT|SPATIAL] INDEX (triggers, events, routines and views run SQL
    // the scanner cannot read), and any SET other than SET NAMES or a single UTC
    // time_zone (session variables relax strict mode; SET STATEMENT ... FOR hides a statement).
    // Finally, any statement that does not open with ALTER [ONLINE] TABLE, CREATE [TEMPORARY]
    // TABLE, CREATE [UNIQUE|FULLTEXT|SPATIAL] INDEX, DROP INDEX, DROP TEMPORARY TABLE, INSERT,
    // UPDATE or SET is flagged (BINLOG, DO, SELECT, PURGE, RESET, INSTALL and every other form).
    // The decoder twin is xchain-decoder/src/db/migration_statements.js:destructiveAutoStatement
    // with its rules in xchain-decoder/src/db/migration_guards/destructive_statement_rules.js.
    //
    // Deliberately NOT flagged (legitimate existing auto patterns): DROP INDEX/KEY,
    // DROP FOREIGN KEY/CONSTRAINT/CHECK/DEFAULT/PRIMARY KEY with the keyword bare and
    // unquoted (structural, no row data lost), a standalone DROP INDEX ... ON and
    // DROP TEMPORARY TABLE, ADD ... (except a FOREIGN KEY or CHECK constraint), plain InnoDB
    // or engine-less CREATE TABLE / CREATE TABLE IF NOT EXISTS (additive;
    // but CREATE OR REPLACE TABLE IS flagged - it is an atomic DROP+CREATE), CREATE
    // [UNIQUE] INDEX, MODIFY that widens/nullables a column, and ALTER ONLINE TABLE
    // under the same clause rules as plain ALTER TABLE.
    destructiveAutoStatement(statements){
        for(const raw of (statements || [])){
            // Executable (versioned) comments are the one /* */ form the server RUNS:
            // MariaDB/MySQL execute `/*!50000 DROP TABLE balances */` and `/*M! ... */`
            // verbatim, and splitSqlStatements strips only `--` lines, so the payload
            // reaches conn.query intact. The block-comment strip below would delete it
            // before any keyword check, scoring the file safe and auto-running the DROP.
            // Same class as the PREPARE/EXECUTE/CALL forms below - the server does
            // something a prefix classifier cannot see - and no committed auto migration
            // uses one, so treat any statement carrying one as non-auto-eligible.
            if(/\/\*(?:!|M!)/i.test(String(raw)))                return raw;
            // Belt-and-braces: strip /* */ block comments (line comments are already
            // gone) so a keyword inside comment prose never triggers or hides a hit. The
            // strip is quote-aware: a regex one deletes real clauses sitting between a
            // '/*' literal and a later '*/' literal, which the server still runs.
            const stmt = stripBlockComments(raw).trim();
            if(!stmt) continue;
            if(qualifiedWriteTarget(stmt))                       return raw;
            // Second layer behind stripSqlLineComments: MariaDB/MySQL honour `#` to
            // end-of-line as a comment, so `# note\nDROP TABLE balances` is a DROP every
            // ^-anchored check below is blind to. The strip removes it upstream; if one
            // ever reaches here the strip has regressed, and the only safe reading of a
            // comment introducer the classifier can still see is non-auto-eligible.
            if(hasUnquotedHash(stmt))                            return raw;
            if(keywordDestroys(this, stmt))                      return raw;
            if(createOutsideAllowList(stmt))                     return raw;
            if(addsDeferredConstraint(stmt))                     return raw;
            // MariaDB spells it ALTER [ONLINE] [IGNORE] TABLE. ONLINE only picks the lock mode, so
            // it gets the plain clause checks; IGNORE silently deletes duplicate-key rows, so never.
            const alterHead = /^ALTER\s+((?:(?:ONLINE|IGNORE)\s+)*)TABLE\b/i.exec(stmt);
            if(alterHead && /\bIGNORE\b/i.test(alterHead[1]))   return raw;
            if(alterHead && alterTableDestroys(stmt))            return raw;
            // Any other ALTER (EVENT, VIEW, DATABASE, ...) is outside the allow-list, like CREATE.
            if(!alterHead && /^ALTER\b/i.test(stmt))             return raw;
            // Every statement must open with an allowed form; the checks above narrow each one.
            if(statementOutsideAllowList(stmt))                  return raw;
        }
        return null;
    },

    // True only for the one committed auto UPDATE shape: the AUTO_INCREMENT id
    // repair `UPDATE <table> SET id = (<subquery>) WHERE id = 0`. The old carve-out
    // regex was unanchored (`0\b`, no `$`) and used a greedy paren-unaware
    // `\([\s\S]+\)`, so `... WHERE id = 0 OR 1=1` and a smuggled second assignment
    // `SET id = (...), amount = (...)` both slipped past the guard and rewrote every
    // row. This matches the shape structurally instead: (1) a single table then
    // `SET id = (`; (2) a balanced-paren, quote-aware walk finds the value's true
    // matching `)`, so no extra assignment or clause can ride inside the wildcard;
    // (3) the remainder must be exactly `WHERE id = 0`, end-anchored, so nothing
    // trails. The 2026-06-10-mirror-id-autoincrement-repair.sql migration uses a
    // NESTED subquery with commas, so a "no inner parens / no commas" rule would
    // wrongly reject it and hard-fail startup; the balanced scan is required.
    isIdRepairUpdate(stmt){
        const head = /^UPDATE\s+(?:`[^`]+`|[A-Za-z0-9_$.]+)\s+SET\s+id\s*=\s*\(/i.exec(stmt);
        if(!head) return false;
        let i = head[0].length - 1;              // index of the opening '('
        let depth = 0;
        let quote = null;
        for(; i < stmt.length; i++){
            const ch = stmt[i];
            if(quote){
                if(opensBackslashEscape(stmt, i, quote)){ i++; continue; }
                if(ch === quote){
                    if(stmt[i + 1] === quote){ i++; }    // doubled-quote escape
                    else { quote = null; }
                }
                continue;
            }
            if(ch === "'" || ch === '"' || ch === '`'){ quote = ch; continue; }
            if(ch === '('){ depth++; }
            else if(ch === ')'){ depth--; if(depth === 0){ i++; break; } }
        }
        if(depth !== 0) return false;            // unbalanced parens: not the repair shape
        return /^\s*WHERE\s+id\s*=\s*0\s*;?\s*$/i.test(stmt.slice(i));
    },

    // Create the migration ledger if absent. Created directly (not via src/sql/) - it
    // is infrastructure, not a domain table, so verifyTables() doesn't manage it.
    async ensureMigrationsLedger(conn){
        await conn.query(
            'CREATE TABLE IF NOT EXISTS schema_migrations (' +
            "name VARCHAR(255) NOT NULL PRIMARY KEY, " +
            "checksum VARCHAR(64) NOT NULL, " +
            "mode VARCHAR(10) NOT NULL DEFAULT 'manual', " +
            'applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' +
            ') ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci'
        );
        await retypeLedgerAppliedAt(conn);
    },

    // Evaluate a migration's declared precondition against the live schema. Returns a
    // human reason string when the migration does NOT apply to this database (the caller
    // baselines it), or null when it should run. Files with no entry always run.
    // Runs on the caller's migration connection so it stays inside the migration lock.
    async migrationPreconditionSkip(file, conn){
        const pre = Database.MIGRATION_PRECONDITIONS[file];
        if(!pre) return null;
        const rows = await conn.query(pre.sql, [this.dbName]);
        return pre.skipWhen(rows || []);
    },

};
