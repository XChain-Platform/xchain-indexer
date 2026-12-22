#!/usr/bin/env bash
#
# Copyright © 2025–2026 Dankest, LLC
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Sync the canonical hub-DB mirror client from xchain-indexer/src (the proven
# consumer of the hub's /hub-db snapshot+subscribe feed) into each consuming
# service's vendored copy. Services build into independent containers without
# sibling repos, so each bundles a byte-identical copy; this script keeps them
# in sync (same pattern as xchain-hub/bin/sync-coins.sh for the coin registry).
#
# Vendored set: the client entry (hub_db_sync.js), its parts directory
# (hub_db_sync/, every .js under it, subdirectories included), the hub-list
# modules it requires (hub_client/hub_list.js, hub_client/hub_list_refresh.js,
# and hub_client/request.js),
# the schema-version lockstep constant (hub_schema_version.js), the three activation
# gate modules the client requires by relative path (DEP_FILES below, under
# src/consensus/gates/ since W5; a consumer without them fails at require on
# boot), and the mirror-table SQL twins the
# client's ensureTables() creates for consumers without their own schema
# machinery (the explorer's copies land under src/sql/hub-mirror/ so they are
# obviously not the explorer's own tables).
#
# DEP_FILES are NOT dependency-free. Since the activation registry (W3) each one
# reads its rows through ../gate_registry, which every consumer carries
# as ITS OWN registry: the entry src/consensus/gate_registry.js is the consumer's,
# and the row part files under src/consensus/gate_registry/ are byte twins of the
# indexer's src/protocol_changes/ parts kept in step by the platform's twin
# reconcile script, not by this one. This script therefore
# vendors the three gate modules only and REFUSES a consumer with no registry
# entry, in both modes, rather than boarding a module that cannot load there.
#
# The parts directory is synced as a SET, not file by file: --check compares
# every part on both sides AND refuses a part present on only one side, so a
# part added here and forgotten in the consumer, or one deleted here and left
# behind there, fails the check rather than boarding the consumer as a stray.
#
# The vendored copies MIRROR THE CANONICAL DIRECTORY DEPTH, which is why there
# are two client sets below. hub_db_sync.js lives at src/hub/ and reaches its
# dependency-free modules with ../, so a consumer that flattened it into src/
# would resolve those requires one directory above its own src/ and fail at
# boot. HUB_FILES therefore land in <service>/src/hub/ and DEP_FILES, which the
# client reaches with ../../consensus/gates/, land in <service>/src/consensus/gates/
# (the same tail every repo carries the W5 twins at, so the vendored copy stays
# a raw byte twin of the canonical file).
#
# Usage:
#   sync-hub-mirror-client.sh           Copy canonical -> every consumer (overwrites vendored copies).
#   sync-hub-mirror-client.sh --check   Verify every vendored copy is byte-identical; exit 1 on drift.
#                                       Use in CI so a drifted/forgotten copy fails the build.
#   sync-hub-mirror-client.sh --landing-order <explorer-branch>
#                                       Print the push order for a committed twin change.
#
set -euo pipefail

usage() {
    echo "usage: sync-hub-mirror-client.sh [--check | --landing-order <explorer-branch>]" >&2
}

landing_order() {
    branch="$1"
    case "$branch" in
        ""|*[!A-Za-z0-9._/-]*)
            echo "sync-hub-mirror-client: explorer branch must use only letters, digits, '.', '_', '/', and '-'" >&2
            return 2
            ;;
    esac
    if ! git check-ref-format --branch "$branch" >/dev/null 2>&1; then
        echo "sync-hub-mirror-client: invalid explorer branch: $branch" >&2
        return 2
    fi
    printf '%s\n' \
        "Twin landing order:" \
        "1. Commit the canonical change in xchain-indexer and the synced copy on xchain-explorer branch $branch." \
        "2. Push and land xchain-indexer first with the committed explorer branch as its CI companion:" \
        "   CI_COMPANIONS=\"xchain-explorer=$branch\" git push" \
        "3. After the indexer commit is on origin/develop, push and land xchain-explorer normally:" \
        "   git push"
}

case "$#:${1:-}" in
    0:) CHECK=0 ;;
    1:--check) CHECK=1 ;;
    2:--landing-order)
        landing_order "$2"
        exit $?
        ;;
    *)
        usage
        exit 2
        ;;
esac

# Repo root is two levels up from this script (xchain-indexer/bin -> xchain-indexer -> root).
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/../src"
ROOT="$(cd "$HERE/../.." && pwd)"

HUB_FILES="hub_db_sync.js hub_schema_version.js hub_client/hub_list.js hub_client/hub_list_refresh.js hub_client/request.js"
HUB_DIRS="hub_db_sync"
DEP_FILES="consensus/gates/mirror_admission_gate.js consensus/gates/mirror_admission_margin_gate.js consensus/capability_snapshot_proof/held_log.js"
# What DEP_FILES require, relative to the consumer's src/: present or the modules
# cannot load (see the header).
REGISTRY_ENTRY="consensus/gate_registry.js"
# Consumer-owned logging and registry modules stay local. The quorum module is
# a hand-maintained byte twin checked by the consumer conformance suite; the
# merkle module is a byte twin checked by test/unit/merkle_twin_parity.test.js;
# the archive row key module is a byte twin of the hub's, checked in each
# consumer by test/unit/consensus/archive_row_key/archive_row_key_twin_parity.test.js.
REQUIRE_ALLOWLIST="observability/index.js consensus/gate_registry.js consensus/stake_weighted_quorum.js consensus/merkle.js consensus/archive_row/row_key.js"
SQL_FILES="price_snapshots.sql oracle_prices.sql cross_chain_matches.sql cross_chain_calls.sql capability_snapshots.sql state_checkpoints.sql anchor_reward_attestations.sql attestation_responses.sql bridge_transfers.sql policy_snapshots.sql list_snapshots.sql remote_token_snapshots.sql anchor_root_batches.sql anchor_root_rows.sql"
SERVICES="xchain-explorer"

check_require_closure() {
    CANON_SRC="$SRC" HUB_FILES="$HUB_FILES" HUB_DIRS="$HUB_DIRS" DEP_FILES="$DEP_FILES" \
        REQUIRE_ALLOWLIST="$REQUIRE_ALLOWLIST" node <<'NODE'
const fs = require('fs');
const path = require('path');

const src = path.resolve(process.env.CANON_SRC);
const split = name => String(process.env[name] || '').trim().split(/\s+/).filter(Boolean);
const files = [];

function walkJs(dir){
    for(const entry of fs.readdirSync(dir, { withFileTypes: true })){
        const target = path.join(dir, entry.name);
        if(entry.isDirectory()) walkJs(target);
        else if(entry.name.endsWith('.js')) files.push(target);
    }
}

for(const file of split('HUB_FILES')) files.push(path.join(src, 'hub', file));
for(const dir of split('HUB_DIRS')) walkJs(path.join(src, 'hub', dir));
for(const file of split('DEP_FILES')) files.push(path.join(src, file));

const slash = value => value.split(path.sep).join('/');
const relative = file => slash(path.relative(src, file));
const vendored = new Set(files.map(relative));
const allowed = new Set(split('REQUIRE_ALLOWLIST'));
const missing = [];
const requirePattern = /require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;

for(const file of files){
    const source = fs.readFileSync(file, 'utf8');
    let match;
    while((match = requirePattern.exec(source)) !== null){
        let target = path.resolve(path.dirname(file), match[1]);
        if(!path.extname(target)) target += '.js';
        const dependency = relative(target);
        if(!vendored.has(dependency) && !allowed.has(dependency))
            missing.push(relative(file) + ' requires unguarded ' + dependency);
    }
}

if(missing.length){
    for(const message of missing) process.stderr.write('DRIFT: ' + message + '\n');
    process.exitCode = 1;
}
NODE
}

drift=0
if ! check_require_closure; then drift=1; fi
caller_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ "$CHECK" -eq 1 ] && [ "$(basename "$caller_root")" = "xchain-explorer" ]; then
    canonical_paths=()
    for f in $HUB_FILES; do canonical_paths+=("src/hub/$f"); done
    for d in $HUB_DIRS; do canonical_paths+=("src/hub/$d"); done
    for f in $DEP_FILES; do canonical_paths+=("src/$f"); done
    for f in $SQL_FILES; do canonical_paths+=("src/sql/$f"); done
    if ! git -C "$HERE/.." rev-parse --verify --quiet origin/develop^{commit} >/dev/null; then
        echo "DRIFT: xchain-indexer origin/develop is unavailable; cannot verify canonical hub-mirror source"
        drift=1
    elif ! git -C "$HERE/.." diff --quiet origin/develop -- "${canonical_paths[@]}"; then
        echo "DRIFT: canonical hub-mirror source differs from xchain-indexer origin/develop; land xchain-indexer first"
        drift=1
    fi
fi

for svc in $SERVICES; do
    dest="$ROOT/$svc/src"
    hubdest="$dest/hub"
    sqldest="$dest/sql/hub-mirror"
    for f in $HUB_FILES; do
        if [ "$CHECK" -eq 1 ]; then
            if ! cmp -s "$SRC/hub/$f" "$hubdest/$f"; then
                echo "DRIFT: $svc/src/hub/$f differs from canonical xchain-indexer/src/hub/$f"
                drift=1
            fi
        else
            mkdir -p "$hubdest/$(dirname "$f")"
            cp "$SRC/hub/$f" "$hubdest/$f"
        fi
    done
    for d in $HUB_DIRS; do
        # The relative paths of every part on each side, sorted, so the two sets can be
        # compared as text and a one-sided part is named rather than passed over.
        canon_parts="$(cd "$SRC/hub/$d" && find . -type f -name '*.js' | sort)"
        if [ "$CHECK" -eq 1 ]; then
            if [ ! -d "$hubdest/$d" ]; then
                echo "DRIFT: $svc/src/hub/$d/ is missing (canonical xchain-indexer/src/hub/$d/ has $(echo "$canon_parts" | wc -l | tr -d ' ') parts)"
                drift=1
                continue
            fi
            local_parts="$(cd "$hubdest/$d" && find . -type f -name '*.js' | sort)"
            if [ "$canon_parts" != "$local_parts" ]; then
                echo "DRIFT: $svc/src/hub/$d/ holds a different part set from canonical xchain-indexer/src/hub/$d/:"
                diff <(echo "$canon_parts") <(echo "$local_parts") | sed 's/^/    /'
                drift=1
            fi
            for p in $canon_parts; do
                if [ -f "$hubdest/$d/$p" ] && ! cmp -s "$SRC/hub/$d/$p" "$hubdest/$d/$p"; then
                    echo "DRIFT: $svc/src/hub/$d/${p#./} differs from canonical xchain-indexer/src/hub/$d/${p#./}"
                    drift=1
                fi
            done
        else
            # Replace the whole directory so a part retired here does not linger there.
            rm -rf "$hubdest/$d"
            mkdir -p "$hubdest/$d"
            (cd "$SRC/hub/$d" && find . -type f -name '*.js' -print0 | while IFS= read -r -d '' p; do
                mkdir -p "$hubdest/$d/$(dirname "$p")"
                cp "$SRC/hub/$d/$p" "$hubdest/$d/$p"
            done)
        fi
    done
    # The modules' registry: the consumer's own file, never copied from here. A
    # consumer without it would take the modules and fail at require on boot,
    # so both modes stop on it and name the script that supplies the parts.
    if [ ! -f "$dest/$REGISTRY_ENTRY" ]; then
        echo "DRIFT: $svc/src/$REGISTRY_ENTRY is missing; DEP_FILES require it (the consumer's own registry entry, with its parts kept in step by the platform twin reconcile script), so the modules cannot be vendored there"
        drift=1
        continue
    fi
    for f in $DEP_FILES; do
        if [ "$CHECK" -eq 1 ]; then
            if ! cmp -s "$SRC/$f" "$dest/$f"; then
                echo "DRIFT: $svc/src/$f differs from canonical xchain-indexer/src/$f"
                drift=1
            fi
        else
            mkdir -p "$dest/$(dirname "$f")"
            cp "$SRC/$f" "$dest/$f"
        fi
    done
    for f in $SQL_FILES; do
        if [ "$CHECK" -eq 1 ]; then
            if ! cmp -s "$SRC/sql/$f" "$sqldest/$f"; then
                echo "DRIFT: $svc/src/sql/hub-mirror/$f differs from canonical xchain-indexer/src/sql/$f"
                drift=1
            fi
        else
            mkdir -p "$sqldest"
            cp "$SRC/sql/$f" "$sqldest/$f"
        fi
    done
done

# ---- indexer <-> hub HUB_SCHEMA_VERSION lockstep check ----------------------
# hub_schema_version.js is not vendored FROM the hub (the indexer's copy above
# is the canonical file synced OUT to consumers); the hub keeps its own,
# independent source file at xchain-hub/src/hub_schema_version.js, and both
# MUST declare the same HUB_SCHEMA_VERSION value or a hub upgrade can silently
# fork the ledger (see that file's own header comment). A byte-cmp would be
# too strict here (the two files carry different repo headers by design), so
# this extracts just the numeric constant from each side and compares values.
if [ "$CHECK" -eq 1 ]; then
    HUB_VERSION_FILE="$ROOT/xchain-hub/src/hub_schema_version.js"
    if [ -f "$HUB_VERSION_FILE" ]; then
        indexer_ver="$(grep -oE 'HUB_SCHEMA_VERSION = [0-9]+' "$SRC/hub/hub_schema_version.js" | grep -oE '[0-9]+$')"
        hub_ver="$(grep -oE 'HUB_SCHEMA_VERSION = [0-9]+' "$HUB_VERSION_FILE" | grep -oE '[0-9]+$')"
        if [ -z "$indexer_ver" ] || [ -z "$hub_ver" ]; then
            echo "DRIFT: could not extract HUB_SCHEMA_VERSION from indexer and/or hub source; check both files by hand."
            drift=1
        elif [ "$indexer_ver" != "$hub_ver" ]; then
            echo "DRIFT: xchain-indexer HUB_SCHEMA_VERSION ($indexer_ver) != xchain-hub HUB_SCHEMA_VERSION ($hub_ver)"
            drift=1
        fi
    else
        echo "NOTE: xchain-hub/src/hub_schema_version.js not found at $HUB_VERSION_FILE; skipping indexer<->hub lockstep check (hub repo not checked out alongside indexer)."
    fi
fi

if [ "$CHECK" -eq 1 ]; then
    [ "$drift" -eq 0 ] && echo "OK: all vendored hub-mirror client copies are byte-identical to canonical." || exit 1
else
    [ "$drift" -eq 0 ] || exit 1
    echo "Synced canonical hub-mirror client into: $SERVICES"
fi
