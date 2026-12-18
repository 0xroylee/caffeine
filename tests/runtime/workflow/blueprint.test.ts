import { expect, test } from "bun:test";
import { Effect } from "effect";
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { resolveConfigEffect, resolveLocalConfig } from "../../../packages/core/src/intake-task/repo-config.ts";
import {
  defaultBlueprint,
  resolveBlueprint,
  validateBlueprint,
} from "../../../packages/core/src/workflow/blueprint.ts";

const workers = ["coordinator-long", "build", "review"];
const edge = (pass: string, fail?: string, missing?: string) => [
  { stage: pass, when: "pass" },
  ...(fail ? [{ stage: fail, when: "fail" }] : []),
  ...(missing ? [{ stage: missing, when: "missing" }] : []),
];
const stage = (action: string, to: unknown, extra: Record<string, unknown> = {}) => ({
  worker:
    action === "review"
      ? "review"
      : ["checks", "qa", "deliver"].includes(action)
        ? "coordinator-long"
        : "build",
  prompt: "instructions",
  to,
  "x-caffeine": { action, ...extra },
});
const fixture = () => ({
  worker: "coordinator-long",
  start: { to: "build" },
  stages: {
    build: stage("build", "checks"),
    checks: stage("checks", edge("qa", "fix")),
    qa: stage("qa", edge("review", "fix"), { check: "unit" }),
    review: stage("review", edge("deliver", "fix", "review")),
    fix: stage("fix", "checks"),
    deliver: stage("deliver", "end"),
  },
});
const resolve = (value: unknown) => resolveBlueprint(value, ["unit"], workers);

test("resolves deterministic default and custom graphs", () => {
  expect(resolveBlueprint(undefined, [], [])).toEqual(defaultBlueprint);
  const input = fixture();
  const result = resolve(input);
  expect(result.stages.qa?.check).toBe("unit");
  expect(result.stages.review?.next.missing).toBe("review");
  const reordered = {
    ...input,
    stages: Object.fromEntries(Object.entries(input.stages).reverse()),
  };
  expect(resolve(reordered).digest).toBe(result.digest);
  expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
});
test("rejects unsafe and unsupported graphs", () => {
  const cases: ((x: ReturnType<typeof fixture>) => void)[] = [
    (x) => {
      x.stages.build.to = "review";
    },
    (x) => {
      x.stages.build.to = "build";
    },
    (x) => {
      x.stages.fix.to = "build";
    },
    (x) => {
      x.stages.review.to = edge("deliver", "fix", "deliver");
    },
    (x) => {
      x.stages.qa.to = edge("review", "deliver");
    },
    (x) => {
      Object.assign(x.stages.qa["x-caffeine"], { check: "other" });
    },
    (x) => {
      x.stages.build.worker = "missing";
    },
    (x) => {
      x.stages.deliver.to = "missing";
    },
    (x) => {
      Object.assign(x.stages.build, { command: "rm -rf /" });
    },
    (x) => {
      Object.assign(x.stages.build, { prompt: { file: "prompt.md" } });
    },
    (x) => {
      x.stages.checks.to = edge("qa", "fix", "checks");
    },
  ];
  for (const change of cases) {
    const x = fixture();
    change(x);
    expect(() => resolve(x)).toThrow();
  }
});

test("pins custom blueprint only when configured, against effective checks in local and Paseo", () => {
  const base = "a".repeat(40),
    folder = "b".repeat(40),
    factoryId = "c".repeat(40),
    leadId = "d".repeat(40),
    buildId = "e".repeat(40),
    reviewId = "f".repeat(40);
  const tree =
    [
      `040000 tree ${folder}\t.caffeine`,
      `100644 blob ${factoryId}\t.caffeine/factory.yaml`,
      `040000 tree ${folder}\t.caffeine/workers`,
      `040000 tree ${folder}\t.caffeine/workers/coordinator-long`,
      `100644 blob ${leadId}\t.caffeine/workers/coordinator-long/worker.md`,
      `040000 tree ${folder}\t.caffeine/workers/build`,
      `100644 blob ${buildId}\t.caffeine/workers/build/worker.md`,
      `040000 tree ${folder}\t.caffeine/workers/review`,
      `100644 blob ${reviewId}\t.caffeine/workers/review/worker.md`,
    ].join("\0") + "\0";
  const factory =
    'schemaVersion: "0.1"\nname: fixture\nrepositories: []\nworkerDefaults: {model: auto}\n';
  const mock =
    (withBlueprint: boolean, policy?: unknown) =>
    (_repo: string, ...args: string[]) =>
      Effect.succeed(
        args[0] === "ls-tree"
          ? tree
          : args[0] === "cat-file" && args[1] === "-t"
            ? "commit"
            : args[2] === factoryId
              ? factory +
                (withBlueprint ? "blueprint: " + JSON.stringify(fixture()) + "\n" : "") +
                (policy === undefined
                  ? ""
                  : "x-caffeine: " + JSON.stringify({ workflowPolicy: policy }) + "\n")
              : args[2] === leadId
                ? "---\nworkerRole: foreman\n---\n"
                : "---\n---\n",
      );
  const task = { requiredChecks: ["unit"] };
  const local = resolveLocalConfig("repo", base, task, mock(true) as never);
  const paseo = Effect.runSync(resolveConfigEffect("repo", base, task, mock(true) as never));
  expect(local.blueprint).toEqual(paseo.blueprint);
  expect(local.blueprint?.stages.qa?.check).toBe("unit");
  expect(local.required_checks).toEqual(["unit"]);
  expect(() =>
    resolveLocalConfig("repo", base, { requiredChecks: [] }, mock(true) as never),
  ).toThrow("effective required checks");
  expect(
    Effect.runSync(resolveConfigEffect("repo", base, task, mock(false) as never)),
  ).not.toHaveProperty("blueprint");
  const legacy = Effect.runSync(resolveConfigEffect("repo", base, task, mock(false) as never));
  expect(JSON.stringify(legacy)).toBe(
    JSON.stringify({
      schemaVersion: 2,
      baseline_commit: base,
      settings_tree: folder,
      required_checks: ["unit"],
      models: {},
    }),
  );
  const acceptance = {
    supported: ["CLI files"],
    invariants: ["On failure nothing persists"],
    excluded: ["Network shares"],
  };
  const policy = {
    acceptance,
    review: { parallel: true, maxReviewers: 3 },
    recovery: { maxAttempts: 20, maxReviewRounds: 4, repeatedFailure: "replan" },
    checkpoints: { strategy: "adaptive" },
  };
  const taskBoundary = { supported: ["SQLite"], invariants: ["Rollback the whole file"] };
  expect(
    resolveLocalConfig("repo", base, task, mock(false, policy) as never).workflow_policy
      ?.acceptance,
  ).toEqual(acceptance);
  const overrides = {
    acceptance: taskBoundary,
    review: { parallel: false },
    recovery: { reviewRoundsBeforeInvestigation: 3 },
    delivery: { target: "pr" },
  } as const;
  const merged = {
    acceptance: taskBoundary,
    review: { parallel: false, maxReviewers: 3 },
    recovery: {
      maxAttempts: 20,
      maxReviewRounds: 4,
      repeatedFailure: "replan",
      reviewRoundsBeforeInvestigation: 3,
    },
    checkpoints: { strategy: "adaptive" },
    delivery: { target: "pr" },
  } as const;
  const taskWithPolicy = { ...task, workflowPolicy: overrides };
  expect(
    resolveLocalConfig("repo", base, taskWithPolicy, mock(false, policy) as never).workflow_policy,
  ).toEqual(merged);
  expect(
    Effect.runSync(resolveConfigEffect("repo", base, taskWithPolicy, mock(false, policy) as never))
      .workflow_policy,
  ).toEqual(merged);
  expect(
    resolveLocalConfig(
      "repo",
      base,
      { ...task, workflowPolicy: { delivery: { target: "local" } } },
      mock(false) as never,
    ).workflow_policy?.delivery?.target,
  ).toBe("local");
  expect(() =>
    Effect.runSync(
      resolveConfigEffect(
        "repo",
        base,
        { ...task, workflowPolicy: { delivery: { target: "local" } } },
        mock(false) as never,
      ),
    ),
  ).toThrow("local-only");
  expect(() =>
    resolveLocalConfig(
      "repo",
      base,
      { ...task, runtime: "herdr", workflowPolicy: { delivery: { target: "pr" } } },
      mock(false) as never,
    ),
  ).toThrow("Herdr");
  for (const bad of [
    null,
    { review: { parallel: "yes" } },
    { review: { maxReviewers: 0 } },
    { review: { maxReviewers: 4 } },
    { acceptance: { supported: [], invariants: ["Stable"] } },
    { acceptance: { supported: ["CLI"] } },
    { acceptance: { supported: ["CLI"], invariants: ["   "] } },
    { acceptance: { supported: ["CLI"], invariants: ["Stable"], excluded: ["x", "x"] } },
    { acceptance: { supported: ["CLI"], invariants: ["Stable"], optOut: true } },
    { recovery: { maxReviewRounds: 0 } },
    { recovery: { maxReviewRounds: 1.5 } },
    { recovery: { maxAttempts: 1001 } },
    { recovery: { maxAttempts: 1.5 } },
    { recovery: { reviewRoundsBeforeInvestigation: 0 } },
    { recovery: { repeatedFailure: "continue" } },
    { checkpoints: { strategy: "automatic" } },
    { delivery: { target: "merge" } },
    { review: { unknown: true } },
    { unexpected: {} },
  ]) {
    expect(() =>
      resolveLocalConfig(
        "repo",
        base,
        { ...task, workflowPolicy: bad } as never,
        mock(false) as never,
      ),
    ).toThrow();
    expect(() => resolveLocalConfig("repo", base, task, mock(false, bad) as never)).toThrow();
  }
  expect(
    resolveLocalConfig(
      "repo",
      base,
      {
        ...task,
        workflowPolicy: { recovery: { maxAttempts: 1000, reviewRoundsBeforeInvestigation: 100 } },
      },
      mock(false) as never,
    ).workflow_policy?.recovery?.maxAttempts,
  ).toBe(1000);
});

test("validates persisted graphs and rejects digest, shape, role and check tampering", () => {
  const valid = resolve(fixture());
  expect(() => validateBlueprint(valid, ["unit"])).not.toThrow();
  expect(() => validateBlueprint(defaultBlueprint, [])).not.toThrow();
  expect(() => validateBlueprint(valid, [])).toThrow();
  const changed = structuredClone(valid);
  changed.stages.build!.prompt = "changed";
  expect(() => validateBlueprint(changed, ["unit"])).toThrow("digest");
  const role = fixture();
  role.stages.review.worker = "build";
  expect(() => resolve(role)).toThrow("incompatible");
  const extra = structuredClone(valid);
  Object.assign(extra.stages.build!, { command: "bad" });
  expect(() => validateBlueprint(extra, ["unit"])).toThrow("unsupported");
  const missing = structuredClone(valid);
  delete missing.stages.review!.next.missing;
  expect(() => validateBlueprint(missing, ["unit"])).toThrow();
});

test("published task schema accepts policy and rejects out-of-range values", () => {
  const schema = JSON.parse(
    readFileSync(
      new URL("../../../skills/intake-task/references/task-settings.schema.json", import.meta.url),
      "utf8",
    ),
  );
  const validate = new Ajv2020({ strict: false }).compile(schema);
  expect(
    validate({
      requiredChecks: [],
      workflowPolicy: {
        acceptance: { supported: ["CLI"], invariants: ["No partial writes"], excluded: [] },
        review: { parallel: true, maxReviewers: 3 },
        recovery: {
          maxReviewRounds: 3,
          maxAttempts: 1000,
          reviewRoundsBeforeInvestigation: 100,
          repeatedFailure: "replan",
        },
        checkpoints: { strategy: "explicit" },
        delivery: { target: "local" },
      },
    }),
  ).toBe(true);
  expect(validate({ requiredChecks: [], workflowPolicy: { review: { maxReviewers: 4 } } })).toBe(
    false,
  );
  expect(
    validate({
      requiredChecks: [],
      workflowPolicy: { acceptance: { supported: ["CLI"], invariants: [" "] } },
    }),
  ).toBe(false);
  expect(
    validate({ requiredChecks: [], workflowPolicy: { recovery: { maxReviewRounds: 1001 } } }),
  ).toBe(false);
  expect(validate({ requiredChecks: [], workflowPolicy: { recovery: { maxAttempts: 1.5 } } })).toBe(
    false,
  );
  expect(
    validate({ requiredChecks: [], workflowPolicy: { delivery: { target: "pr", unknown: true } } }),
  ).toBe(false);
});
