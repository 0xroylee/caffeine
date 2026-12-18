#!/bin/sh
# One-command install for Caffeine.
#   curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh
# Pass installer options after `-s --`, for example: ... | sh -s -- codex
# CAFFEINE_HOME picks the checkout directory (default ~/.caffeine).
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

command -v git >/dev/null 2>&1 || fail "git is required. Install it, then run this command again."

if [ -d "$home/.git" ]; then
    say "Updating $home"
    exec "$home/install" --update "$@"
elif [ -e "$home" ]; then
    fail "$home exists but is not a Caffeine checkout. Move it, or set CAFFEINE_HOME to another folder."
fi

say "Downloading Caffeine to $home"
git clone --quiet --branch main "$repo_url" "$home"
say "Linking skills for Claude Code and Codex"
"$home/install" "$@" || fail "Installation failed. Check the output above and rerun $home/install."
cat <<'DONE'

☕ Caffeine is ready.
   1. Open Claude Code or Codex in a project you want to change.
   2. Type  /intake-task  (Claude Code) or  $intake-task  (Codex) and describe the task.
   3. Run  caffeine --help  to see local commands.
DONE
