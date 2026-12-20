import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeName } from "@caffeine/core/shared/runtime-selection";

export function runtimeTools(dir: string, installed: readonly RuntimeName[]) {
  mkdirSync(dir, { recursive: true });
  for (const name of ["paseo", "herdr", "orca"] as const) {
    const version = installed.includes(name) ? `printf '%s\n' '${name} 1.0'\n` : "exit 1\n";
    writeFileSync(join(dir, name), '#!/bin/sh\n[ "$1" = --version ] || exit 1\n' + version, { mode: 0o755 });
  }
}
