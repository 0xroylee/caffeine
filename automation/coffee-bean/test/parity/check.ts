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

const scoreDir = mkdtempSync(join(tmpdir(), "score-parity-"));
try {
  const { chmodSync, readFileSync, writeFileSync } = await import("node:fs");
  const fakeBin = join(scoreDir, "bin"); mkdirSync(fakeBin);
  const path = (process.env.PATH ?? "").split(delimiter).filter(p => p && !existsSync(join(p, "bun"))).join(delimiter);
  for (const name of ["gh", "claude"]) {
    const script = join(root, `test/parity/fake-score-${name}.ts`);
    const file = join(fakeBin, name);
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`); chmodSync(file, 0o755);
  }
  for (const [mode, args] of [["grade", ["--pr", "17"]], ["no-brief", ["--pr", "18"]], ["judge-fail", ["--pr", "19"]], ["usage", ["--pr", "abc"]], ["report", ["report"]]] as const) {
    const results = [];
    for (const runtime of ["node", "bun"] as const) {
      const fixture = join(scoreDir, runtime, "repo"), state = join(scoreDir, runtime, "state"), log = join(scoreDir, runtime, "log");
      mkdirSync(fixture, { recursive: true });
      const env = { ...process.env, PATH: `${fakeBin}${delimiter}${path}`, XDG_STATE_HOME: state, FAKE_SCORE_LOG: log, FAKE_SCORE_MODE: mode };
      const command = runtime === "node" ? process.execPath : bun;
      const entry = runtime === "node" ? join(root, "score/cli.mjs") : join(root, "src/score/cli-main.ts");
      results.push(spawnSync(command, [entry, ...args, "--repo", fixture], { encoding: "utf8", env }));
      if (existsSync(log) && readFileSync(log, "utf8").includes("WRITE")) throw new Error("score made a GitHub write");
    }
    const [node, source] = results;
    if (node!.status !== source!.status || node!.stdout !== source!.stdout || node!.stderr !== source!.stderr) {
      console.error(`FAIL score ${mode}`, { node: [node!.status, node!.stdout, node!.stderr], bun: [source!.status, source!.stdout, source!.stderr] }); process.exitCode = 1;
    } else console.log(`PASS score ${mode}`);
  }
} finally { rmSync(scoreDir, { recursive: true, force: true }); }
