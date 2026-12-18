#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if ! command -v bun >/dev/null 2>&1; then
    if command -v npm >/dev/null 2>&1 && [ -z "${BEAN_BOOTSTRAPPING_BUN:-}" ]; then
        # Reuse the same profile and install flags with npm's temporary Bun.
        export BEAN_BOOTSTRAPPING_BUN=1
        bun_package=$(node -p 'require("./package.json").packageManager')
        exec npm exec --yes --package="$bun_package" -- sh scripts/build-runtime.sh "$@"
    fi
    echo "Building Coffee Bean from source requires Bun or Node.js with npm. The Node release package includes the build." >&2
    exit 1
fi
case ${1:-full} in
    full) bun install --frozen-lockfile; exec bun scripts/build.ts ;;
    core-only) bun install --production --frozen-lockfile; exec bun scripts/build.ts --core-only ;;
    minimal) bun install --production --omit=optional --frozen-lockfile; exec bun scripts/build.ts --minimal ;;
    *) echo "Unknown Coffee Bean build profile." >&2; exit 2 ;;
esac
