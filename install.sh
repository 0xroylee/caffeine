#!/bin/sh
# One-command install for Caffeine.
#   curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh
# Pass installer options after `-s --`, for example: ... | sh -s -- codex
# Use sh -s -- --minimal [codex|claude|all] for the prebuilt minimal release.
# CAFFEINE_HOME picks the installation directory (default ~/.caffeine).
set -eu
repo_url=${CAFFEINE_REPO:-${COFFEE_BEAN_REPO:-https://github.com/0xroylee/caffeine.git}}
home=${CAFFEINE_HOME:-${COFFEE_BEAN_HOME:-"$HOME/.caffeine"}}
# Upgrade in place when the previous installer owns the default checkout.
if [ -z "${CAFFEINE_HOME:-}${COFFEE_BEAN_HOME:-}" ] && [ ! -e "$home" ] &&
    [ "$HOME/.local/bin/bean" -ef "$HOME/.coffee-bean/scripts/bean" ]; then
    home=$HOME/.coffee-bean
fi

say() { printf '\033[1m☕ %s\033[0m\n' "$*"; }
fail() { printf 'caffeine: %s\n' "$*" >&2; exit 1; }

if [ "${1:-}" = --minimal ]; then
    shift
    case "${1:-all}" in codex|claude|all) ;; *) fail "Choose codex, claude or all." ;; esac
    case "${2:-}" in ""|--backup-existing) ;; *) fail "Unknown option: $2" ;; esac
    [ "$#" -le 2 ] || fail "Too many arguments."
    if [ -e "$home" ] || [ -L "$home" ]; then
        fail "$home already exists. Move it aside or set CAFFEINE_HOME to a new directory."
    fi
    node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null ||
        fail "Node.js 24 or later is required for the minimal release."
    name=caffeine-node-minimal.tar.gz
    base=${repo_url%.git}/releases/latest/download
    parent=$(dirname "$home")
    mkdir -p "$parent"
    stage=$(mktemp -d "$parent/.caffeine-install.XXXXXXXX")
    trap 'rm -rf "$stage"' EXIT
    say "Downloading the minimal Caffeine release"
    for file in SHA256SUMS "$name"; do
        curl --proto '=https' -fsSL "$base/$file" -o "$stage/$file" ||
            fail "Could not download $file. Choose a release that includes the minimal archive."
    done
    node - "$stage" "$name" <<'NODE'
const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const [, , dir, name] = process.argv;
const lines = readFileSync(dir + "/SHA256SUMS", "utf8").split("\n").filter(line => line.endsWith("  " + name));
const hash = createHash("sha256").update(readFileSync(dir + "/" + name)).digest("hex");
if (lines.length !== 1 || lines[0] !== hash + "  " + name) {
    console.error("Caffeine minimal archive checksum mismatch. Retry the download.");
    process.exit(1);
}
NODE
    tar -xzf "$stage/$name" -C "$stage"
    manifest="$stage/caffeine/.node-runtime"
    [ "$(sed -n '2p' "$manifest")" = profile=minimal ] || fail "Expected a minimal Caffeine release."
    mv "$stage/caffeine" "$home"
else
    command -v git >/dev/null 2>&1 || fail "git is required. Install it, then run this command again."

    if [ -d "$home/.git" ]; then
        say "Updating $home"
        CAFFEINE_FIRST_INSTALL=0 exec "$home/install" --update "$@"
    elif [ -e "$home" ]; then
        fail "$home exists but is not a Caffeine checkout. Move it, or set CAFFEINE_HOME to another folder."
    fi

    say "Downloading Caffeine to $home"
    git clone --quiet --branch main "$repo_url" "$home"
fi
# The new checkout's install entry checks for prior installations before setup.
say "Linking skills for Claude Code and Codex"
"$home/install" "$@" || fail "Installation failed. Check the output above and rerun $home/install."
cat <<'DONE'

☕ Caffeine is ready.
   1. Open Claude Code or Codex in a project you want to change.
   2. Type  /intake-task  (Claude Code) or  $intake-task  (Codex) and describe the task.
   3. Run  caffeine --help  to see local commands, including runtime setup.
DONE
