#!/bin/sh
set -eu
profile=full
if [ "${1:-}" = --minimal ]; then
    profile=minimal
    shift
fi
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
    echo "Usage: sh package-runtime.sh [--minimal] /absolute/path/coffee-bean-node.tar.gz [vX.Y.Z]" >&2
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
git archive "$revision" automation/coffee-bean > "$scratch/build.tar"
tar -xf "$scratch/build.tar" -C "$scratch"
cd "$scratch/automation/coffee-bean"
sh scripts/build-runtime.sh "$profile"
bundles=$(sed '1d; /^profile=/d' .node-runtime)
set --
if [ "$profile" = full ]; then set -- automation/coffee-bean/lark; fi
release="$scratch/coffee-bean"
mkdir "$release"
# Ship installation inputs and runtime resources from the exact revision.
# bench/initial-delivery.mjs reads the dispatch fixture when the benchmark runs.
git -C "$repo" archive "$revision" -- \
    install scripts/bean scripts/install-skills.sh scripts/setup-project.mjs scripts/skill-mono \
    agents skills settings .claude/settings.json README.md CONTRIBUTING.md docs \
    brand/social/readme-hero.svg brand/social/readme-hero-dark.svg \
    brand/mascot/crew/bean.svg brand/mascot/crew/sketch.svg brand/mascot/crew/scout.svg \
    examples/benchmarks/build-runner \
    ':(exclude)examples/benchmarks/build-runner/*.test.mjs' ':(exclude)examples/benchmarks/build-runner/test' \
    automation/coffee-bean/README.md automation/coffee-bean/package.json \
    automation/coffee-bean/skills automation/coffee-bean/issue-template \
    automation/coffee-bean/scorers "$@" \
    automation/coffee-bean/test/fixtures/dispatch-paseo.ts > "$scratch/source.tar"
tar -xf "$scratch/source.tar" -C "$release"
for bundle in $bundles; do
    path="$release/automation/coffee-bean/$bundle"
    mkdir -p "$(dirname "$path")"
    cp "$bundle" "$path"
done
{ printf '%s\n' "$revision"; sed '1d' .node-runtime; } > "$release/automation/coffee-bean/.node-runtime"
node "$repo/scripts/release/archive-docs.mjs" "$release" "$revision"
if [ -n "$version" ]; then
    printf '%s\n' "$version" > "$release/.bean-version"
fi
tar -czf "$output" -C "$scratch" coffee-bean
