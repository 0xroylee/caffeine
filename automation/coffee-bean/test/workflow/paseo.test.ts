import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRoutes } from "../../src/routes/resolve.ts";
import { appendEvents } from "../../src/routes/pick.ts";
import { resolveBlueprint } from "../../src/workflow/blueprint.ts";
import {
  advancePaseo,
  initPaseo,
  managedMarker,
  showPaseo,
  validatePaseoPublication,
  type Decision,
} from "../../src/workflow/paseo.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const base = "a".repeat(40),
  tree = "b".repeat(40),
  nextTree = "c".repeat(40);
const edge = (pass: string, fail?: string, missing?: string) => [
  { stage: pass, when: "pass" },
  ...(fail ? [{ stage: fail, when: "fail" }] : []),
  ...(missing ? [{ stage: missing, when: "missing" }] : []),
];
const stage = (action: string, to: unknown, check?: string) => ({
  worker:
    action === "review"
      ? "review"
      : ["checks", "qa", "deliver"].includes(action)
        ? "coordinator-long"
        : "build",
  prompt: "custom " + action,
  to,
  "x-coffee-bean": { action, ...(check ? { check } : {}) },
});
const blueprint = resolveBlueprint(
  {
    worker: "coordinator-long",
    start: { to: "make" },
    stages: {
      make: stage("build", "checks"),
      checks: stage("checks", edge("qa", "fix")),
      qa: stage("qa", edge("review", "fix"), "qa-id"),
      review: stage("review", edge("deliver", "fix", "review")),
      fix: stage("fix", "checks"),
      deliver: stage("deliver", "end"),
    },
  },
  ["unit", "qa-id"],
  ["coordinator-long", "build", "review"],
);
const settings = {
  baseline_commit: base,
  required_checks: ["unit", "qa-id"],
  review_scopes: [],
  blueprint,
};
const receipts = (candidate_tree: string, status = "PASS") =>
  ["unit", "qa-id"].map((required_check) => ({
    required_check,
    baseline_commit: base,
    candidate_tree,
    status,
  }));
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bean-paseo-flow-"));
  dirs.push(dir);
  const run = join(dir, "run"),
    pin = join(dir, "required-checks.json");
  writeFileSync(pin, JSON.stringify(settings));
  const marker = () => writeFileSync(join(dir, managedMarker), JSON.stringify({ version: 1, run }));
  const send = (outcome: Decision["outcome"], data: Partial<Decision> = {}) => {
    const { flow } = showPaseo(run, settings);
    return advancePaseo(run, settings, {
      stage: flow.stage,
      checkpoint: flow.checkpoints[flow.index]!,
      round: flow.round,
      outcome,
      ...data,
    });
  };
  return { dir, run, pin, marker, send };
}
function review(checkpoint: string, round: number, candidate: string, verdict = "PASS") {
  const attempt = `${checkpoint}-${round}`;
  const plan = {
    checkpoint,
    round,
    baseline_commit: base,
    tree: candidate,
    implementerRunId: "builder",
    assignments: [
      {
        reviewerRunId: "reviewer",
        attempt,
        mode: "required",
        scopes: [{ id: "correctness", focus: "all" }],
      },
    ],
  };
  const report = [
    `Review-assignment: ${checkpoint} ${round} reviewer required`,
    `Review-attempt: ${attempt}`,
    "Review-scopes: correctness",
    `Reviewed-tree: ${candidate}`,
    `VERDICT: ${verdict}`,
  ].join("\n");
  return { reviewPlan: plan, review: JSON.stringify({ [attempt]: report }) };
}
test("custom stages consume actual evidence across checkpoints and enforce publication", () => {
  const f = fixture();
  f.marker();
  expect(() => validatePaseoPublication(f.pin, tree)).toThrow();
  initPaseo(f.run, settings, ["CP1", "CP2"]);
  expect(showPaseo(f.run, settings).stage?.prompt).toBe("custom build");
  expect(showPaseo(f.run, settings).checks).toEqual([]);
  expect(() => initPaseo(f.run, settings, ["CP1"])).toThrow();
  f.send("pass", { tree });
  expect(showPaseo(f.run, settings).checks).toEqual(["unit"]);
  expect(() => f.send("pass", { tree, receipts: [] })).toThrow();
  f.send("pass", { tree, receipts: receipts(tree) });
  expect(() => f.send("pass", { tree, receipts: receipts(nextTree) })).toThrow();
  f.send("pass", { tree, receipts: receipts(tree) });
  expect(() =>
    f.send("pass", { tree, receipts: receipts(tree), ...review("CP2", 1, tree) }),
  ).toThrow();
  f.send("missing", {
    tree,
    receipts: receipts(tree),
    ...review("CP1", 1, tree, "INSUFFICIENT_EVIDENCE"),
  });
  expect(showPaseo(f.run, settings).flow.round).toBe(1);
  f.send("pass", { tree, receipts: receipts(tree), ...review("CP1", 1, tree) });
  expect(
    JSON.parse(readFileSync(join(f.run, "paseo-state.json"), "utf8")).decisions.at(-1).review,
  ).toContain("VERDICT: PASS");
  expect(showPaseo(f.run, settings).flow.checkpoints[showPaseo(f.run, settings).flow.index]).toBe(
    "CP2",
  );
  expect(() => validatePaseoPublication(f.pin, tree)).toThrow();
  f.send("pass", { tree: nextTree });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree) });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree) });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree), ...review("CP2", 1, nextTree) });
  expect(() => validatePaseoPublication(f.pin, tree)).toThrow();
  expect(() =>
    validatePaseoPublication(f.pin, nextTree, {
      receipts: receipts(nextTree),
      ...review("CP2", 1, nextTree),
    }),
  ).not.toThrow();
  expect(JSON.parse(readFileSync(join(f.run, "workflow.json"), "utf8")).stage).toBe("deliver");
  f.send("pass", { tree: nextTree });
  expect(() =>
    validatePaseoPublication(f.pin, nextTree, {
      receipts: receipts(nextTree),
      ...review("CP2", 1, nextTree),
    }),
  ).not.toThrow();
});
test("failed checks and review keep checkpoint, with review round advancing only after review failure", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  f.send("fail", { tree, receipts: receipts(tree, "FAIL") });
  expect(showPaseo(f.run, settings).flow.round).toBe(1);
  f.send("pass", { tree: nextTree });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree) });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree) });
  f.send("fail", {
    tree: nextTree,
    receipts: receipts(nextTree),
    ...review("CP1", 1, nextTree, "NEEDS_CHANGES"),
  });
  expect(showPaseo(f.run, settings).flow.round).toBe(2);
  expect(showPaseo(f.run, settings).stage?.action).toBe("fix");
});
test("legacy pin needs no workflow and marker blocks a missing or mismatched state", () => {
  const f = fixture();
  expect(() => validatePaseoPublication(f.pin, tree)).toThrow(/blueprint/);
  writeFileSync(f.pin, JSON.stringify({ baseline_commit: base, required_checks: ["unit"] }));
  expect(() => validatePaseoPublication(f.pin, tree)).not.toThrow();
  writeFileSync(f.pin, JSON.stringify(settings));
  f.marker();
  expect(() => validatePaseoPublication(f.pin, tree)).toThrow();
  initPaseo(f.run, settings, ["CP1"]);
  writeFileSync(f.pin, JSON.stringify({ ...settings, required_checks: [] }));
  expect(() => validatePaseoPublication(f.pin, tree)).toThrow();
});

test("resuming a pre-guidance planning turn keeps the original assignment", () => {
  const f = fixture();
  const pin = { baseline_commit: base, required_checks: ["unit"] };
  const original = initPaseo(f.run, pin, ["CP1"]);
  const path = join(f.run, "paseo-state.json");
  const legacy = JSON.parse(readFileSync(path, "utf8"));
  delete legacy.planningVersion;
  writeFileSync(path, JSON.stringify(legacy));
  initPaseo(f.run, pin, ["CP1"]);
  const restored = showPaseo(f.run, pin);
  expect(restored).not.toHaveProperty("planningGuidance");
  expect(restored.stage).toEqual(original.blueprint.stages.plan!);
});

test("planning guidance accompanies the pinned prompt only during planning", () => {
  const f = fixture();
  const pin = { baseline_commit: base, required_checks: ["unit"] };
  const flow = initPaseo(f.run, pin, ["CP1"]);
  const current = showPaseo(f.run, pin);
  expect(current.planningGuidance).toContain("compare two viable approaches");
  expect(current.planningGuidance).toContain("denied writes");
  expect(current.stage?.prompt).toBe(flow.blueprint.stages.plan!.prompt);
  expect(showPaseo(f.run, pin).planningGuidance).toBe(current.planningGuidance);
  advancePaseo(f.run, pin, { stage: "plan", checkpoint: "CP1", round: 1, outcome: "pass" });
  expect(showPaseo(f.run, pin)).not.toHaveProperty("planningGuidance");
});

test("coordinator CLI persists a real stage decision and resumes", () => {
  const f = fixture();
  const entry = fileURLToPath(new URL("../../src/workflow/paseo-main.ts", import.meta.url));
  const checkpoints = join(f.dir, "checkpoints.json"),
    decision = join(f.dir, "decision.json");
  writeFileSync(checkpoints, JSON.stringify(["CP1"]));
  const invoke = (...args: string[]) =>
    spawnSync(process.execPath, [entry, ...args, "--run", f.run, "--settings", f.pin], {
      encoding: "utf8",
    });
  expect(invoke("init", "--checkpoints", checkpoints).status).toBe(0);
  const before = JSON.parse(invoke("current").stdout);
  expect(before.stage.prompt).toBe("custom build");
  writeFileSync(
    decision,
    JSON.stringify({
      stage: before.flow.stage,
      checkpoint: "CP1",
      round: 1,
      outcome: "pass",
      tree,
    }),
  );
  expect(invoke("advance", "--decision", decision).status).toBe(0);
  expect(JSON.parse(invoke("current").stdout).stage.action).toBe("checks");
  expect(invoke("advance", "--decision", decision).status).toBe(1);
});

test("publication CLI blocks a managed pin when its workflow state is absent", () => {
  const f = fixture();
  f.marker();
  const entry = fileURLToPath(
    new URL("../../src/intake-task/open-reviewed-pr-main.ts", import.meta.url),
  );
  const evidence = review("CP1", 1, tree);
  const plan = join(f.dir, "plan.json"),
    report = join(f.dir, "review.txt"),
    checks = join(f.dir, "receipts.json"),
    body = join(f.dir, "body.md");
  writeFileSync(plan, JSON.stringify(evidence.reviewPlan));
  writeFileSync(report, evidence.review);
  writeFileSync(checks, JSON.stringify(receipts(tree)));
  writeFileSync(body, "test body");
  const result = spawnSync(
    process.execPath,
    [
      entry,
      "--repo",
      "owner/repo",
      "--base",
      "main",
      "--head",
      "topic",
      "--sha",
      tree,
      "--tree",
      tree,
      "--review-plan",
      plan,
      "--review",
      report,
      "--required-checks",
      f.pin,
      "--receipts",
      checks,
      "--title",
      "test",
      "--body-file",
      body,
    ],
    { encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("paseo-state.json");
});

test("crashed SQLite transaction releases serialization and retains completed decisions", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  const script = `import {DatabaseSync} from "node:sqlite"; const d=new DatabaseSync(process.argv[1]); d.exec("BEGIN IMMEDIATE"); process.exit(91);`;
  const child = spawnSync(process.execPath, ["-e", script, join(f.run, ".paseo-workflow.sqlite")]);
  expect(child.status).toBe(91);
  const flow = showPaseo(f.run, settings).flow;
  expect(flow.stage).toBe("checks");
  expect(flow.history).toHaveLength(1);
  expect(() =>
    advancePaseo(f.run, settings, {
      stage: "make",
      checkpoint: "CP1",
      round: 1,
      outcome: "pass",
      tree,
    }),
  ).toThrow();
});

test("init CLI pins its run and rejects conflicting markers and incompatible runtimes", () => {
  const f = fixture(),
    entry = fileURLToPath(new URL("../../src/workflow/paseo-main.ts", import.meta.url));
  const checkpoints = join(f.dir, "cp.json");
  writeFileSync(checkpoints, '["CP1"]');
  const invoke = (run: string) =>
    spawnSync(
      process.execPath,
      [entry, "init", "--run", run, "--settings", f.pin, "--checkpoints", checkpoints],
      { encoding: "utf8" },
    );
  expect(invoke(f.run).status).toBe(0);
  expect(JSON.parse(readFileSync(join(f.dir, managedMarker), "utf8")).run).toBe(f.run);
  expect(invoke(join(f.dir, "other")).status).toBe(1);
  for (const runtime of ["herdr", "unknown"])
    expect(() => initPaseo(join(f.dir, runtime), { ...settings, runtime }, ["CP1"])).toThrow();
  expect(() =>
    initPaseo(
      join(f.dir, "local"),
      { ...settings, workflow_policy: { delivery: { target: "local" } } },
      ["CP1"],
    ),
  ).toThrow();
  expect(() =>
    initPaseo(
      join(f.dir, "invalid"),
      { ...settings, workflow_policy: { review: { parallel: "yes" } } } as any,
      ["CP1"],
    ),
  ).toThrow();
});

test("requires independent current plans, rejects stale attempts and does not record missing replays", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  f.send("pass", { tree, receipts: receipts(tree) });
  f.send("pass", { tree, receipts: receipts(tree) });
  const valid = review("CP1", 1, tree, "INSUFFICIENT_EVIDENCE");
  expect(() => f.send("missing", { tree, receipts: receipts(tree) })).toThrow(/plan/);
  const sameAuthor = structuredClone(valid.reviewPlan);
  sameAuthor.assignments[0]!.reviewerRunId = "builder";
  expect(() =>
    f.send("missing", {
      tree,
      receipts: receipts(tree),
      reviewPlan: sameAuthor,
      review: valid.review,
    }),
  ).toThrow(/plan/);
  const missing = { tree, receipts: receipts(tree), ...valid };
  f.send("missing", missing);
  expect(() => f.send("missing", missing)).toThrow(/already recorded/);
  expect(showPaseo(f.run, settings).flow.history).toHaveLength(4);
  expect(() =>
    f.send("missing", {
      tree,
      receipts: receipts(tree),
      ...valid,
      review: JSON.stringify({ stale: "old" }),
    }),
  ).toThrow(/stale/);
  f.send("fail", { tree, receipts: receipts(tree), ...review("CP1", 1, tree, "NEEDS_CHANGES") });
  f.send("pass", { tree: nextTree });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree) });
  f.send("pass", { tree: nextTree, receipts: receipts(nextTree) });
  const stale = review("CP1", 2, nextTree);
  stale.reviewPlan.assignments[0]!.attempt = "CP1-1";
  stale.review = JSON.stringify({
    "CP1-1": JSON.parse(stale.review)["CP1-2"].replace(
      "Review-attempt: CP1-2",
      "Review-attempt: CP1-1",
    ),
  });
  expect(() => f.send("pass", { tree: nextTree, receipts: receipts(nextTree), ...stale })).toThrow(
    /Stale/,
  );
});

test("rejects duplicate, stale and changed receipts and revalidates saved evidence", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  expect(() => f.send("pass", { tree, receipts: [...receipts(tree), receipts(tree)[0]!] })).toThrow(
    /receipt/,
  );
  expect(() => f.send("pass", { tree, receipts: receipts(nextTree) })).toThrow(/receipt/);
  f.send("pass", { tree, receipts: receipts(tree) });
  expect(() => f.send("fail", { tree, receipts: receipts(tree, "FAIL") })).toThrow(/changed/);
  f.send("pass", { tree, receipts: receipts(tree) });
  const file = join(f.run, "paseo-state.json"),
    saved = JSON.parse(readFileSync(file, "utf8"));
  saved.decisions[1].receipts[0].status = "FAIL";
  writeFileSync(file, JSON.stringify(saved));
  expect(() => showPaseo(f.run, settings)).toThrow();
});

test("reviewer cap is exposed and enforced", () => {
  const f = fixture(),
    limited = { ...settings, workflow_policy: { review: { maxReviewers: 1 } } };
  initPaseo(f.run, limited, ["CP1"]);
  const send = (outcome: Decision["outcome"], data: Partial<Decision>) => {
    const { flow } = showPaseo(f.run, limited);
    return advancePaseo(f.run, limited, {
      stage: flow.stage,
      checkpoint: "CP1",
      round: flow.round,
      outcome,
      ...data,
    });
  };
  expect(showPaseo(f.run, limited).maxReviewers).toBe(1);
  send("pass", { tree });
  send("pass", { tree, receipts: receipts(tree) });
  send("pass", { tree, receipts: receipts(tree) });
  const result = review("CP1", 1, tree);
  result.reviewPlan.assignments.push({
    reviewerRunId: "reviewer2",
    attempt: "extra",
    mode: "advisory",
    scopes: [{ id: "other", focus: "extra" }],
  });
  expect(() => send("pass", { tree, receipts: receipts(tree), ...result })).toThrow(/limit/);
});

test("each custom QA stage requires its own pinned receipt", () => {
  const f = fixture();
  const custom = resolveBlueprint(
    {
      worker: "coordinator-long",
      start: { to: "make" },
      stages: {
        make: stage("build", "checks"),
        checks: stage("checks", edge("qa1", "fix")),
        qa1: stage("qa", edge("qa2", "fix"), "qa-id"),
        qa2: stage("qa", edge("review", "fix"), "other-qa"),
        review: stage("review", edge("deliver", "fix", "review")),
        fix: stage("fix", "checks"),
        deliver: stage("deliver", "end"),
      },
    },
    ["unit", "qa-id", "other-qa"],
    ["coordinator-long", "build", "review"],
  );
  const pin = { ...settings, blueprint: custom, required_checks: ["unit", "qa-id", "other-qa"] };
  const one = (id: string) => ({
    required_check: id,
    baseline_commit: base,
    candidate_tree: tree,
    status: "PASS",
  });
  initPaseo(f.run, pin, ["CP1"]);
  const send = (data: Partial<Decision>) => {
    const { flow } = showPaseo(f.run, pin);
    return advancePaseo(f.run, pin, {
      stage: flow.stage,
      checkpoint: "CP1",
      round: flow.round,
      outcome: "pass",
      tree,
      ...data,
    });
  };
  send({});
  send({ receipts: [one("unit")] });
  expect(() => send({ receipts: [one("unit")] })).toThrow();
  send({ receipts: [one("unit"), one("qa-id")] });
  expect(() => send({ receipts: [one("unit"), one("qa-id")] })).toThrow();
  send({ receipts: [one("unit"), one("qa-id"), one("other-qa")] });
  expect(showPaseo(f.run, pin).stage?.action).toBe("review");
});

test("a managed pin without configured scopes still requires a correctness review plan", () => {
  const f = fixture();
  const { review_scopes: _scopes, ...pin } = settings;
  initPaseo(f.run, pin, ["CP1"]);
  const send = (data: Partial<Decision>) => {
    const { flow } = showPaseo(f.run, pin);
    return advancePaseo(f.run, pin, {
      stage: flow.stage,
      checkpoint: "CP1",
      round: flow.round,
      outcome: "pass",
      tree,
      ...data,
    });
  };
  send({});
  send({ receipts: receipts(tree) });
  send({ receipts: receipts(tree) });
  expect(() =>
    send({ receipts: receipts(tree), review: `Reviewed-tree: ${tree}\nVERDICT: PASS` }),
  ).toThrow(/plan/);
  send({ receipts: receipts(tree), ...review("CP1", 1, tree) });
  expect(showPaseo(f.run, pin).stage?.action).toBe("deliver");
});

test("same tree cannot substitute a prior checkpoint's valid evidence at publication", () => {
  const f = fixture();
  f.marker();
  initPaseo(f.run, settings, ["CP1", "CP2"]);
  for (const checkpoint of ["CP1", "CP2"]) {
    f.send("pass", { tree });
    f.send("pass", { tree, receipts: receipts(tree) });
    f.send("pass", { tree, receipts: receipts(tree) });
    f.send("pass", { tree, receipts: receipts(tree), ...review(checkpoint, 1, tree) });
  }
  const final = { receipts: receipts(tree), ...review("CP2", 1, tree) };
  expect(() => validatePaseoPublication(f.pin, tree, final)).not.toThrow();
  expect(() =>
    validatePaseoPublication(f.pin, tree, { ...final, ...review("CP1", 1, tree) }),
  ).toThrow(/final review/);
  expect(() => validatePaseoPublication(f.pin, tree, { ...final, review: "{}" })).toThrow(
    /final review/,
  );
  expect(() => validatePaseoPublication(f.pin, tree, { ...final, receipts: [] })).toThrow(
    /final review/,
  );
});

test("new verification attempts on one tree may record new logs and use a mechanical fixer", () => {
  const f = fixture();
  const custom = {
    ...settings,
    blueprint: resolveBlueprint(
      {
        worker: "coordinator-long",
        start: { to: "make" },
        stages: {
          make: stage("build", "checks"),
          checks: stage("checks", edge("review", "fix")),
          review: stage("review", edge("deliver", "fix", "review")),
          fix: { ...stage("fix", "checks"), worker: "build-mechanical" },
          deliver: stage("deliver", "end"),
        },
      },
      settings.required_checks,
      ["coordinator-long", "build", "review", "build-mechanical"],
    ),
  };
  const adaptive = {
    ...custom,
    adaptive: {
      complexity: "routine",
      recoveryPolicy: { ineffectiveCorrection: "escalate" as const },
    },
  };
  const separate = join(f.dir, "adaptive");
  const pin = join(separate, "required-checks.json");
  const routeFile = join(separate, "routes.json");
  const roles = resolveRoutes();
  const verify = (role: "build" | "build-mechanical", agentId: string) =>
    appendEvents(routeFile, roles, "verify", [
      {
        role,
        kind: "verified",
        agentId,
        route: roles[role].route,
        result: "match",
        ...(role === "build-mechanical"
          ? { recoveryToken: showPaseo(separate, adaptive).recoveryToken! }
          : {}),
      },
    ]);
  mkdirSync(separate);
  writeFileSync(pin, JSON.stringify(adaptive));
  writeFileSync(
    routeFile,
    JSON.stringify({ baseline_commit: base, adaptive: adaptive.adaptive, routes: roles }),
  );
  initPaseo(separate, adaptive, ["CP1"], pin);
  verify("build", "builder");
  const step = (stage: string, data: Partial<Decision>) =>
    advancePaseo(separate, adaptive, {
      stage,
      checkpoint: "CP1",
      tree,
      round: 1,
      outcome: "pass",
      ...data,
    });
  step("make", { workerRunId: "builder" });
  step("checks", { outcome: "fail", receipts: receipts(tree, "FAIL") });
  expect(showPaseo(separate, adaptive).nextAction).toBe("configured-fixer");
  verify("build-mechanical", "mechanic");
  step("fix", { workerRunId: "mechanic" });
  expect(showPaseo(separate, adaptive).checks).toEqual(["unit", "qa-id"]);
  step("checks", { receipts: receipts(tree) });
  const rejected = review("CP1", 1, tree, "NEEDS_CHANGES");
  expect(() => step("review", { ...rejected, receipts: receipts(tree), outcome: "fail" })).toThrow(
    /actual implementer/,
  );
  rejected.reviewPlan.implementerRunId = "mechanic";
  step("review", { ...rejected, receipts: receipts(tree), outcome: "fail" });
  const file = join(separate, "paseo-state.json");
  const older = JSON.parse(readFileSync(file, "utf8"));
  const previousWorker = older.decisions.find((d: Decision) => d.stage === "fix");
  for (const stage of ["fix", "checks"]) {
    const event = { checkpoint: "CP1", stage, tree, round: 2, outcome: "pass" };
    older.decisions.push(
      stage === "fix"
        ? {
            ...previousWorker,
            ...event,
            correction: {
              failedTree: tree,
              cause: "Changed the wrong input",
              plan: "Check destination",
            },
          }
        : { ...event, receipts: receipts(tree) },
    );
    older.flow.history.push(event);
  }
  older.flow.stage = "review";
  writeFileSync(file, JSON.stringify(older));
  const pending = showPaseo(separate, adaptive);
  expect(pending.nextAction).toBe("return-to-fix");
  advancePaseo(separate, adaptive, pending.returnToFix!);
  const again = showPaseo(separate, adaptive);
  expect(again.flow.stage).toBe("fix");
  expect(again.flow.round).toBe(2);
  expect(again.recoveryToken).toBeTruthy();
  expect(again.correctionContext?.reviews).toHaveLength(1);
  writeFileSync(f.pin, JSON.stringify(custom));
  initPaseo(f.run, custom, ["CP1", "CP2"], f.pin);
  for (const checkpoint of ["CP1", "CP2"]) {
    const send = (stage: string, outcome: Decision["outcome"], data: Partial<Decision> = {}) =>
      advancePaseo(f.run, custom, { stage, checkpoint, round: 1, tree, outcome, ...data });
    send("make", "pass");
    if (checkpoint === "CP2") {
      send("checks", "fail", { receipts: receipts(tree, "FAIL") });
      send("fix", "pass");
    }
    const fresh = receipts(tree).map((item) => ({ ...item, log: checkpoint + ".log" }));
    send("checks", "pass", { receipts: fresh });
    const bundle = { receipts: fresh, ...review(checkpoint, 1, tree) };
    send("review", "pass", bundle);
    if (checkpoint === "CP2")
      expect(validatePaseoPublication(f.pin, tree, bundle)).toBe("build-mechanical");
  }
});

test("disputed blockers stay on the same frozen review until independently adjudicated", () => {
  const f = fixture();
  f.marker();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  f.send("pass", { tree, receipts: receipts(tree) });
  f.send("pass", { tree, receipts: receipts(tree) });
  const blocked = review("CP1", 1, tree, "NEEDS_CHANGES");
  const original = { tree, receipts: receipts(tree), ...blocked };
  const dispute = { attempt: "CP1-1", reason: "Existing rule concerns visible suites only" };
  expect(() =>
    f.send("missing", { ...original, dispute: { ...dispute, attempt: "unrelated" } }),
  ).toThrow();
  expect(() => f.send("missing", { ...original, dispute, receipts: [] })).toThrow(
    /complete passing/,
  );
  expect(() =>
    f.send("missing", { ...original, dispute, receipts: receipts(tree).slice(0, 1) }),
  ).toThrow(/complete passing/);
  f.send("missing", { ...original, dispute });
  const open = showPaseo(f.run, settings);
  expect(open.nextAction).toBe("adjudicate");
  expect(open.recovery.failures).toBe(0);
  expect(open.flow.round).toBe(1);
  expect(() => validatePaseoPublication(f.pin, tree, original)).toThrow();
  expect(() =>
    f.send("pass", { tree, receipts: receipts(tree), ...review("CP1", 1, tree) }),
  ).toThrow();
  const replacement = JSON.parse(
    JSON.stringify(review("CP1", 1, tree))
      .replaceAll(" reviewer ", " fresh ")
      .replaceAll('"reviewer"', '"fresh"')
      .replaceAll("CP1-1", "second"),
  );
  const final = { tree, receipts: receipts(tree), ...replacement };
  expect(() =>
    f.send("pass", {
      ...final,
      receipts: receipts(tree).map((r) => ({ ...r, detail: "different" })),
    }),
  ).toThrow();
  f.send("missing", { ...final, review: "{}" });
  expect(showPaseo(f.run, settings).nextAction).toBe("adjudicate");
  f.send("pass", final);
  expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
  expect(() => validatePaseoPublication(f.pin, tree, original)).toThrow();
  expect(validatePaseoPublication(f.pin, tree, final)).toBe("build");
  expect(readFileSync(join(f.run, "paseo-state.json"), "utf8")).toContain(dispute.reason);
});

test("Paseo stops before another fix and keeps the review evidence when its round limit is spent", () => {
  const f = fixture();
  const bounded = {
    ...settings,
    workflow_policy: {
      recovery: { maxReviewRounds: 1 },
      acceptance: {
        supported: ["Local CLI"],
        invariants: ["Rejected imports leave stock unchanged"],
        excluded: ["Network drives"],
      },
    },
  };
  initPaseo(f.run, bounded, ["CP1"]);
  const send = (stage: string, outcome: Decision["outcome"], extra: Partial<Decision> = {}) =>
    advancePaseo(f.run, bounded, { checkpoint: "CP1", stage, round: 1, tree, outcome, ...extra });
  send("make", "pass");
  send("checks", "pass", { receipts: receipts(tree) });
  send("qa", "pass", { receipts: receipts(tree) });
  send("review", "fail", { receipts: receipts(tree), ...review("CP1", 1, tree, "NEEDS_CHANGES") });
  const status = showPaseo(f.run, bounded);
  expect(status.nextAction).toBe("stop");
  expect(status.recovery.reviewRoundsRemaining).toBe(0);
  expect(status.flow.policy?.acceptance).toEqual(bounded.workflow_policy.acceptance);
  const state = () => readFileSync(join(f.run, "paseo-state.json"), "utf8");
  const before = state();
  expect(() => send("fix", "pass", { round: 2 })).toThrow(/Review round limit/);
  expect(() =>
    showPaseo(f.run, { ...bounded, workflow_policy: { recovery: { maxReviewRounds: 2 } } }),
  ).toThrow(/mismatch/);
  expect(state()).toBe(before);
  expect(before).toContain("NEEDS_CHANGES");
});

test("corrections reuse only settled mandatory evidence and refuse rejected trees", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1", "CP2"]);
  const status = () => showPaseo(f.run, settings);
  const propose = (candidate: string) => {
    f.send("pass", { tree: candidate });
    f.send("pass", { tree: candidate, receipts: receipts(candidate) });
    f.send("pass", { tree: candidate, receipts: receipts(candidate) });
  };
  propose(tree);
  const blocked = review("CP1", 1, tree, "NEEDS_CHANGES");
  const reports = JSON.parse(blocked.review);
  const assignment = blocked.reviewPlan.assignments[0]!;
  for (const mode of ["required", "advisory"] as const) {
    const id = mode === "required" ? "storage" : "style";
    const text = reports["CP1-1"]
      .replace("reviewer required", id + " " + mode)
      .replace("CP1-1", id)
      .replace("correctness", id);
    blocked.reviewPlan.assignments.push({
      ...assignment,
      mode,
      attempt: id,
      reviewerRunId: id,
      scopes: [{ id, focus: id }],
    });
    reports[id] = (mode === "required" ? "Wrong destination" : "Optional wording") + "\n" + text;
  }
  reports["CP1-1"] = "Denied input is not a denied write\n" + reports["CP1-1"];
  f.send("fail", { tree, receipts: receipts(tree), ...blocked, review: JSON.stringify(reports) });
  const before = status();
  expect(before.correctionContext?.reviews[0]?.findings.map((x) => x.excerpt)).toEqual([
    "Denied input is not a denied write",
    "Wrong destination",
  ]);
  expect(JSON.stringify(before.correctionContext)).not.toContain("Optional wording");
  expect(() => f.send("pass", { tree })).toThrow(/already rejected/);
  expect(status()).toEqual(before);
  propose(nextTree);
  expect(status().correctionContext).toEqual(before.correctionContext);
  f.send("fail", {
    tree: nextTree,
    receipts: receipts(nextTree),
    ...review("CP1", 2, nextTree, "NEEDS_CHANGES"),
  });
  expect(() => f.send("pass", { tree })).toThrow(/already rejected/);
  const changed = "d".repeat(40);
  propose(changed);
  f.send("pass", { tree: changed, receipts: receipts(changed), ...review("CP1", 3, changed) });
  expect(status()).not.toHaveProperty("correctionContext");
  propose(tree);
  expect(status().flow.index).toBe(1);
});

test("a failed check can be rerun on unchanged files and a dispute is not a rejection", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  f.send("fail", { tree, receipts: receipts(tree, "FAIL") });
  expect(showPaseo(f.run, settings).correctionContext?.checks?.ids).toEqual(["unit"]);
  f.send("pass", { tree });
  f.send("pass", { tree, receipts: receipts(tree) });
  f.send("pass", { tree, receipts: receipts(tree) });
  f.send("missing", {
    tree,
    receipts: receipts(tree),
    ...review("CP1", 1, tree, "NEEDS_CHANGES"),
    dispute: { attempt: "CP1-1", reason: "Inspect the conflicting evidence." },
  });
  expect(showPaseo(f.run, settings).correctionContext?.reviews).toEqual([]);
  expect(showPaseo(f.run, settings).nextAction).toBe("adjudicate");
});

test("a legacy duplicate pending verification returns to fix without a new review or fabricated receipts", () => {
  for (const stage of ["checks", "qa", "review", "interrupted"]) {
    const f = fixture();
    const pin = { ...settings, workflow_policy: { recovery: { maxReviewRounds: 2 } } };
    initPaseo(f.run, pin, ["CP1"]);
    const send = (stage: string, extra: Partial<Decision> = {}) =>
      advancePaseo(f.run, pin, {
        stage,
        round: 1,
        checkpoint: "CP1",
        tree,
        outcome: "pass",
        ...extra,
      });
    send("make");
    send("checks", { receipts: receipts(tree) });
    send("qa", { receipts: receipts(tree) });
    expect(() => send("review", { outcome: "fail", priorRejection: true })).toThrow(
      /previously rejected/,
    );
    send("review", {
      outcome: "fail",
      receipts: receipts(tree),
      ...review("CP1", 1, tree, "NEEDS_CHANGES"),
    });
    const path = join(f.run, "paseo-state.json");
    const old = JSON.parse(readFileSync(path, "utf8"));
    // The old controller allowed a fix to submit the exact failed tree.
    const patch = (stage: string, next: string, extra: Partial<Decision> = {}) => {
      const event = { checkpoint: "CP1", stage, round: 2, tree, outcome: extra.outcome ?? "pass" };
      old.decisions.push({ ...event, ...extra });
      old.flow.history.push(event);
      old.flow.stage = next;
    };
    patch("fix", "checks");
    if (stage !== "checks") patch("checks", "qa", { receipts: receipts(tree) });
    if (stage === "review" || stage === "interrupted")
      patch("qa", "review", { receipts: receipts(tree) });
    if (stage === "interrupted")
      patch("review", "review", {
        outcome: "missing",
        receipts: receipts(tree),
        reviewPlan: review("CP1", 2, tree).reviewPlan,
        review: "{}",
      });
    writeFileSync(path, JSON.stringify(old));
    const current = showPaseo(f.run, pin);
    if (stage === "interrupted") {
      expect(current.nextAction).toBe("return-to-fix");
      const partial = structuredClone(old);
      const bundle = review("CP1", 2, tree);
      const reports = JSON.parse(bundle.review);
      bundle.reviewPlan.assignments.push({
        mode: "required",
        reviewerRunId: "storage",
        attempt: "storage",
        scopes: [{ id: "storage", focus: "transactions" }],
      });
      Object.assign(partial.decisions.at(-1), bundle);
      for (const attempt of ["storage", "recovered"]) {
        if (attempt === "recovered") {
          // A legacy controller replaced only the unfinished reviewer
          // and dropped the other reviewer's completed report from this save.
          const retry = structuredClone(partial.decisions.at(-1));
          retry.review = "{}";
          Object.assign(retry.reviewPlan.assignments[1], { reviewerRunId: attempt, attempt });
          partial.decisions.push(retry);
          partial.flow.history.push(structuredClone(partial.flow.history.at(-1)));
        }
        const latest = partial.decisions.at(-1);
        writeFileSync(path, JSON.stringify(partial));
        const storage = reports["CP1-2"]
          .replace("reviewer required", attempt + " required")
          .replace("CP1-2", attempt)
          .replace("correctness", "storage");
        const supplement = (prior: Record<string, string>) =>
          send("review", {
            round: 2,
            receipts: receipts(tree),
            reviewPlan: latest.reviewPlan,
            review: JSON.stringify({ ...prior, [attempt]: storage }),
          });
        expect(() => supplement({ ...reports, "CP1-2": "Replaced\n" + reports["CP1-2"] })).toThrow(
          /already rejected/,
        );
        expect(() => supplement({})).toThrow(/already rejected/);
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(partial);
        supplement(reports);
        expect(showPaseo(f.run, pin).flow.stage).toBe("deliver");
      }
      // Inconsistent historical advisory reports must never force a fix.
      const advisory = structuredClone(old);
      bundle.reviewPlan.assignments[1]!.mode = "advisory";
      const opinion = reports["CP1-2"]
        .replace("reviewer required", "storage advisory")
        .replace("CP1-2", "storage")
        .replace("correctness", "storage");
      Object.assign(advisory.decisions.at(-1), bundle, {
        review: JSON.stringify({ storage: opinion }),
      });
      advisory.decisions.push({
        ...advisory.decisions.at(-1),
        review: JSON.stringify({ storage: "Optional suggestion\n" + opinion }),
      });
      advisory.flow.history.push(structuredClone(advisory.flow.history.at(-1)));
      writeFileSync(path, JSON.stringify(advisory));
      send("review", { round: 2, receipts: receipts(tree), ...bundle });
      expect(showPaseo(f.run, pin).flow.stage).toBe("deliver");
      expect(JSON.parse(readFileSync(path, "utf8")).decisions.slice(0, -1)).toEqual(
        advisory.decisions,
      );
      writeFileSync(path, JSON.stringify(old));
      const replacement = JSON.parse(
        JSON.stringify(review("CP1", 2, tree))
          .replaceAll("reviewer required", "replacement required")
          .replaceAll('"reviewer"', '"replacement"')
          .replaceAll("CP1-2", "replacement-2"),
      );
      expect(() => send("review", { round: 2, receipts: receipts(tree), ...replacement })).toThrow(
        /already rejected/,
      );
      const newAttempt = JSON.parse(
        JSON.stringify(review("CP1", 2, tree)).replaceAll("CP1-2", "replacement-2"),
      );
      expect(() => send("review", { round: 2, receipts: receipts(tree), ...newAttempt })).toThrow(
        /already rejected/,
      );
      const dispute = { attempt: "CP1-2", reason: "Reopen a previously rejected tree" };
      const disputed = {
        round: 2,
        outcome: "missing" as const,
        receipts: receipts(tree),
        ...review("CP1", 2, tree, "NEEDS_CHANGES"),
        dispute,
      };
      expect(() => send("review", disputed)).toThrow(/already rejected/);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(old);
      // A dispute already saved by an older controller may still be settled.
      const saved = structuredClone(old);
      Object.assign(saved.decisions.at(-1), disputed);
      writeFileSync(path, JSON.stringify(saved));
      expect(showPaseo(f.run, pin).nextAction).toBe("adjudicate");
      expect(showPaseo(f.run, pin)).not.toHaveProperty("returnToFix");
      send("review", { round: 2, receipts: receipts(tree), ...replacement });
      expect(showPaseo(f.run, pin).flow.stage).toBe("deliver");
      writeFileSync(path, JSON.stringify(old));
      advancePaseo(f.run, pin, current.returnToFix!);
      expect(showPaseo(f.run, pin).flow.stage).toBe("fix");
      writeFileSync(path, JSON.stringify(old));
      send("review", { round: 2, receipts: receipts(tree), ...review("CP1", 2, tree) });
      expect(showPaseo(f.run, pin).flow.stage).toBe("deliver");
      continue;
    }
    expect(current.nextAction).toBe("return-to-fix");
    expect(() => send(stage, { round: 2, receipts: receipts(tree) })).toThrow(/already rejected/);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(old);
    advancePaseo(f.run, pin, current.returnToFix!);
    const corrected = showPaseo(f.run, pin);
    expect(corrected.flow.stage).toBe("fix");
    expect(corrected.flow.round).toBe(2);
    expect(corrected.recovery.reviewRoundsRemaining).toBe(1);
    expect(corrected.correctionContext?.reviews).toHaveLength(1);
    send("fix", { round: 2, tree: nextTree });
    expect(showPaseo(f.run, pin).stage?.action).toBe("checks");
  }
});
