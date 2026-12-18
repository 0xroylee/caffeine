#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if command -v bun >/dev/null 2>&1; then
    bun install --frozen-lockfile
    exec bun scripts/build.ts
fi

if command -v npm >/dev/null 2>&1; then
    # Source installs can build with npm's temporary Bun binary.
    bun_package=$(node -p 'require("./package.json").packageManager')
    exec npm exec --yes --package="$bun_package" --call='bun install --frozen-lockfile && exec bun scripts/build.ts'
fi

echo "Building Caffeine from source requires Bun or Node.js with npm. The Node release package includes the build." >&2
exit 1
