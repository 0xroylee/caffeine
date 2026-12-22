#!/bin/sh
set -eu
profile=full
if [ "${1:-}" = --minimal ]; then
    profile=minimal
    shift
fi
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
    echo "Usage: sh package-runtime.sh [--minimal] /absolute/path/caffeine-node.tar.gz [vX.Y.Z]" >&2
    exit 2
fi
case "$1" in
    /*) output=$1 ;;
    *) echo "Use an absolute archive path." >&2; exit 2 ;;
esac
pkg=$(CDPATH='' cd "$(dirname "$0")/.." && pwd -P)
repo=$(git -C "$pkg" rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse HEAD)
if ! git -C "$repo" diff --quiet "$revision" --; then
    echo "Build the release package from a clean revision." >&2
    exit 1
fi

cd "$repo"
version=${2:-}
if [ "$#" -eq 2 ]; then
    node --input-type=module -e '
        import { versionPattern } from "./scripts/release/controller.mjs";
        if (!versionPattern.test(process.argv[1])) throw Error("Invalid version");
    ' -- "$2"
fi
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
# Build each profile from the pinned source, leaving the local profile untouched.
git archive "$revision" > "$scratch/build.tar"
tar -xf "$scratch/build.tar" -C "$scratch"
cd "$scratch"
sh scripts/build-runtime.sh "$profile"
bundles=$(sed '1d; /^profile=/d' .node-runtime)
set --
# Minimal builds link contributor guides to this revision via archive-docs.mjs.
if [ "$profile" = full ]; then
    set -- runtime/lark CONTRIBUTING.md
else
    set -- ':(exclude)docs/plugin-contract.md'
fi
release="$scratch/caffeine"
mkdir "$release"
# Ship installation inputs and runtime resources from the exact revision.
# Developer-only trial and planning notes and Caffeine's own incident log stay out; archive-docs.mjs links them to GitHub instead.
# bench/initial-delivery.mjs reads the dispatch fixture when the benchmark runs.
git -C "$repo" archive "$revision" -- \
    install scripts/caffeine scripts/bean scripts/install-skills.sh scripts/setup-project.mjs scripts/skill-mono \
    agents skills settings .claude/settings.json README.md docs blueprints workers warp-factory-component-exports.yaml \
    brand/logo/lockup.svg brand/logo/lockup-dark.svg \
    brand/social/core-workflow*.svg brand/social/delivery-loop*.svg brand/social/benchmark-upgrade-loop*.svg \
    examples/benchmarks/build-runner \
    ':(exclude)examples/benchmarks/build-runner/*.test.mjs' ':(exclude)examples/benchmarks/build-runner/test' \
    ':(exclude)docs/planning-trial.md' ':(exclude)docs/bug-faq.md' ':(exclude)docs/runtime-neutral-plan.md' ':(exclude)docs/runtime-cli-comparison.md' \
    apps/cli/README.md package.json \
    issue-template \
    ':(exclude)docs/feature-map.md' \
    scorers "$@" \
    tests/runtime/fixtures/dispatch-paseo.ts > "$scratch/source.tar"
tar -xf "$scratch/source.tar" -C "$release"
# Copy all generated files in one archive so shared chunks retain their hard links.
printf '%s\n' "$bundles" | tar -cf "$scratch/bundles.tar" -T -
tar -xf "$scratch/bundles.tar" -C "$release"
{ printf '%s\n' "$revision"; sed '1d' .node-runtime; } > "$release/.node-runtime"
node "$repo/scripts/release/archive-docs.mjs" "$release" "$revision"
if [ -n "$version" ]; then
    printf '%s\n' "$version" > "$release/.caffeine-version"
fi
tar -cf "$scratch/runtime.tar" -C "$scratch" caffeine
gzip -n -9 -c "$scratch/runtime.tar" > "$output"
