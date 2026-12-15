#!/bin/sh
# Exercise the packaged installer with no checkout, user config or source rebuild.
set -eu
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
tar -xzf "$1" -C "$scratch"
cd "$scratch/coffee-bean"
export HOME="$scratch/home" CODEX_HOME="$scratch/codex" CLAUDE_CONFIG_DIR="$scratch/claude"
mkdir -p "$scratch/bin"
ln -s "$(command -v node)" "$scratch/bin/node"
env PATH="$scratch/bin:/usr/bin:/bin" ./install all
bean="$HOME/.local/bin/bean"
if [ "$#" -eq 3 ]; then
    test "$("$bean" --version)" = "$(printf 'Coffee Bean %s (%.7s)' "$2" "$3")"
fi
"$bean" --help
"$bean" job --help
"$bean" board --snapshot
"$bean" blueprint list --json | grep -q "ticket.ready"
npm ci --prefix automation/coffee-bean/lark
status=0
node automation/coffee-bean/lark/cli.mjs --help 2> "$scratch/lark-usage.log" || status=$?
test "$status" -eq 2
grep -q '^Usage: node cli.mjs' "$scratch/lark-usage.log"
status=0
"$bean" plugin slack --help 2> "$scratch/slack-usage.log" || status=$?
test "$status" -eq 1
grep -q "Usage: bean plugin slack listen" "$scratch/slack-usage.log"
