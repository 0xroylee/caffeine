#!/bin/sh
# Exercise the packaged installer with no checkout, user config or source rebuild.
set -eu
profile=full
compressed_limit=800
expanded_limit=2560
if [ "${1:-}" = --minimal ]; then
    profile=minimal
    compressed_limit=576
    expanded_limit=1920
    shift
fi
size_only=false
if [ "${1:-}" = --size-only ]; then
    size_only=true
    shift
fi
# Measure the distributed bytes and the entire expanded tar stream, including headers.
compressed=$(wc -c < "$1" | tr -d ' ')
if [ "$compressed" -gt $((compressed_limit * 1024)) ]; then
    echo "Compressed release archive is $compressed bytes, over $compressed_limit KiB." >&2
    exit 1
fi
# In size-only mode there is no subsequent tar extraction to catch a bad stream.
gzip -t "$1"
expanded=$(gzip -dc "$1" | wc -c | tr -d ' ')
if [ "$expanded" -gt $((expanded_limit * 1024)) ]; then
    echo "Expanded release archive is $expanded bytes, over $expanded_limit KiB." >&2
    exit 1
fi
summary="Release archive ($profile) uses $compressed bytes compressed and $expanded bytes expanded."
echo "$summary"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "$summary" >> "$GITHUB_STEP_SUMMARY"
fi
if [ "$size_only" = true ]; then exit 0; fi

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
tar -xzf "$1" -C "$scratch"
cd "$scratch/caffeine"
pkg=runtime
test "$(sed -n '2p' ".node-runtime")" = "profile=$profile"
for excluded in packages plugins apps/cli/src scripts/build.ts tests/runtime/lark brand/png brand/sources; do
    if [ -e "$excluded" ]; then
        echo "Unexpected development files in release archive at $excluded" >&2
        exit 1
    fi
done
test -f "tests/runtime/fixtures/dispatch-paseo.ts"
test -f "$pkg/workers/herdr-submit.ts"
test -f docs/delivery-handbook.md
test -f blueprints/presets.json
test -f blueprints/agent-overbuilding-audit.yaml
test -f blueprints/tla-review.yaml
test -f blueprints/fast-implement-gemini.yaml
test -f warp-factory-component-exports.yaml
test -f workers/coordinator-long/worker.md
test -f workers/review/worker.md
test -f examples/benchmarks/build-runner/runner.mjs
test -f settings/claude.json
export HOME="$scratch/home" CODEX_HOME="$scratch/codex" CLAUDE_CONFIG_DIR="$scratch/claude"
mkdir -p "$scratch/bin"
ln -s "$(command -v node)" "$scratch/bin/node"
env PATH="$scratch/bin:/usr/bin:/bin" ./install all
for host in "$CODEX_HOME" "$CLAUDE_CONFIG_DIR"; do
    test -f "$host/skills/deliver-task/SKILL.md"
    test -f "$host/skills/run-paseo-workflow/scripts/review-context.mjs"
    node "$host/skills/intake-task/scripts/skill-scope.mjs" --catalog > /dev/null
done
test -f "$CODEX_HOME/agents/feature-map-sync.toml"
test -f "$CLAUDE_CONFIG_DIR/agents/feature-map-sync.md"
caffeine="$HOME/.local/bin/caffeine"
if [ "$#" -eq 3 ]; then
    test "$("$caffeine" --version)" = "$(printf 'Caffeine %s (%.7s)' "$2" "$3")"
fi
"$caffeine" --help
"$caffeine" job --help
XDG_CONFIG_HOME="$scratch/config" "$caffeine" blueprint list --json > "$scratch/presets.json"
node --input-type=module -e '
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import catalog from "./blueprints/presets.json" with { type: "json" };
    assert.deepEqual(JSON.parse(readFileSync(process.argv[1], "utf8")), catalog);
' "$scratch/presets.json"
mkdir -p "$scratch/gemini/caffeine"
cp blueprints/fast-implement-gemini.yaml "$scratch/gemini/caffeine/blueprints.yaml"
XDG_CONFIG_HOME="$scratch/gemini" "$caffeine" blueprint list personal:fast-implement-gemini
if [ "$profile" = minimal ]; then
    test ! -e docs/plugin-contract.md
    grep -Fq "https://github.com/0xroylee/caffeine/blob/$(head -n 1 .node-runtime)/docs/plugin-contract.md" README.md
    test ! -e "$pkg/lark"
    test ! -e "$pkg/workflow/board.mjs"
    test ! -e "$pkg/performance/cli.mjs"
    "$caffeine" checkpoint --help
    "$caffeine" job list --json
    if "$caffeine" board --run "$scratch/no-run" 2> "$scratch/board.log"; then exit 1; fi
    grep -q "caffeine checkpoint show" "$scratch/board.log"
    test ! -e "$scratch/no-run"
    if "$caffeine" plugin slack listen 2> "$scratch/slack.log"; then exit 1; fi
    grep -q "full runtime" "$scratch/slack.log"
    exit 0
fi
test -f docs/plugin-contract.md
"$caffeine" board --snapshot
"$caffeine" board --blueprint blueprints/agent-overbuilding-audit.yaml --view blueprint --snapshot > "$scratch/audit-board.log"
grep -q 'Inventory tests and instructions' "$scratch/audit-board.log"
"$caffeine" board --blueprint blueprints/tla-review.yaml --view blueprint --snapshot > "$scratch/tla-review-board.log"
grep -q 'Inventory TLA-ts models' "$scratch/tla-review-board.log"
npm ci --prefix runtime/lark
status=0
node runtime/lark/cli.mjs --help 2> "$scratch/lark-usage.log" || status=$?
test "$status" -eq 2
grep -q '^Usage: node cli.mjs' "$scratch/lark-usage.log"
status=0
"$caffeine" plugin slack --help 2> "$scratch/slack-usage.log" || status=$?
test "$status" -eq 1
grep -q "Usage: caffeine plugin slack listen" "$scratch/slack-usage.log"
