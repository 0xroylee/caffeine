import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { recordDelivery } from "../../../packages/core/src/performance/collect.ts";
import {
  readSamples,
  saveSample,
  validateSample,
  type Sample,
} from "../../../packages/core/src/performance/store.ts";
const home = process.env.XDG_STATE_HOME,
  opt = process.env.CAFFEINE_PERFORMANCE;
const dirs: string[] = [];
afterEach(() => {
  if (home === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = home;
  if (opt === undefined) delete process.env.CAFFEINE_PERFORMANCE;
  else process.env.CAFFEINE_PERFORMANCE = opt;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-perf-"));
  dirs.push(dir);
  process.env.XDG_STATE_HOME = dir;
  delete process.env.CAFFEINE_PERFORMANCE;
  return join(dir, "caffeine", "performance", "samples.sqlite");
}
const sample: Sample = {
  version: 1,
  id: "id1",
  at: "2026-12-14T00:00:00Z",
  source: "trial",
  runtime: "herdr",
  role: "build",
  model: "model",
  provider: "provider",
  category: "case",
  complexity: "unknown",
  status: "passed",
  retries: 0,
};
test("private immutable records skip malformed rows and discard unknown fields", () => {
  const file = fixture();
  saveSample({ ...sample, secret: "private prompt" } as Sample);
  saveSample({ ...sample, status: "failed" });
  const db = new DatabaseSync(file);
  db.prepare("INSERT INTO samples VALUES (?, ?)").run("bad", "{");
  db.close();
  expect(readSamples()).toEqual([sample]);
  expect(statSync(file).mode & 0o077).toBe(0);
  expect(readFileSync(file, "utf8")).not.toContain("private prompt");
  const again = new DatabaseSync(file);
  expect(again.prepare("SELECT data FROM samples WHERE id = ?").get("bad")?.data).toBe("{");
  again.close();
});
test("delivery identity is hashed, categories differ, replay and opt out are safe", () => {
  const file = fixture();
  const input = {
    identity: "/private/project/prompt",
    runtime: "paseo" as const,
    category: "checkpoint" as const,
    status: "passed" as const,
    retries: 0,
  };
  recordDelivery(input);
  recordDelivery(input);
  recordDelivery({ ...input, category: "run" });
  expect(readSamples()).toHaveLength(2);
  expect(readSamples().every((s) => s.model === "unknown" && s.freshTokens === undefined)).toBe(
    true,
  );
  expect(readFileSync(file, "utf8")).not.toContain("/private/project/prompt");
  process.env.CAFFEINE_PERFORMANCE = "off";
  recordDelivery({ ...input, identity: "another" });
  expect(readSamples()).toEqual([]);
  delete process.env.CAFFEINE_PERFORMANCE;
  expect(readSamples()).toHaveLength(2);
});

test("Paseo records a confirmed failed check with measured build identity and usage", async () => {
  fixture();
  const { resolveBlueprint } = await import("../../../packages/core/src/workflow/blueprint.ts");
  const { initPaseo, advancePaseo, showPaseo } = await import("../../../packages/delivery/src/paseo.ts");
  const edge = (pass: string, fail: string, missing?: string) => [
    { stage: pass, when: "pass" },
    { stage: fail, when: "fail" },
    ...(missing ? [{ stage: missing, when: "missing" }] : []),
  ];
  const stage = (action: string, to: unknown) => ({
    worker:
      action === "review"
        ? "review"
        : ["checks", "deliver"].includes(action)
          ? "coordinator-long"
          : "build",
    prompt: action,
    to,
    "x-caffeine": { action },
  });
  const blueprint = resolveBlueprint(
    {
      worker: "coordinator-long",
      start: { to: "make" },
      stages: {
        make: stage("build", "checks"),
        checks: stage("checks", edge("review", "fix")),
        review: stage("review", edge("deliver", "fix", "review")),
        fix: stage("fix", "checks"),
        deliver: stage("deliver", "end"),
      },
    },
    ["unit"],
    ["coordinator-long", "build", "review"],
  );
  const base = "a".repeat(40),
    tree = "b".repeat(40);
  const settings = {
    baseline_commit: base,
    required_checks: ["unit"],
    blueprint,
    workflow_policy: { recovery: { maxAttempts: 1 } },
  };
  const run = join(dirs[0]!, "run");
  initPaseo(run, settings, ["CP1", "CP2"]);
  advancePaseo(run, settings, {
    stage: "make",
    checkpoint: "CP1",
    round: 1,
    outcome: "pass",
    tree,
    measurement: { model: "model-a", provider: "provider", freshTokens: 50, cacheRead: 20 },
  });
  advancePaseo(run, settings, {
    stage: "checks",
    checkpoint: "CP1",
    round: 1,
    outcome: "fail",
    tree,
    receipts: [
      { required_check: "unit", baseline_commit: base, candidate_tree: tree, status: "FAIL" },
    ],
  });
  showPaseo(run, settings);
  showPaseo(run, settings);
  const rows = readSamples();
  expect(rows).toHaveLength(2);
  expect(rows.find((s) => s.category === "run")).toMatchObject({
    status: "failed",
    firstPass: false,
    defects: 1,
    retries: 0,
    freshTokens: 50,
  });
  expect(() =>
    advancePaseo(run, settings, {
      stage: "fix",
      checkpoint: "CP1",
      round: 1,
      outcome: "pass",
      tree,
    }),
  ).toThrow("Attempt budget exhausted");
  expect(rows.find((s) => s.category === "checkpoint")).toMatchObject({
    runtime: "paseo",
    category: "checkpoint",
    status: "failed",
    model: "model-a",
    provider: "provider",
    retries: 0,
    defects: 1,
    freshTokens: 50,
    cacheRead: 20,
  });
});

test("validation rejects bad counts, case IDs and scores, and preserves suite", () => {
  for (const patch of [
    { retries: -1 },
    { defects: 1.5 },
    { freshTokens: -1 },
    { caseId: "../secret" },
    { caseId: "a/b" },
    { score: 101 },
    { score: -1 },
  ])
    expect(() => validateSample({ ...sample, ...patch })).toThrow();
  expect(validateSample({ ...sample, suite: "smoke", score: 99.5 }).suite).toBe("smoke");
});
test("read of absent store is side effect free and save reports outcome", () => {
  const file = fixture();
  expect(readSamples()).toEqual([]);
  expect(() => statSync(file)).toThrow();
  expect(saveSample(sample)).toBe(true);
  expect(saveSample(sample)).toBe(false);
  process.env.CAFFEINE_PERFORMANCE = "off";
  expect(saveSample({ ...sample, id: "other" })).toBe(false);
});

test("a correction settles one run without duplicating failures or accepting an old replay", () => {
  fixture();
  const input = {
    identity: "single",
    runtime: "paseo" as const,
    category: "run" as const,
    retries: 0,
    status: "failed" as const,
    revision: 1,
  };
  recordDelivery(input);
  recordDelivery({ ...input, status: "passed", retries: 1, revision: 2 });
  recordDelivery(input);
  const all = readSamples();
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ firstPass: false, retries: 1, status: "passed" });
});
