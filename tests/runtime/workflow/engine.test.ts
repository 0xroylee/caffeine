import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { resolveBlueprint } from "@caffeine/core/workflow/blueprint";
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
} from "@caffeine/core/workflow/engine";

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
function make(runtime: "paseo" | "herdr" | "orca", maxAttempts = 5) {
  return createWorkflow({
    blueprint,
    runtime,
    target: runtime === "paseo" ? "pr" : "local",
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
  expect(replay(make("orca")).history).toEqual(replay(make("herdr")).history);
  expect(a.history).toEqual([]);
});
test("corrupt snapshots, capability mismatches, stale approvals and removed safeguards fail closed", () => {
  const f = make("herdr");
  for (const runtime of ["herdr", "orca"] as const)
    expect(createWorkflow({ ...f, runtime, target: "pr" }).target).toBe("pr");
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
        join(import.meta.dirname, "../../../scripts/caffeine"),
        ["board", "--run", run, "--view", "blueprint", "--snapshot"],
        { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
      );
    expect(readWorkflow(run)).toBeUndefined();
    const active = step(step(step(make("herdr"), "pass"), "pass", one), "pass", one);
    saveWorkflow(run, active);
    expect(readWorkflow(run)).toEqual(active);
    expect(snapshot()).toContain("● Greeting QA");
    expect(snapshot()).toContain("herdr → local");
    let capped = createWorkflow({ ...make("paseo"), policy: { recovery: { maxReviewRounds: 1 } } });
    capped = step(capped, "pass");
    for (const result of ["pass", "pass", "pass", "missing"] as const)
      capped = step(capped, result, one);
    saveWorkflow(run, capped);
    expect(snapshot()).toContain("Review rounds remaining 1");
    saveWorkflow(run, step(capped, "fail", one));
    const stopped = snapshot();
    expect(stopped).toContain("Review round limit reached");
    expect(stopped).toContain("Round 1 · Blocked");
    saveWorkflow(run, replay(make("paseo")));
    expect(snapshot()).toContain("Completed");
    writeFileSync(join(run, "workflow.json"), "{");
    expect(snapshot()).toContain("Progress unavailable");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

for (const runtime of ["paseo", "herdr", "orca"] as const) {
  test(`${runtime} preserves a separate review cap across failed QA, evidence recovery and restart`, () => {
    let flow = createWorkflow({
      ...make(runtime),
      policy: { recovery: { maxAttempts: 7, maxReviewRounds: 1 } },
    });
    const send = (outcome: "pass" | "missing" | "fail", tree?: string) => {
      flow = step(flow, outcome, tree);
    };
    send("pass");
    send("pass", one);
    send("pass", one);
    send("fail", one);
    expect(recovery(flow).reviewRoundsRemaining).toBe(1);
    send("pass", two);
    send("pass", two);
    send("pass", two);
    send("missing", two);
    expect(recovery(flow).reviewRoundsRemaining).toBe(1);
    const last = flow;
    send("fail", two);
    expect(recovery(flow)).toMatchObject({ remaining: 5, reviewRoundsRemaining: 0 });
    const restored = JSON.parse(JSON.stringify(flow));
    validateWorkflow(restored);
    expect(() => step(restored, "pass", two)).toThrow(/Review round limit/);
    expect(restored.tree).toBe(two);
    const progressed = step(last, "pass", two);
    expect(progressed.index).toBe(1);
    expect(recovery(progressed).reviewRoundsRemaining).toBe(1);
  });
}

test.each([
  ["paseo", "controller", "fix"],
  ["paseo", undefined, "refused"],
  ["herdr", undefined, "fix"],
  ["orca", undefined, "fix"],
] as const)("rejected-tree fix uses %s coordination %s across replay", (runtime, coordination, action) => {
  let flow = createWorkflow({
    blueprint, runtime, target: "local", checkpoints: ["CP1"], requiredChecks: ["unit", "greeting"],
    ...(coordination ? { coordination } : {}),
  });
  flow = step(flow, "pass");
  for (let i = 0; i < 3; i++) flow = step(flow, "pass", one);
  flow = step(flow, "fail", one);
  expect(current(flow).action).toBe("fix");
  if (action === "refused") {
    // The legacy journal rejects a failed fix outcome rather than consuming it.
    expect(() => step(flow, "fail", one)).toThrow(/Invalid outcome/);
  } else {
    flow = step(flow, "fail", one);
    expect(current(flow).action).toBe("fix");
    validateWorkflow(JSON.parse(JSON.stringify(flow)));
    expect(flow.history.at(-1)).toMatchObject({ tree: one, outcome: "fail" });
  }
});
