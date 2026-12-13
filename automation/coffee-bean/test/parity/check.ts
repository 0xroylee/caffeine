import { main } from "./run.ts";
main(["--check"]);

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
const root = resolve(import.meta.dirname, "../..");
const bun = (process.env.PATH ?? "").split(delimiter).map(p => join(p, "bun")).find(existsSync);
if (!bun) throw new Error("Bun is required for source parity.");
const dir = mkdtempSync(join(tmpdir(), "bench-parity-"));
try {
  const nodeRepo = join(dir, "node", "fixture"), bunRepo = join(dir, "bun", "fixture");
  mkdirSync(nodeRepo, { recursive: true }); mkdirSync(bunRepo, { recursive: true });
  const path = (process.env.PATH ?? "").split(delimiter).filter(p => p && !existsSync(join(p, "bun"))).join(delimiter);
  for (const action of ["check", "init", "init", "check"]) {
    const node = spawnSync(process.execPath, [join(root, "bench/cli.mjs"), action, "--repo", nodeRepo], { encoding: "utf8", env: { ...process.env, PATH: path } });
    const source = spawnSync(bun, [join(root, "src/bench/cli-main.ts"), action, "--repo", bunRepo], { encoding: "utf8", env: { ...process.env, PATH: path } });
    if (node.status !== source.status || node.stdout !== source.stdout || node.stderr !== source.stderr) {
      console.error(`FAIL bench ${action}`, { node: [node.status, node.stdout, node.stderr], bun: [source.status, source.stdout, source.stderr] }); process.exitCode = 1;
    } else console.log(`PASS bench ${action}`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
