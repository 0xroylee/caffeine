#!/bin/sh
# One-command install for Coffee Bean.
#   curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean-factory/main/install.sh | sh
# Pass installer options after `-s --`, for example: ... | sh -s -- codex
# COFFEE_BEAN_HOME picks the checkout directory (default ~/.coffee-bean).
set -eu
repo_url=${COFFEE_BEAN_REPO:-https://github.com/0xroylee/coffee-bean-factory.git}
home=${COFFEE_BEAN_HOME:-"$HOME/.coffee-bean"}

say() { printf '\033[1m☕ %s\033[0m\n' "$*"; }
fail() { printf 'coffee-bean: %s\n' "$*" >&2; exit 1; }

command -v git >/dev/null 2>&1 || fail "git is required. Install it, then run this command again."

if [ -d "$home/.git" ]; then
    say "Updating $home"
    exec "$home/install" --update "$@"
elif [ -e "$home" ]; then
    fail "$home exists but is not a Coffee Bean checkout. Move it, or set COFFEE_BEAN_HOME to another folder."
fi

say "Downloading Coffee Bean to $home"
git clone --quiet --branch main "$repo_url" "$home"
say "Linking skills for Claude Code and Codex"
"$home/install" "$@" || fail "Installation failed. Check the output above and rerun $home/install."
cat <<'DONE'

☕ Coffee Bean is ready.
   1. Open Claude Code or Codex in a project you want to change.
   2. Type  /intake-task  (Claude Code) or  $intake-task  (Codex) and describe the task.
   3. Run  bean --help  to see local commands.
DONE
