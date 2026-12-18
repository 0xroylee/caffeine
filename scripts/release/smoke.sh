#!/bin/sh
# Exercise the packaged installer with no checkout, user config or source rebuild.
set -eu
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
tar -xzf "$1" -C "$scratch"
cd "$scratch/caffeine"
export HOME="$scratch/home" CODEX_HOME="$scratch/codex" CLAUDE_CONFIG_DIR="$scratch/claude"
mkdir -p "$scratch/bin"
ln -s "$(command -v node)" "$scratch/bin/node"
env PATH="$scratch/bin:/usr/bin:/bin" ./install all
caffeine="$HOME/.local/bin/caffeine"
if [ "$#" -eq 3 ]; then
    test "$("$caffeine" --version)" = "$(printf 'Caffeine %s (%.7s)' "$2" "$3")"
fi
"$caffeine" --help
"$caffeine" job --help
"$caffeine" board --snapshot
"$caffeine" blueprint list --json | grep -q "ticket.ready"
npm ci --prefix automation/caffeine/lark
status=0
node automation/caffeine/lark/cli.mjs --help 2> "$scratch/lark-usage.log" || status=$?
test "$status" -eq 2
grep -q '^Usage: node cli.mjs' "$scratch/lark-usage.log"
status=0
"$caffeine" plugin slack --help 2> "$scratch/slack-usage.log" || status=$?
test "$status" -eq 1
grep -q "Usage: caffeine plugin slack listen" "$scratch/slack-usage.log"
