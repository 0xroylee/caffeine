#!/bin/sh
# One-command install for Coffee Bean.
#   curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean-factory/main/install.sh | sh
# Pass installer options after `-s --`, for example: ... | sh -s -- codex
# Use sh -s -- --minimal [codex|claude|all] for the prebuilt minimal release.
# COFFEE_BEAN_HOME picks the installation directory (default ~/.coffee-bean).
set -eu
repo_url=${COFFEE_BEAN_REPO:-https://github.com/0xroylee/coffee-bean-factory.git}
home=${COFFEE_BEAN_HOME:-"$HOME/.coffee-bean"}

say() { printf '\033[1m☕ %s\033[0m\n' "$*"; }
fail() { printf 'coffee-bean: %s\n' "$*" >&2; exit 1; }

if [ "${1:-}" = --minimal ]; then
    shift
    case "${1:-all}" in codex|claude|all) ;; *) fail "Choose codex, claude or all." ;; esac
    case "${2:-}" in ""|--backup-existing) ;; *) fail "Unknown option: $2" ;; esac
    [ "$#" -le 2 ] || fail "Too many arguments."
    if [ -e "$home" ] || [ -L "$home" ]; then
        fail "$home already exists. Move it aside or set COFFEE_BEAN_HOME to a new directory."
    fi
    node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null ||
        fail "Node.js 24 or later is required for the minimal release."
    name=coffee-bean-node-minimal.tar.gz
    base=${repo_url%.git}/releases/latest/download
    parent=$(dirname "$home")
    mkdir -p "$parent"
    stage=$(mktemp -d "$parent/.coffee-bean-install.XXXXXXXX")
    trap 'rm -rf "$stage"' EXIT
    say "Downloading the minimal Coffee Bean release"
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
    console.error("Coffee Bean minimal archive checksum mismatch. Retry the download.");
    process.exit(1);
}
NODE
    tar -xzf "$stage/$name" -C "$stage"
    manifest="$stage/coffee-bean/automation/coffee-bean/.node-runtime"
    [ "$(sed -n '2p' "$manifest")" = profile=minimal ] || fail "Expected a minimal Coffee Bean release."
    mv "$stage/coffee-bean" "$home"
else
    command -v git >/dev/null 2>&1 || fail "git is required. Install it, then run this command again."

    if [ -d "$home/.git" ]; then
        say "Updating $home"
        exec "$home/install" --update "$@"
    elif [ -e "$home" ]; then
        fail "$home exists but is not a Coffee Bean checkout. Move it, or set COFFEE_BEAN_HOME to another folder."
    fi

    say "Downloading Coffee Bean to $home"
    git clone --quiet --branch main "$repo_url" "$home"
fi
say "Linking skills for Claude Code and Codex"
"$home/install" "$@" || fail "Installation failed. Check the output above and rerun $home/install."
cat <<'DONE'

☕ Coffee Bean is ready.
   1. Open Claude Code or Codex in a project you want to change.
   2. Type  /intake-task  (Claude Code) or  $intake-task  (Codex) and describe the task.
   3. Run  bean --help  to see local commands.
DONE
