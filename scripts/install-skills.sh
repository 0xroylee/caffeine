#!/bin/sh
set -eu
update=false
if [ "${1:-}" = --update ]; then
    update=true
    shift
fi
target=${1:-all}
case "$target" in codex|claude|all) ;; *) echo "Usage: $0 [--update] [codex|claude|all] [--backup-existing]" >&2; exit 2 ;; esac
case "${2:-}" in ""|--backup-existing) ;; *) echo "Unknown option: $2" >&2; exit 2 ;; esac
[ "$#" -le 2 ] || { echo "Too many arguments" >&2; exit 2; }
backup_existing=${2:-}
repo=$(CDPATH='' cd "$(dirname "$0")/.." && pwd -P)
profile=full
profile_manifest=$repo/.node-runtime
# A renamed checkout can inherit the profile, never the old runtime files.
if [ -e "$repo/.git" ] && [ ! -f "$profile_manifest" ]; then
    for previous in caffeine coffee-bean; do
        profile_manifest=$repo/automation/$previous/.node-runtime
        if [ -f "$profile_manifest" ]; then break; fi
    done
fi
if [ -f "$profile_manifest" ]; then
    case $(sed -n '2p' "$profile_manifest") in
        profile=minimal) profile=minimal ;;
        profile=core-only) profile=core-only ;;
        profile=full) ;;
        profile=*) echo "Unknown Caffeine build profile. Rebuild the runtime." >&2; exit 1 ;;
        *) # Legacy source builds listed paths only.
            if grep -qxF workflow/board.mjs "$profile_manifest" && ! grep -qxF lark/cli.mjs "$profile_manifest"; then
                profile=core-only
            fi ;;
    esac
fi
if [ "$update" = true ]; then
    if [ ! -e "$repo/.git" ] && [ -f "$repo/.node-runtime" ]; then
        echo "Update this installation by extracting a newer Caffeine release package and running ./install there." >&2
        exit 1
    fi
    # A calling Git hook can export its own worktree, index and object store.
    repo_env=$(git rev-parse --local-env-vars)
    unset $repo_env
    git -C "$repo" pull --ff-only
    CAFFEINE_FIRST_INSTALL=0 exec "$repo/scripts/install-skills.sh" "$@"
fi
runtime_ready() {
    [ -f "$repo/.node-runtime" ] || return 1
    {
        IFS= read -r built_revision || return 1
        [ "$built_revision" = "$revision" ] || return 1
        while IFS= read -r bundle; do
            [ "$bundle" != "profile=$profile" ] || continue
            [ -f "$repo/$bundle" ] || return 1
        done
    } < "$repo/.node-runtime"
}

# Prebuilt releases omit the source builder but still need a complete runtime.
if [ -f "$repo/scripts/build-runtime.sh" ] || [ -f "$repo/.node-runtime" ] || [ -f "$repo/package.json" ] || [ -f "$repo/.caffeine-version" ]; then
    if [ -e "$repo/.git" ]; then
        revision=$(git -C "$repo" rev-parse HEAD)
    elif [ -f "$repo/.node-runtime" ]; then
        IFS= read -r revision < "$repo/.node-runtime"
    else
        revision=unversioned
    fi
    if ! runtime_ready; then
        if [ ! -f "$repo/scripts/build-runtime.sh" ] || { [ ! -e "$repo/.git" ] && [ "$revision" != unversioned ]; }; then
            echo "The Node runtime is incomplete. Extract the full Caffeine release package." >&2
            exit 1
        fi
        sh "$repo/scripts/build-runtime.sh" "$profile"
    fi
fi

# Saved assignments include absolute paths. Restore only missing references beside
# the previous publisher, without editing an assignment or replacing local files.
old_skills=$repo/automation/caffeine/skills
if [ -e "$repo/.git" ] && [ -f "$old_skills/../.node-runtime" ] &&
    [ -f "$old_skills/intake-task/scripts/open-reviewed-pr.mjs" ] &&
    [ "$(CDPATH='' cd "$old_skills/intake-task" && pwd -P)" = "$old_skills/intake-task" ]; then
    for item in deliver-task intake-task/SKILL.md intake-task/references; do
        dest=$old_skills/$item
        if [ ! -e "$dest" ] && [ ! -L "$dest" ] && [ -e "$repo/skills/$item" ]; then
            case "$item" in
                deliver-task) ln -s "../../../skills/$item" "$dest" ;;
                *) ln -s "../../../../skills/$item" "$dest" ;;
            esac
        fi
    done
fi
conflicts=0

link_entry() {
    source_path=$1
    dest=$2
    if [ -e "$dest" ] || [ -L "$dest" ]; then
        if [ "$dest" -ef "$source_path" ]; then
            echo "Linked: $dest"
        elif [ "$backup_existing" = --backup-existing ]; then
            if [ -z "$backup_dir" ]; then
                backup_dir=$(mktemp -d "$dest_root/caffeine-backup.XXXXXXXX")
                mkdir -p "$backup_dir/skills" "$backup_dir/agents"
            fi
            saved="$backup_dir/${dest#"$dest_root"/}"
            mv "$dest" "$saved"
            echo "Backed up: $dest -> $saved"
            if ! ln -s "$source_path" "$dest"; then
                if [ ! -e "$dest" ] && [ ! -L "$dest" ]; then mv "$saved" "$dest"; fi
                return 1
            fi
            echo "Installed: $dest"
        elif diff -qr "$source_path" "$dest" >/dev/null 2>&1; then
            echo "Existing identical copy (updated separately): $dest"
        else
            echo "Conflict, existing entry preserved: $dest" >&2
            conflicts=1
        fi
    else
        ln -s "$source_path" "$dest"
        echo "Installed: $dest"
    fi
}

for host in codex claude; do
    [ "$target" = all ] || [ "$target" = "$host" ] || continue
    backup_dir=
    case "$host" in
        codex) dest_root=${CODEX_HOME:-"$HOME/.codex"} ;;
        claude) dest_root=${CLAUDE_CONFIG_DIR:-"$HOME/.claude"} ;;
    esac
    mkdir -p "$dest_root/skills" "$dest_root/agents"
    retired_skill=pr-review-with-screenshots
    retired_link=$dest_root/skills/$retired_skill
    if [ ! -e "$repo/skills/$retired_skill" ] && [ -L "$retired_link" ] &&
        [ "$(readlink "$retired_link")" = "$repo/skills/$retired_skill" ]; then
        rm "$retired_link"
        echo "Removed retired skill link: $retired_link"
    fi
    for src in "$repo"/skills/*; do
        [ -f "$src/SKILL.md" ] && link_entry "$src" "$dest_root/skills/${src##*/}"
    done
    for src in "$repo/agents/$host/"*; do
        [ -f "$src" ] && link_entry "$src" "$dest_root/agents/${src##*/}"
    done
done

bin_dir=$HOME/.local/bin
launcher=$bin_dir/caffeine
source_launcher=$repo/scripts/caffeine
existing=$(command -v caffeine || :)
if [ -n "$existing" ] && [ ! "$existing" -ef "$source_launcher" ]; then
    echo "Conflict, existing caffeine command preserved: $existing" >&2
    conflicts=1
elif [ -e "$launcher" ] || [ -L "$launcher" ]; then
    if [ ! "$launcher" -ef "$source_launcher" ]; then
        echo "Conflict, existing entry preserved: $launcher" >&2
        conflicts=1
    fi
else
    mkdir -p "$bin_dir"
    ln -s "$source_launcher" "$launcher"
    echo "Installed: $launcher"
fi
# Point a pre-rename skill-mono link at the deprecation shim's new target.
legacy=$bin_dir/skill-mono
if [ -L "$legacy" ] && [ ! -e "$legacy" ] && [ "$(readlink "$legacy")" = "$repo/scripts/skill-mono" ]; then
    rm "$legacy"
    echo "Removed stale launcher: $legacy"
fi
if [ "$launcher" -ef "$source_launcher" ] && ! command -v caffeine >/dev/null 2>&1; then
    echo 'To use caffeine in this shell, run: export PATH="$HOME/.local/bin:$PATH"'
fi
# Older updaters re-exec this script without --update or the first-install mark.
if [ "${CAFFEINE_FIRST_INSTALL:-0}" = 1 ] && [ "$conflicts" -eq 0 ] &&
    [ -f "$repo/runtime/workers/runtime.mjs" ]; then
    if [ -t 1 ] && [ -z "${CI+x}" ] && { true </dev/tty; } 2>/dev/null; then
        "$source_launcher" runtime link --install-setup </dev/tty || :
    else
        "$source_launcher" runtime link --install-setup </dev/null || :
    fi
fi
exit "$conflicts"
