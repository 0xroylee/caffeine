import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveConfig } from "../../src/intake-task/repo-config.ts";
import { resolveRoutes } from "../../src/routes/resolve.ts";
import { appendEvents } from "../../src/routes/pick.ts";
import { type ReviewPlan } from "../../src/intake-task/checkpoint-review.ts";
import { type CorrectionContext, rememberReview } from "../../src/workflow/correction.ts";
import { reviewFocus } from "../../src/workflow/review-focus.ts";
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

test("recovery case: Paseo dispatch uses scoped, private skill bytes from the same run", () => {
  const f = fixture();
  const repo = join(f.dir, "repo");
  const snapshots = join(f.run, "worker-skills", "snapshots");
  const claude = join(f.dir, "claude"),
    codex = join(f.dir, "codex");
  const env = { ...process.env, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex };
  const cli = fileURLToPath(new URL("../../src/workflow/paseo-main.ts", import.meta.url));
  const store = (file: string, contents: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const skill = (name: string, variant: string) =>
    `---\nname: ${name}\ndescription: ${variant} instructions\n---\n\n${variant} body.\n`;
  const project = (role: string, name: string) =>
    join(repo, ".coffee-bean", "workers", role, "skills", name, "SKILL.md");
  const worker = (role: string) =>
    store(
      join(repo, ".coffee-bean", "workers", role, "worker.md"),
      `---\nworkerRole: ${role === "coordinator-long" ? "foreman" : "custom"}\n---\n`,
    );
  const git = (...args: string[]) => {
    const result = spawnSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        "user.name=Bean",
        "-c",
        "user.email=bean@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  const invoke = (command: string, options: string[] = [], run = f.run) =>
    spawnSync(process.execPath, [cli, command, "--run", run, "--settings", f.pin, ...options], {
      encoding: "utf8",
      cwd: repo,
      env,
    });
  const success = (command: string, options?: string[]) => {
    const out = invoke(command, options);
    expect([out.status, out.stderr]).toEqual([0, ""]);
    return JSON.parse(out.stdout);
  };
  const shared = "bean-paseo-snapshot-fixture";
  const firstHost = join(claude, "skills", shared, "SKILL.md");
  const otherHost = join(codex, "skills", shared, "SKILL.md");
  const companion = join(dirname(firstHost), "references", "original.txt");
  try {
    store(
      join(repo, ".coffee-bean", "factory.yaml"),
      'schemaVersion: "0.1"\nname: Test Factory\nrepositories: []\nworkerDefaults: {model: auto}\n' +
        `x-coffee-bean:\n  requiredChecks: [unit]\n  skills: [${shared}]\n`,
    );
    for (const role of ["coordinator-long", "coordinator-short", "plan", "build"]) worker(role);
    store(project("coordinator-short", "kickoff"), skill("kickoff", "Coordinator"));
    store(project("plan", "factory-plan"), skill("factory-plan", "Committed plan"));
    store(project("build", "factory-build"), skill("factory-build", "Committed build"));
    git("init", "--quiet", "--template=");
    git("add", ".coffee-bean");
    git("commit", "-qm", "Settings and skill baseline");
    const pin = resolveConfig(repo, git("rev-parse", "HEAD"), { requiredChecks: [] });
    store(f.pin, JSON.stringify(pin));
    const ids = join(f.dir, "ids.json");
    store(ids, '["CP1"]');
    success("init", ["--checkpoints", ids]);
    const blocked = invoke("current");
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain(shared);
    expect(blocked.stderr).toContain(firstHost);
    expect(blocked.stderr).toContain(otherHost);
    const issue = join(f.run, "worker-skills-blocked.json");
    expect(statSync(issue).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(issue, "utf8")).reason).toContain(firstHost);
    expect(readdirSync(snapshots)).toEqual([]);
    store(firstHost, skill(shared, "Original"));
    store(companion, "Original companion");
    const kick = success("coordinator", ["--role", "coordinator-short"]);
    expect(kick.workerSkills.map(({ name }: { name: string }) => name)).toEqual([
      shared,
      "kickoff",
    ]);
    const before = success("current");
    expect(existsSync(issue)).toBe(false);
    expect(before.stage.worker).toBe("plan");
    expect(before.workerSkills.map(({ name }: { name: string }) => name)).toEqual([
      shared,
      "factory-plan",
    ]);
    expect(before.workerSkills[0]).toEqual(kick.workerSkills[0]);
    expect(Object.keys(before.workerSkills[0]).sort()).toEqual([
      "description",
      "name",
      "path",
      "version",
    ]);
    expect(before.workerSkillInstructions).toContain("companion files on demand");
    expect(JSON.stringify(before)).not.toContain("Original body");
    const [host, plan] = before.workerSkills;
    expect(host.version).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(host.path, "utf8")).toBe(skill(shared, "Original"));
    expect(statSync(host.path).mode & 0o777).toBe(0o400);
    expect(statSync(dirname(host.path)).mode & 0o777).toBe(0o500);
    const original = join(dirname(host.path), "references", "original.txt");
    expect(readFileSync(original, "utf8")).toBe("Original companion");
    store(project("plan", "factory-plan"), skill("factory-plan", "Uncommitted plan"));
    expect(readFileSync(plan.path, "utf8")).toBe(skill("factory-plan", "Committed plan"));
    rmSync(join(claude, "skills", shared), { recursive: true });
    store(otherHost, skill(shared, "New higher precedence"));
    env.CLAUDE_CONFIG_DIR = join(f.dir, "different-claude");
    expect(success("current").workerSkills).toEqual(before.workerSkills);
    const decision = join(f.dir, "skill-decision.json");
    store(
      decision,
      JSON.stringify({
        stage: "plan",
        checkpoint: "CP1",
        round: before.flow.round,
        outcome: "pass",
      }),
    );
    success("advance", ["--decision", decision]);
    const build = success("current");
    expect(build.stage.worker).toBe("build");
    expect(build.workerSkills.map(({ name }: { name: string }) => name)).toEqual([
      shared,
      "factory-build",
    ]);
    expect(build.workerSkills[0]).toEqual(host);
    expect(readdirSync(snapshots)).toHaveLength(4);
    chmodSync(original, 0o600);
    writeFileSync(original, "Edited companion");
    chmodSync(original, 0o400);
    expect(invoke("current").stderr).toContain("Pinned worker skill data changed");
    chmodSync(original, 0o600);
    writeFileSync(original, "Original companion");
    chmodSync(original, 0o400);
    expect(success("current").workerSkills).toEqual(build.workerSkills);
    chmodSync(dirname(original), 0o700);
    unlinkSync(original);
    symlinkSync(otherHost, original);
    chmodSync(dirname(original), 0o500);
    const tampered = invoke("current");
    expect(tampered.status).toBe(1);
    expect(tampered.stderr).toContain("Pinned worker skill data changed");
    expect(
      invoke("coordinator", ["--role", "coordinator-short"], join(repo, "inside")).stderr,
    ).toContain("outside the checkout");
    const alias = join(f.dir, "checkout-alias");
    symlinkSync(repo, alias);
    expect(
      invoke("coordinator", ["--role", "coordinator-short"], join(alias, "inside")).stderr,
    ).toContain("outside the checkout");
    expect(existsSync(join(repo, "inside"))).toBe(false);
  } finally {
    if (existsSync(snapshots)) {
      for (const version of readdirSync(snapshots)) {
        const snapshot = join(snapshots, version);
        chmodSync(snapshot, 0o700);
        const refs = join(snapshot, "references");
        if (existsSync(refs)) chmodSync(refs, 0o700);
      }
    }
  }
});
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
  "x-caffeine": { action, ...(check ? { check } : {}) },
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
  const dir = mkdtempSync(join(tmpdir(), "caffeine-paseo-flow-"));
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

test("new builds and fixes get prevention guidance without changing saved assignments", () => {
  const f = fixture();
  const pinned = initPaseo(f.run, settings, ["CP1"]);
  const status = () => showPaseo(f.run, settings);
  const initial = status();
  expect(initial.buildGuidance).toContain("before and after");
  expect(initial.buildGuidance).toContain("completed and pending");
  expect(initial.stage?.prompt).toBe(pinned.blueprint.stages.make!.prompt);
  const path = join(f.run, "paseo-state.json");
  const saved = JSON.parse(readFileSync(path, "utf8"));
  const legacy = structuredClone(saved);
  delete legacy.buildGuidanceVersion;
  writeFileSync(path, JSON.stringify(legacy));
  initPaseo(f.run, settings, ["CP1"]);
  expect(status()).not.toHaveProperty("buildGuidance");
  writeFileSync(path, JSON.stringify(saved));
  f.send("pass", { tree });
  expect(status()).not.toHaveProperty("buildGuidance");
  f.send("fail", { tree, receipts: receipts(tree, "FAIL") });
  expect(status().buildGuidance).toBe(initial.buildGuidance);
  expect(status().flow.blueprint.digest).toBe(pinned.blueprint.digest);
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

test("recovery case · a legacy duplicate pending verification returns to fix without a new review or fabricated receipts", () => {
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
      // Replaying a legacy assignment that replaced a settled reviewer is
      // allowed. A supplement cannot substitute that reviewer's evidence.
      const substituted = structuredClone(partial);
      const replaced = structuredClone(substituted.decisions.at(-1));
      const assignment = replaced.reviewPlan.assignments[0];
      assignment.attempt = "other";
      assignment.reviewerRunId = "other";
      replaced.review = "{}";
      substituted.decisions.push(replaced);
      substituted.flow.history.push(structuredClone(substituted.flow.history.at(-1)));
      writeFileSync(path, JSON.stringify(substituted));
      expect(showPaseo(f.run, pin).nextAction).toBe("return-to-fix");
      const altered = JSON.stringify({
        other: reports["CP1-2"]
          .replace("reviewer required", "other required")
          .replace("CP1-2", "other"),
        storage: reports["CP1-2"]
          .replace("reviewer required", "storage required")
          .replace("CP1-2", "storage")
          .replace("correctness", "storage"),
      });
      expect(() =>
        send("review", {
          round: 2,
          receipts: receipts(tree),
          reviewPlan: replaced.reviewPlan,
          review: altered,
        }),
      ).toThrow(/already rejected/);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(substituted);
      const groupedHistory = structuredClone(partial);
      const joined = structuredClone(groupedHistory.decisions.at(-1));
      Object.assign(joined.reviewPlan.assignments[0], { attempt: "group", reviewerRunId: "group" });
      joined.reviewPlan.assignments[0].scopes.push({ id: "data", focus: "data" });
      joined.review = JSON.stringify({
        group: reports["CP1-2"]
          .replace("reviewer required", "group required")
          .replace("CP1-2", "group")
          .replace("correctness", "correctness,data"),
      });
      const split = structuredClone(groupedHistory.decisions.at(-1));
      split.reviewPlan.assignments.push({
        attempt: "data",
        reviewerRunId: "data",
        mode: "required",
        scopes: [{ id: "data", focus: "data" }],
      });
      split.review = JSON.stringify(reports);
      // Preserve the overlapping group in the journal before the split.
      const groupedIndex = groupedHistory.decisions.length;
      groupedHistory.decisions.push(joined, split);
      for (let n = 0; n < 2; n++)
        groupedHistory.flow.history.push(structuredClone(groupedHistory.flow.history.at(-1)));
      writeFileSync(path, JSON.stringify(groupedHistory));
      const duplicateRoute = showPaseo(f.run, pin);
      const extra = (id: string) =>
        reports["CP1-2"]
          .replace("reviewer required", id + " required")
          .replace("CP1-2", id)
          .replace("correctness", id);
      expect(() =>
        send("review", {
          round: 2,
          receipts: receipts(tree),
          reviewPlan: split.reviewPlan,
          retainedReviews: [{ attempt: "group", decisionIndex: groupedIndex, scopes: ["data"] }],
          review: JSON.stringify({ ...reports, storage: extra("storage"), data: extra("data") }),
        }),
      ).toThrow(/already rejected/);
      advancePaseo(f.run, pin, duplicateRoute.returnToFix!);
      expect(showPaseo(f.run, pin).flow.stage).toBe("fix");
      for (const change of ["rewrite", "replace", "keep"]) {
        const disputed = structuredClone(partial);
        const original = structuredClone(disputed.decisions.at(-1));
        const first = reports["CP1-2"];
        const reply = (who: string) =>
          first
            .replace("reviewer required", who + " required")
            .replace("CP1-2", who)
            .replace("correctness", "storage");
        const key = change === "replace" ? "other" : "CP1-2";
        if (change === "replace")
          Object.assign(original.reviewPlan.assignments[0], { attempt: key, reviewerRunId: key });
        const saved =
          change === "replace"
            ? first.replace("reviewer required", "other required").replace("CP1-2", key)
            : (change === "rewrite" ? "Changed\n" : "") + first;
        original.review = JSON.stringify({
          [key]: saved,
          storage: reply("storage").replace("PASS", "NEEDS_CHANGES"),
        });
        original.dispute = { attempt: "storage", reason: "Scope disputed" };
        disputed.decisions.push(original);
        disputed.flow.history.push(structuredClone(disputed.flow.history.at(-1)));
        writeFileSync(path, JSON.stringify(disputed));
        const route = showPaseo(f.run, pin);
        const replacement = structuredClone(original.reviewPlan);
        Object.assign(replacement.assignments[1], { reviewerRunId: "new", attempt: "new" });
        const settle = () =>
          send("review", {
            round: 2,
            receipts: receipts(tree),
            reviewPlan: replacement,
            review: JSON.stringify({ [key]: saved, new: reply("new") }),
          });
        if (change === "keep") {
          expect(route.nextAction).toBe("adjudicate");
          expect(route).not.toHaveProperty("returnToFix");
          expect(() => advancePaseo(f.run, pin, current.returnToFix!)).toThrow(
            /previous rejection/,
          );
          expect(settle().stage).toBe("deliver");
        } else {
          expect(route.nextAction).toBe("return-to-fix");
          expect(route).not.toHaveProperty("dispute");
          expect(settle).toThrow(/already rejected/);
          expect(() => advancePaseo(f.run, pin, { ...route.returnToFix!, review: "{}" })).toThrow(
            /previous rejection/,
          );
          expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(disputed);
          advancePaseo(f.run, pin, route.returnToFix!);
          const fixed = showPaseo(f.run, pin);
          expect(fixed.flow.stage).toBe("fix");
          expect(fixed.flow.round).toBe(2);
          expect(fixed.recovery.reviewRoundsRemaining).toBe(route.recovery.reviewRoundsRemaining);
          expect(fixed.correctionContext?.reviews).toHaveLength(1);
        }
      }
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

test("recovery case · review focus follows the last rejected tree, resets for recovery and never authorizes a pass", () => {
  const f = fixture();
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", f.dir, ...args], { encoding: "utf8" });
    expect(result.status).toBe(0);
    return result.stdout.trim();
  };
  git("init", "--quiet", "--template=");
  const name = "line\nbreak";
  writeFileSync(join(f.dir, name), "content");
  git("add", "--", name);
  const first = git("write-tree");
  git("mv", name, "renamed");
  const second = git("write-tree");
  initPaseo(f.run, settings, ["CP1", "CP2"]);
  const focus = () => showPaseo(f.run, settings, f.dir).reviewFocus;
  const propose = (candidate: string) => {
    f.send("pass", { tree: candidate });
    f.send("pass", { tree: candidate, receipts: receipts(candidate) });
    f.send("pass", { tree: candidate, receipts: receipts(candidate) });
  };
  propose(first);
  expect(focus()?.mode).toBe("full");
  const prior = review("CP1", 1, first, "NEEDS_CHANGES");
  const reports = JSON.parse(prior.review);
  reports["CP1-1"] = "Wrong file name\n" + reports["CP1-1"];
  f.send("fail", {
    tree: first,
    receipts: receipts(first),
    ...prior,
    review: JSON.stringify(reports),
  });
  expect(focus()).toBeUndefined();
  propose(second);
  expect(focus()).toMatchObject({
    mode: "correction",
    fromTree: first,
    tree: second,
    changedPaths: [name, "renamed"],
  });
  expect(showPaseo(f.run, settings, join(f.dir, "absent")).reviewFocus?.mode).toBe("full");
  const snapshot = showPaseo(f.run, settings, f.dir);
  const context = snapshot.correctionContext!;
  for (const verdict of ["absent", "INSUFFICIENT_EVIDENCE", "PASS"]) {
    const plan = structuredClone(prior.reviewPlan);
    plan.assignments.push({
      reviewerRunId: "storage",
      attempt: "storage",
      mode: "required",
      scopes: [{ id: "storage", focus: "transactions" }],
    });
    const context: CorrectionContext = { reviews: [] };
    const extra = reports["CP1-1"]
      .replace("reviewer required", "storage required")
      .replace("CP1-1", "storage")
      .replace("correctness", "storage")
      .replace("NEEDS_CHANGES", verdict);
    rememberReview(
      context,
      plan as ReviewPlan,
      verdict === "absent" ? reports : { ...reports, storage: extra },
    );
    expect(reviewFocus(snapshot.flow, context, f.dir).mode).toBe(
      verdict === "PASS" ? "correction" : "full",
    );
  }
  context.reviews[0]!.findings[0]!.truncated = true;
  expect(reviewFocus(snapshot.flow, context, f.dir).mode).toBe("full");
  context.reviews[0]!.findings[0]!.truncated = false;
  for (let i = 0; i < 31; i++) writeFileSync(join(f.dir, "many-" + i), "changed");
  git("add", "--", "many-*");
  expect(reviewFocus({ ...snapshot.flow, tree: git("write-tree") }, context, f.dir).mode).toBe(
    "full",
  );
  expect(() =>
    f.send("pass", { tree: second, receipts: receipts(second), ...review("CP1", 1, first) }),
  ).toThrow();
  const current = review("CP1", 2, second);
  f.send("missing", { tree: second, receipts: receipts(second), ...current, review: "{}" });
  expect(focus()?.mode).toBe("full");
  f.send("pass", { tree: second, receipts: receipts(second), ...current });
  expect(focus()).toBeUndefined();
  propose(first);
  expect(focus()?.mode).toBe("full");
});

test("recovery case · resume replaces only incomplete assignments and preserves prior required reports", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  f.send("pass", { tree, receipts: receipts(tree) });
  f.send("pass", { tree, receipts: receipts(tree) });
  const original = review("CP1", 1, tree);
  const reports = JSON.parse(original.review);
  original.reviewPlan.assignments.push({
    mode: "required",
    reviewerRunId: "second",
    attempt: "second",
    scopes: [{ id: "data", focus: "data" }],
  });
  f.send("missing", { ...original, tree, receipts: receipts(tree) });
  const replaced = structuredClone(original.reviewPlan);
  Object.assign(replaced.assignments[0]!, { attempt: "new", reviewerRunId: "new" });
  expect(() =>
    f.send("missing", { tree, receipts: receipts(tree), reviewPlan: replaced, review: "{}" }),
  ).toThrow(/completed required/);
  const next = structuredClone(original.reviewPlan);
  Object.assign(next.assignments[1]!, { attempt: "new", reviewerRunId: "new" });
  // Older controllers sometimes saved only the retried assignment plan.
  const path = join(f.run, "paseo-state.json");
  const legacy = JSON.parse(readFileSync(path, "utf8"));
  legacy.decisions.push({ ...legacy.decisions.at(-1), reviewPlan: next, review: "{}" });
  legacy.flow.history.push(structuredClone(legacy.flow.history.at(-1)));
  writeFileSync(path, JSON.stringify(legacy));
  expect(() =>
    f.send("missing", {
      tree,
      receipts: receipts(tree),
      reviewPlan: next,
      review: JSON.stringify({ "CP1-1": "changed\n" + reports["CP1-1"] }),
    }),
  ).toThrow(/completed required/);
  const fresh = reports["CP1-1"]
    .replace("reviewer required", "new required")
    .replace("CP1-1", "new")
    .replace("correctness", "data");
  f.send("pass", {
    tree,
    receipts: receipts(tree),
    reviewPlan: next,
    review: JSON.stringify({ ...reports, new: fresh }),
  });
  expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
});

test("recovery case · ordinary legacy recovery restores the first completed report across a conflicting save or dispute", () => {
  for (const dispute of [false, true])
    for (const replace of [false, true]) {
      const f = fixture();
      initPaseo(f.run, settings, ["CP1"]);
      f.send("pass", { tree });
      f.send("pass", { tree, receipts: receipts(tree) });
      f.send("pass", { tree, receipts: receipts(tree) });
      const original = review("CP1", 1, tree);
      const first = JSON.parse(original.review)["CP1-1"];
      const second = (name: string) =>
        first
          .replace("reviewer required", name + " required")
          .replace("CP1-1", name)
          .replace("correctness", "data");
      original.reviewPlan.assignments.push({
        mode: "required",
        reviewerRunId: "second",
        attempt: "second",
        scopes: [{ id: "data", focus: "data" }],
      });
      f.send("missing", { tree, receipts: receipts(tree), ...original });
      const path = join(f.run, "paseo-state.json");
      const legacy = JSON.parse(readFileSync(path, "utf8"));
      const changed = structuredClone(legacy.decisions.at(-1));
      if (replace)
        Object.assign(changed.reviewPlan.assignments[0], {
          attempt: "other",
          reviewerRunId: "other",
        });
      const wrong = replace
        ? { other: first.replace("reviewer required", "other required").replace("CP1-1", "other") }
        : { "CP1-1": "changed\n" + first };
      if (dispute) {
        const contested = structuredClone(legacy);
        const save = structuredClone(changed);
        const id = replace ? "other" : "CP1-1";
        save.review = JSON.stringify({
          [id]: Object.values(wrong)[0]!.replace("PASS", "NEEDS_CHANGES"),
          second: second("second"),
        });
        save.dispute = { attempt: id, reason: "Correctness disputed" };
        contested.decisions.push(save);
        contested.flow.history.push(structuredClone(contested.flow.history.at(-1)));
        writeFileSync(path, JSON.stringify(contested));
        const route = showPaseo(f.run, settings);
        expect(route.nextAction).toBe("adjudicate");
        const settle = (actor: string) => {
          const plan = structuredClone(save.reviewPlan);
          Object.assign(plan.assignments[0], { attempt: "retry", reviewerRunId: actor });
          const reply = first
            .replace("reviewer required", actor + " required")
            .replace("CP1-1", "retry");
          return f.send("pass", {
            tree,
            receipts: receipts(tree),
            reviewPlan: plan,
            review: JSON.stringify({ retry: reply, second: second("second") }),
          });
        };
        expect(() => settle("reviewer")).toThrow();
        expect(route.completedReviews?.map((x) => x.attempt)).toEqual(["second"]);
        expect(settle("independent").stage).toBe("deliver");
        expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
      }
      changed.review = JSON.stringify({
        ...wrong,
        ...(dispute ? { second: second("second").replace("PASS", "NEEDS_CHANGES") } : {}),
      });
      if (dispute) changed.dispute = { attempt: "second", reason: "Review scope disputed" };
      legacy.decisions.push(changed);
      legacy.flow.history.push(structuredClone(legacy.flow.history.at(-1)));
      writeFileSync(path, JSON.stringify(legacy));
      expect(showPaseo(f.run, settings).completedReviews).toContainEqual({
        attempt: "CP1-1",
        decisionIndex: 3,
      });
      const send = (restore: boolean) => {
        const reviewPlan = structuredClone(restore ? original.reviewPlan : changed.reviewPlan);
        Object.assign(reviewPlan.assignments[1], { attempt: "retry", reviewerRunId: "retry" });
        return f.send("pass", {
          tree,
          receipts: receipts(tree),
          reviewPlan,
          review: JSON.stringify({
            ...(restore ? { "CP1-1": first } : wrong),
            retry: second("retry"),
          }),
        });
      };
      expect(() => send(false)).toThrow(/completed required/);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(legacy);
      expect(send(true).stage).toBe("deliver");
      expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
    }
});

test("recovery case · partial legacy adjudication keeps the original grouped evidence for unaffected scopes", () => {
  const f = fixture();
  initPaseo(f.run, settings, ["CP1"]);
  f.send("pass", { tree });
  f.send("pass", { tree, receipts: receipts(tree) });
  f.send("pass", { tree, receipts: receipts(tree) });
  const saved = review("CP1", 1, tree);
  const pass = JSON.parse(saved.review)["CP1-1"];
  const assignment = (id: string) => ({
    attempt: id,
    reviewerRunId: id,
    mode: "required",
    scopes: [{ id, focus: id }],
  });
  const report = (id: string, scope = id) =>
    pass
      .replace("reviewer required", id + " required")
      .replace("CP1-1", id)
      .replace("correctness", scope);
  for (const overlap of [false, true]) {
    const path = join(f.run, "paseo-state.json");
    const baseState = JSON.parse(readFileSync(path, "utf8"));
    const first = structuredClone(saved);
    first.reviewPlan.assignments.push(assignment("storage"));
    if (overlap) f.send("missing", { tree, receipts: receipts(tree), ...first });
    const group = overlap ? "group" : "CP1-1";
    const grouped = overlap
      ? report("group", "correctness,data")
      : pass.replace("correctness", "correctness,data");
    const plan = structuredClone(first.reviewPlan);
    plan.assignments[0]!.scopes.push({ id: "data", focus: "data" });
    if (overlap) Object.assign(plan.assignments[0]!, { attempt: group, reviewerRunId: group });
    const legacy = JSON.parse(readFileSync(path, "utf8"));
    legacy.decisions.push({
      stage: "review",
      checkpoint: "CP1",
      round: 1,
      tree,
      outcome: "missing",
      receipts: receipts(tree),
      reviewPlan: plan,
      review: JSON.stringify({ [group]: grouped }),
    });
    legacy.flow.history.push({
      stage: "review",
      checkpoint: "CP1",
      round: 1,
      tree,
      outcome: "missing",
    });
    writeFileSync(path, JSON.stringify(legacy));
    const expected = [{ attempt: group, decisionIndex: overlap ? 4 : 3, scopes: ["data"] }];
    if (overlap) {
      const ordinary = structuredClone(first.reviewPlan);
      ordinary.assignments.push(assignment("data"));
      const supplement = (extra: Partial<Decision> = {}) =>
        f.send("pass", {
          tree,
          receipts: receipts(tree),
          reviewPlan: ordinary,
          review: JSON.stringify({
            "CP1-1": pass,
            storage: report("storage"),
            data: report("data"),
          }),
          ...extra,
        });
      expect(() => supplement()).toThrow(/grouped/);
      expect(showPaseo(f.run, settings).retainedReviews).toEqual(expected);
      expect(() =>
        f.send("missing", {
          tree,
          receipts: receipts(tree),
          reviewPlan: ordinary,
          retainedReviews: expected,
          review: JSON.stringify({
            "CP1-1": pass,
            storage: report("storage"),
            data: report("data").replace("PASS", "NEEDS_CHANGES"),
          }),
          dispute: { attempt: "data", reason: "Reopen completed data" },
        }),
      ).toThrow(/grouped/);
      expect(supplement({ retainedReviews: expected }).stage).toBe("deliver");
      expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
    }
    const conflict = structuredClone(legacy.decisions.at(-1));
    const split = review("CP1", 1, tree).reviewPlan;
    Object.assign(split.assignments[0]!, { attempt: "blocker", reviewerRunId: "blocker" });
    split.assignments.push(assignment("storage"), assignment("data"));
    conflict.reviewPlan = split;
    const siblings = { storage: report("storage"), data: report("data") };
    conflict.review = JSON.stringify({
      ...siblings,
      blocker: report("blocker", "correctness").replace("PASS", "NEEDS_CHANGES"),
    });
    conflict.dispute = { attempt: "blocker", reason: "Check interpretation" };
    legacy.decisions.push(conflict);
    legacy.flow.history.push(structuredClone(legacy.flow.history.at(-1)));
    writeFileSync(path, JSON.stringify(legacy));
    const proposal = structuredClone(split);
    Object.assign(proposal.assignments[0]!, { attempt: "retry", reviewerRunId: "retry" });
    const settle = (extra: Partial<Decision> = {}) =>
      f.send("pass", {
        tree,
        receipts: receipts(tree),
        reviewPlan: proposal,
        review: JSON.stringify({ ...siblings, retry: report("retry", "correctness") }),
        ...extra,
      });
    expect(() => settle()).toThrow(/grouped/);
    const { retainedReviews } = showPaseo(f.run, settings);
    expect(retainedReviews).toEqual(expected);
    expect(() => settle({ retainedReviews: [] })).toThrow(/grouped/);
    expect(settle({ retainedReviews: retainedReviews! }).stage).toBe("deliver");
    expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
    expect(JSON.parse(readFileSync(path, "utf8")).decisions[overlap ? 4 : 3].review).toContain(
      grouped.replaceAll("\n", "\\n"),
    );
    if (overlap) {
      // Older adjudication recorded only the group split directly by the
      // dispute. Replay still validates its original reference.
      const settled = JSON.parse(readFileSync(path, "utf8"));
      const before = settled.decisions[3];
      before.reviewPlan.assignments[0].scopes.push({ id: "policy", focus: "policy" });
      before.review = JSON.stringify({
        "CP1-1": pass.replace("correctness", "correctness,policy"),
      });
      settled.decisions.at(-1).retainedReviews = [
        { attempt: "CP1-1", decisionIndex: 3, scopes: ["policy"] },
      ];
      writeFileSync(path, JSON.stringify(settled));
      expect(showPaseo(f.run, settings).flow.stage).toBe("deliver");
      settled.decisions.at(-1).retainedReviews[0].attempt = "bogus";
      writeFileSync(path, JSON.stringify(settled));
      expect(() => showPaseo(f.run, settings)).toThrow(/grouped/);
    }
    writeFileSync(path, JSON.stringify(baseState));
  }
});
