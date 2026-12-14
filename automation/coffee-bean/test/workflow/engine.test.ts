import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { resolveBlueprint } from "../../src/workflow/blueprint.ts";
import {
  createWorkflow,
  current,
  readWorkflow,
  recovery,
  saveWorkflow,
  stageChecks,
  step,
  validateWorkflow,
  type Workflow,
} from "../../src/workflow/engine.ts";

const raw = parse(
  readFileSync(join(import.meta.dirname, "../workers/qa-factory.yaml"), "utf8"),
).blueprint;
const blueprint = resolveBlueprint(
  raw,
  ["greeting"],
  ["coordinator-long", "build", "review", "plan"],
);
const one = "a".repeat(40),
  two = "b".repeat(40);
function make(runtime: "paseo" | "herdr", maxAttempts = 5) {
  return createWorkflow({
    blueprint,
    runtime,
    target: runtime === "herdr" ? "local" : "pr",
    checkpoints: ["CP1", "CP2"],
    requiredChecks: ["unit", "greeting"],
    policy: { recovery: { maxAttempts } },
  });
}
function replay(f: Workflow) {
  f = step(f, "pass");
  f = step(f, "pass", one);
  expect(stageChecks(f)).toEqual(["unit"]);
  f = step(f, "pass", one);
  expect(stageChecks(f)).toEqual(["greeting"]);
  f = step(f, "fail", one);
  expect(current(f).action).toBe("fix");
  expect(f.round).toBe(1);
  f = step(f, "pass", two);
  expect(() => step(f, "pass", one)).toThrow(/frozen/);
  f = step(step(f, "pass", two), "pass", two);
  expect(current(f).action).toBe("review");
  f = step(f, "missing", two);
  expect(f.round).toBe(1);
  f = step(f, "fail", two);
  expect(f.round).toBe(2);
  expect(recovery(f).investigate).toBe(true);
  for (let i = 0; i < 4; i++) f = step(f, "pass", two);
  expect(f.index).toBe(1);
  expect(f.round).toBe(1);
  expect(f.tree).toBeUndefined();
  for (let i = 0; i < 5; i++) f = step(f, "pass", one);
  expect(f.stage).toBe("end");
  expect(() => step(f, "pass", one)).toThrow(/ended/);
  validateWorkflow(JSON.parse(JSON.stringify(f)));
  return f;
}
test("the same custom graph, correction, re-review and checkpoint trace across runtimes", () => {
  const a = make("herdr"),
    b = make("paseo");
  expect(replay(a).history).toEqual(replay(b).history);
  expect(a.history).toEqual([]);
});
test("corrupt snapshots, capability mismatches, stale approvals and removed safeguards fail closed", () => {
  const f = make("herdr");
  expect(() => createWorkflow({ ...f, target: "pr" })).toThrow(/Paseo/);
  expect(() => createWorkflow({ ...f, policy: { delivery: { target: "pr" } } })).toThrow(/target/);
  expect(() => validateWorkflow({ ...f, stage: "end" })).toThrow(/disagree/);
  const result = replay(f);
  result.history.splice(1, 1);
  expect(() => validateWorkflow(result)).toThrow();
  f.blueprint.stages.inspect!.next.pass = "end";
  expect(() => step(f, "pass")).toThrow();
});
test("repeated checks trigger investigation, exhaust the pinned budget and survive reload", () => {
  let flow = step(step(make("herdr", 3), "pass"), "pass", one);
  for (let i = 0; i < 3; i++) {
    flow = step(flow, "fail", one);
    if (i < 2) flow = step(flow, "pass", one);
  }
  expect(recovery(flow)).toEqual({ remaining: 0, failures: 3, investigate: true });
  expect(flow.round).toBe(1);
  expect(() => step(JSON.parse(JSON.stringify(flow)), "pass", one)).toThrow(/exhausted/);
});
test("installed board reads saved runtime stages and detects damaged state", () => {
  const run = mkdtempSync(join(tmpdir(), "workflow-view-"));
  try {
    const snapshot = () =>
      execFileSync(
        join(import.meta.dirname, "../../../../scripts/bean"),
        ["board", "--run", run, "--view", "blueprint", "--snapshot"],
        { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
      );
    expect(readWorkflow(run)).toBeUndefined();
    const active = step(step(step(make("herdr"), "pass"), "pass", one), "pass", one);
    saveWorkflow(run, active);
    expect(readWorkflow(run)).toEqual(active);
    expect(snapshot()).toContain("● Greeting QA");
    expect(snapshot()).toContain("herdr → local");
    saveWorkflow(run, replay(make("paseo")));
    expect(snapshot()).toContain("Completed");
    writeFileSync(join(run, "workflow.json"), "{");
    expect(snapshot()).toContain("Progress unavailable");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});
