import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { packageRoot } from "../shared/paths.ts";

const root = packageRoot(import.meta.url);
const cli = join(root, "skills/intake-task/scripts/dispatch-once.mjs");
const mock = readFileSync(join(root, "tests/runtime/fixtures/dispatch-paseo.ts"), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "caffeine-delivery-bench-"));
const rounds = 20;
type Sample = {
  round: number;
  runtime: string;
  scenario: string;
  durations: Record<string, number>;
};
const samples: Sample[] = [];
const versions = Object.fromEntries(
  ["node", "bun"].map((runtime) => [
    runtime,
    execFileSync(runtime, ["--version"], { encoding: "utf8" }).trim(),
  ]),
);

function trial(runtime: string, round: number, lost: boolean) {
  const dir = mkdtempSync(join(scratch, "trial-"));
  const path = join(dir, "brief.md");
  writeFileSync(path, "Correct a one-word typo in the fixture README.\n");
  const args = [
    cli,
    "--repo",
    "fixture/product",
    "--issue",
    "17",
    "--revision",
    "v1",
    "--route",
    "implementation-to-pr",
    "--workspace",
    "fixture-workspace",
    "--model",
    "fixture-coordinator",
    "--effort",
    "high",
    "--state",
    join(dir, "state"),
    "--wait-ms",
    "0",
  ];
  const env = {
    ...process.env,
    MOCK_DISPATCH_DIR: dir,
    PATH: join(scratch, "bin") + delimiter + process.env.PATH,
  };
  const durations: Record<string, number> = {};
  function step(stage: string, outcome: string, extra: string[] = [], expected = 0) {
    const start = performance.now();
    const result = spawnSync(runtime, [...args, ...extra], {
      env: { ...env, MOCK_OUTCOME: outcome },
      encoding: "utf8",
      timeout: 15000,
    });
    durations[stage] = performance.now() - start;
    assert.equal(result.status, expected, result.stderr);
    return JSON.parse(result.stdout);
  }
  const owner = step("setup", "normal");
  assert.equal(owner.action, "verify-and-handoff");
  delete durations.setup;
  const sent = step(
    lost ? "lostPending" : "firstDelivery",
    lost ? "lost-hidden" : "normal",
    ["--assignment", path, "--verified-run", owner.runId],
    lost ? 2 : 0,
  );
  assert.equal(sent.delivery, lost ? "pending" : "received");
  const receipt = lost ? step("recoverFromActivity", "normal") : sent;
  assert.equal(receipt.delivery, "received");
  assert.equal(receipt.runId, owner.runId);
  const cached = step("cachedReplay", "unavailable");
  assert.deepEqual(cached, receipt);
  const lines = (name: string) => readFileSync(join(dir, name), "utf8").trim().split("\n");
  assert.deepEqual(lines("launches"), [owner.runId]);
  assert.deepEqual(lines("sends"), [owner.runId]);
  assert.equal(lines("activity-read").length, lost ? 2 : 1);
  const messages = lines(owner.runId + ".messages").map((line) => JSON.parse(line));
  assert.equal(messages.length, 1);
  assert.equal(receipt.messageId, messages[0].messageId);
  if (round >= 0) {
    samples.push({ round: round + 1, runtime, scenario: lost ? "lost" : "normal", durations });
  }
}

try {
  mkdirSync(join(scratch, "bin"));
  writeFileSync(join(scratch, "bin", "paseo.ts"), mock, { mode: 0o700 });
  symlinkSync("paseo.ts", join(scratch, "bin", "paseo"));
  for (let i = -2; i < rounds; i++) {
    for (const runtime of i % 2 ? ["bun", "node"] : ["node", "bun"]) {
      for (const lost of i % 2 ? [true, false] : [false, true]) trial(runtime, i, lost);
    }
  }
  const summary: Record<
    string,
    Record<string, { n: number; medianMs: number; p95Ms: number }>
  > = {};
  for (const runtime of Object.keys(versions)) {
    const stages: Record<string, { n: number; medianMs: number; p95Ms: number }> = {};
    summary[runtime] = stages;
    for (const stage of ["firstDelivery", "lostPending", "recoverFromActivity", "cachedReplay"]) {
      const values = samples
        .filter((sample) => sample.runtime === runtime)
        .map((sample) => sample.durations[stage])
        .filter((value): value is number => value !== undefined)
        .sort((a, b) => a - b);
      const n = values.length;
      const median = (values[Math.floor((n - 1) / 2)]! + values[Math.floor(n / 2)]!) / 2;
      stages[stage] = {
        n,
        medianMs: +median.toFixed(1),
        p95Ms: +values[Math.ceil(n * 0.95) - 1]!.toFixed(1),
      };
    }
  }
  console.log(
    JSON.stringify(
      { versions, rounds, warmupRounds: 2, trials: samples.length, summary, samples },
      null,
      2,
    ),
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
