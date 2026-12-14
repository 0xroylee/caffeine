import { test, expect, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLocalConfig } from "../../src/intake-task/repo-config.ts";
import {
  advance,
  correct,
  folder,
  recoverReview,
  recordProgress,
  type Delivery,
} from "../../src/workers/delivery.ts";
import { baselineTree, freeze, runCheck, validateChecks } from "../../src/workers/delivery-git.ts";
import { allowedPath } from "../../workers/herdr-submit.ts";
import { createWorkflow } from "../../src/workflow/engine.ts";
import { resolveBlueprint } from "../../src/workflow/blueprint.ts";

const clean: string[] = [];
afterEach(() => {
  for (const path of clean.splice(0)) rmSync(path, { recursive: true, force: true });
});
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bean-local-")));
  clean.push(dir);
  const repo = join(dir, "repo"),
    run = join(dir, "evidence");
  mkdirSync(repo);
  mkdirSync(run);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  git("init", "--quiet", "--template=");
  git("commit", "--allow-empty", "-qm", "base");
  const baseline = git("rev-parse", "HEAD");
  const settings = resolveLocalConfig(repo, baseline, {
    runtime: "herdr",
    requiredChecks: ["greet"],
    reviewScopes: [
      { id: "data", mode: "required", focus: "No duplicates" },
      { id: "style", mode: "advisory" },
      { id: "arch", mode: "disabled" },
    ],
  });
  const s: Delivery = {
    id: "test",
    repo,
    baseline,
    inputTree: baselineTree(repo, baseline),
    settings,
    run,
    round: 1,
    phase: "preflight",
    brief: "Greet",
    profile: {
      backend: "herdr",
      enabled: true,
      provider: "local",
      model: "reply",
      tools: ["read", "write"],
      session: "test",
      configRoot: dir,
      startTimeoutMs: 1000,
    },
    panes: { implementer: "w1:p1", reviewer: "w2:p1" },
    receipts: [],
    checks: { greet: ["node", "-e", "process.exit(0)"] },
  };
  return { s, git };
}

test("preflight requires both replies and independent native identities", async () => {
  const { s } = setup();
  await advance(s, async () => undefined);
  expect(s.phase).toBe("preflight");
  await expect(
    advance(s, async () => ({ actor: { job: "a", session: "one" }, reply: "READY" })),
  ).rejects.toThrow(/acknowledgement/);
  const ready = async (_: unknown, role: string, _owner: unknown, key: string) => ({
    actor: { job: role, session: "same" },
    reply: "READY " + key,
  });
  await advance(s, ready);
  await expect(advance(s, ready)).rejects.toThrow(/distinct/);
});

async function build(s: Delivery) {
  s.phase = "build";
  s.implementer = { job: "build", session: "one" };
  s.reviewer = { job: "review", session: "two" };
  await advance(s, async (_, role, owner, key) => {
    expect(role).toBe("implementer");
    writeFileSync(join(s.repo, "hello"), "Hello " + s.round);
    return { actor: owner!, reply: "STATUS: SUCCESS " + key };
  });
  await advance(s);
}

test("check failures stop before review and consume the same correction budget", async () => {
  const { s } = setup();
  s.checks.greet = ["node", "-e", "process.exit(1)"];
  for (let i = 1; i <= 3; i++) {
    await build(s);
    expect(s.result?.verdict).toBe("NEEDS_CHANGES");
    expect(s.plan).toBeUndefined();
    if (i < 3) correct(s, "Fix check");
  }
  expect(() => correct(s, "Retry")).toThrow(/exhausted/);
});

test("save the review assignment before dispatch and reject a stale report", async () => {
  const { s, git } = setup();
  await build(s);
  expect(git("status", "--porcelain")).toBe("?? hello");
  await advance(s);
  const assignment = s.plan!.assignments[0]!;
  expect(assignment.scopes.map((x) => x.id)).toEqual(["correctness", "data"]);
  expect(Object.keys(s.plan!.skipped!)).toEqual(["style"]);
  const attempt = assignment.attempt;
  await advance(s, async () => undefined);
  expect(s.plan!.assignments[0]!.attempt).toBe(attempt);
  await advance(s, async (_, role, owner, key, prompt) => {
    expect(role).toBe("reviewer");
    expect(key).toBe(attempt);
    return {
      actor: owner!,
      reply: prompt
        .slice(prompt.indexOf("Review-assignment:"))
        .replace(attempt, "stale")
        .replace("<decision>", "PASS"),
    };
  });
  expect(s.result?.verdict).toBe("INSUFFICIENT_EVIDENCE");
  expect(existsSync(join(folder(s), attempt + ".json"))).toBe(true);
  const tree = s.tree,
    receipts = s.receipts;
  recoverReview(s);
  expect(s.plan!.assignments[0]!.attempt).not.toBe(attempt);
  expect(s.round).toBe(1);
  expect(s.tree).toBe(tree);
  expect(s.receipts).toBe(receipts);
  await advance(s, async (_, role, owner, _key, prompt) => {
    expect(role).toBe("reviewer");
    return {
      actor: owner!,
      reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
      missingRead: true,
    };
  });
  expect(s.result?.verdict).toBe("INSUFFICIENT_EVIDENCE");
  recoverReview(s);
  await advance(s, async (_, role, owner, _key, prompt) => {
    expect(role).toBe("reviewer");
    return {
      actor: owner!,
      reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
    };
  });
  expect(s.result?.verdict).toBe("PASS");
  expect(() => recoverReview(s)).toThrow(/No incomplete review/);
});

test("a different diff or working tree cannot reuse frozen evidence", async () => {
  const { s } = setup();
  await build(s);
  await advance(s);
  writeFileSync(join(folder(s), "candidate.diff"), "forged");
  await expect(advance(s)).rejects.toThrow(/review diff/);
  writeFileSync(join(s.repo, "hello"), "changed");
  await expect(advance(s)).rejects.toThrow(/changed after freeze/);
});

test("check commands must match the pin and cannot replay an unknown result or change the candidate", () => {
  const { s } = setup();
  for (const input of [{}, { greet: [] }, { greet: ["node"], other: ["node"] }])
    expect(() => validateChecks(["greet"], input)).toThrow(/explicit argv/);
  const tree = freeze(s);
  writeFileSync(join(s.run, "check-0.log"), "unknown");
  expect(() => runCheck(s, tree, "greet", s.checks.greet!, s.run, 0)).toThrow(/EEXIST/);
  expect(() =>
    runCheck(
      s,
      tree,
      "greet",
      ["node", "-e", "require('fs').writeFileSync('artifact','unexpected')"],
      s.run,
      1,
    ),
  ).toThrow(/changed after freeze/);
});

test("managed file tools reject external, symlink and restricted paths", () => {
  const { s } = setup();
  symlinkSync(s.run, join(s.repo, "outside"));
  for (const name of [
    "../outside",
    s.run,
    "outside/any",
    ".git/config",
    "nested/.ENV.local",
    "~/private",
    "@/tmp/a",
  ])
    expect(allowedPath(s.repo, name)).toBe(false);
  expect(allowedPath(s.repo, "new/file")).toBe(true);
});

test("parallel assignments keep valid reports and recover only the incomplete reviewer", async () => {
  const { s } = setup();
  s.reviewerPanes = ["w2:p1", "w3:p1", "w4:p1"];
  s.reviewers = [
    { job: "review1", session: "two" },
    { job: "review2", session: "three" },
    { job: "review3", session: "four" },
  ];
  s.advisoryReviewer = s.reviewers[2]!;
  await build(s);
  await advance(s);
  expect(s.plan!.assignments.map((a) => [a.mode, a.scopes.map((scope) => scope.id)])).toEqual([
    ["required", ["correctness"]],
    ["required", ["data"]],
    ["advisory", ["style"]],
  ]);
  const attempts = s.plan!.assignments.map((a) => a.attempt);
  const seen: string[] = [];
  await advance(s, async (_, _role, owner, key, prompt) => {
    seen.push(key);
    const decision =
      owner!.job === "review2"
        ? "INSUFFICIENT_EVIDENCE"
        : owner!.job === "review3"
          ? "NEEDS_CHANGES"
          : "PASS";
    return {
      actor: owner!,
      reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", decision),
    };
  });
  expect(seen.length).toBe(3);
  expect(s.result?.verdict).toBe("INSUFFICIENT_EVIDENCE");
  recoverReview(s);
  expect(s.plan!.assignments[0]!.attempt).toBe(attempts[0]!);
  expect(s.plan!.assignments[1]!.attempt).not.toBe(attempts[1]);
  expect(s.plan!.assignments[2]!.attempt).toBe(attempts[2]!);
  const retried: string[] = [];
  await advance(s, async (_, _role, owner, key, prompt) => {
    retried.push(key);
    return {
      actor: owner!,
      reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
    };
  });
  expect(retried).toEqual([s.plan!.assignments[1]!.attempt]);
  expect(s.result?.verdict).toBe("PASS");
});

test("engine advances through two checkpoints on separately frozen trees", async () => {
  const { s } = setup();
  s.goals = ["First goal", "Second goal"];
  s.workflow = createWorkflow({
    checkpoints: ["CP1", "CP2"],
    runtime: "herdr",
    target: "local",
    requiredChecks: s.settings.required_checks,
  });
  s.attempts = 1;
  s.implementer = { job: "build", session: "one" };
  s.reviewer = { job: "review", session: "two" };
  s.phase = "build";
  const worker: typeof import("../../src/workers/delivery-worker.ts").turn = async (
    _,
    role,
    owner,
    key,
    prompt,
  ) => {
    if (role === "reviewer")
      return {
        actor: owner!,
        reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
      };
    if (!key.endsWith(":plan"))
      writeFileSync(join(s.repo, "hello"), "checkpoint " + s.workflow!.index);
    return { actor: owner!, reply: "STATUS: SUCCESS " + key };
  };
  recordProgress(s);
  for (let i = 0; i < 20 && !s.result; i++) {
    await advance(s, worker);
    recordProgress(s);
  }
  expect(s.result?.verdict).toBe("PASS");
  expect(s.workflow!.index).toBe(1);
  expect(s.completedReviews && Object.keys(s.completedReviews)).toEqual(["CP1", "CP2"]);
  expect(s.workflow!.stage).toBe("end");
});

test("advisory preflight and reports never delay required decisions", async () => {
  const { s } = setup();
  s.reviewerPanes = ["w2:p1", "w3:p1"];
  const preflight = async (
    plan: import("../../src/workers/delivery-worker.ts").WorkerPlan,
    role: string,
    _owner: unknown,
    key: string,
  ) => {
    if (role === "reviewer" && plan.panes.reviewer === "w3:p1") return new Promise<never>(() => {});
    return { actor: { job: role, session: role }, reply: "READY " + key };
  };
  const bounded = async (work: Promise<unknown>) =>
    Promise.race([
      work,
      new Promise((_, reject) => setTimeout(() => reject(new Error("advisory blocked")), 1000)),
    ]);
  await bounded(advance(s, preflight));
  await bounded(advance(s, preflight));
  expect(s.phase).toBe("build");
  expect(s.reviewers).toHaveLength(1);

  for (const kind of ["pending", "throws", "malformed", "missing-read", "failed"]) {
    const fixture = setup().s;
    fixture.reviewerPanes = ["w2:p1", "w3:p1"];
    fixture.reviewers = [
      { job: "required", session: "two" },
      { job: "advisory", session: "three" },
    ];
    fixture.advisoryReviewer = fixture.reviewers[1]!;
    await build(fixture);
    await advance(fixture);
    await bounded(
      advance(fixture, async (_, _role, owner, _key, prompt) => {
        if (owner!.job === "advisory") {
          if (kind === "pending") return new Promise<never>(() => {});
          if (kind === "throws") throw new Error("unavailable");
          const reply =
            kind === "malformed"
              ? "malformed"
              : prompt
                  .slice(prompt.indexOf("Review-assignment:"))
                  .replace("<decision>", kind === "failed" ? "NEEDS_CHANGES" : "PASS");
          return { actor: owner!, reply, missingRead: kind === "missing-read" };
        }
        return {
          actor: owner!,
          reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
        };
      }),
    );
    expect(fixture.result?.verdict).toBe("PASS");
  }
});

test("QA failures consume attempt budget without consuming review rounds", async () => {
  const { s } = setup();
  const node = (action: string, to: unknown, check?: string) => ({
    worker:
      action === "build" || action === "fix"
        ? "build"
        : action === "review"
          ? "review"
          : "coordinator-long",
    prompt: "Custom " + action,
    to,
    "x-coffee-bean": { action, ...(check ? { check } : {}) },
  });
  const edges = (pass: string) => [
    { stage: pass, when: "pass" },
    { stage: "fix", when: "fail" },
  ];
  const blueprint = resolveBlueprint(
    {
      worker: "coordinator-long",
      start: { to: "build" },
      stages: {
        build: node("build", "checks"),
        checks: node("checks", edges("qa")),
        qa: node("qa", edges("review"), "greet"),
        review: node("review", [...edges("deliver"), { stage: "review", when: "missing" }]),
        fix: node("fix", "checks"),
        deliver: node("deliver", "end"),
      },
    },
    ["greet"],
    ["build", "review", "coordinator-long"],
  );
  s.goals = ["QA goal"];
  s.workflow = createWorkflow({
    blueprint,
    checkpoints: ["CP1"],
    runtime: "herdr",
    target: "local",
    requiredChecks: ["greet"],
  });
  s.attempts = 1;
  s.maxAttempts = 6;
  s.implementer = { job: "build", session: "one" };
  s.reviewer = { job: "review", session: "two" };
  s.phase = "build";
  s.checks.greet = ["node", "-e", "process.exit(1)"];
  const worker: typeof import("../../src/workers/delivery-worker.ts").turn = async (
    _,
    role,
    owner,
    key,
    prompt,
  ) => {
    if (role === "reviewer") {
      expect(prompt).toContain("Custom qa");
      return {
        actor: owner!,
        reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
      };
    }
    writeFileSync(join(s.repo, "hello"), "attempt " + s.attempts);
    return { actor: owner!, reply: "STATUS: SUCCESS " + key };
  };
  for (let attempt = 1; attempt <= 4; attempt++) {
    while (!s.result) await advance(s, worker);
    expect(s.result.verdict).toBe("NEEDS_CHANGES");
    expect(s.workflow.round).toBe(1);
    expect(s.workflow.history.at(-1)?.stage).toBe("qa");
    correct(s, "Fix QA");
  }
  s.checks.greet = ["node", "-e", "process.exit(0)"];
  while (!s.result) await advance(s, worker);
  expect(s.result.verdict).toBe("PASS");
  expect(s.attempts).toBe(5);
  expect(s.round).toBe(1);
});

test("sequential policy sends one required review at a time and records optional skips", async () => {
  const { s } = setup();
  const policy = { review: { parallel: false, maxReviewers: 2 } };
  s.settings.workflow_policy = policy;
  s.workflow = createWorkflow({
    checkpoints: ["CP1"],
    runtime: "herdr",
    target: "local",
    requiredChecks: s.settings.required_checks,
    policy,
  });
  s.reviewerPanes = ["w2:p1", "w3:p1"];
  s.reviewers = [
    { job: "r1", session: "two" },
    { job: "r2", session: "three" },
  ];
  s.implementer = { job: "builder", session: "one" };
  s.phase = "build";
  s.goals = ["greeting"];
  const seen: string[] = [];
  for (let i = 0; i < 12 && !s.result; i++) {
    const before = seen.length;
    await advance(s, async (_, role, owner, key, prompt) => {
      if (role === "implementer") {
        if (!key.endsWith(":plan")) writeFileSync(join(s.repo, "hello"), "hello");
        return { actor: owner!, reply: "STATUS: SUCCESS " + key };
      }
      seen.push(owner!.job);
      return {
        actor: owner!,
        reply: prompt.slice(prompt.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
      };
    });
    expect(seen.length - before).toBeLessThanOrEqual(1);
  }
  expect(s.plan?.skipped?.style).toMatch(/Sequential/);
  expect(seen).toEqual(["r1", "r2"]);
  expect(s.result?.verdict).toBe("PASS");
});

test("resuming a legacy turn preserves the exact build and review prompt bytes", async () => {
  const { s } = setup();
  s.implementer = { job: "build", session: "one" };
  s.reviewer = { job: "review", session: "two" };
  s.phase = "build";
  await advance(s, async (_, role, _owner, key, prompt) => {
    expect(role).toBe("implementer");
    expect(key).toBe(s.id + ":build:1");
    expect(prompt).toBe(
      [
        "Implement only the confirmed task in this checkout. Use only project files within scope. Never touch Git metadata, host files or secrets. The coordinator runs checks.",
        s.brief,
        "",
        "Summarize the edits. Only on success end with the exact line STATUS: SUCCESS " + key,
      ].join("\n"),
    );
    return undefined;
  });
  await build(s);
  await advance(s);
  let checked = false;
  await advance(s, async (_, role, _owner, key, prompt) => {
    expect(role).toBe("reviewer");
    expect(key).toBe(s.plan!.assignments[0]!.attempt);
    expect(prompt).toContain(
      "Confirmed task:\n" + s.brief + "\nRequired checks: " + JSON.stringify(s.receipts),
    );
    expect(prompt).not.toContain("Checkpoint goal:");
    expect(prompt).not.toContain("hardening");
    checked = true;
    return undefined;
  });
  expect(checked).toBe(true);
});

test("Herdr shares the acceptance boundary with each role and preserves a capped rejection", async () => {
  const { s } = setup();
  s.workflow = createWorkflow({
    checkpoints: ["CP1"],
    runtime: "herdr",
    target: "local",
    requiredChecks: s.settings.required_checks,
    policy: {
      acceptance: {
        supported: ["Local files"],
        invariants: ["Preserve prior counts"],
        excluded: ["Remote shares"],
      },
      recovery: { maxReviewRounds: 1 },
    },
  });
  s.goals = ["Greet"];
  s.phase = "build";
  s.attempts = 1;
  s.implementer = { job: "build", session: "one" };
  s.reviewer = { job: "review", session: "two" };
  const roles = new Set<string>();
  const worker: typeof import("../../src/workers/delivery-worker.ts").turn = async (
    _,
    role,
    owner,
    key,
    prompt,
  ) => {
    for (const text of ["Local files", "Preserve prior counts", "Remote shares"])
      expect(prompt).toContain(text);
    roles.add(role === "reviewer" ? role : key.endsWith(":plan") ? "plan" : "build");
    if (role === "reviewer") {
      expect(prompt).toContain("hardening");
      return {
        actor: owner!,
        reply: prompt
          .slice(prompt.indexOf("Review-assignment:"))
          .replace("<decision>", "NEEDS_CHANGES"),
      };
    }
    if (!key.endsWith(":plan")) writeFileSync(join(s.repo, "hello"), "Hello");
    return { actor: owner!, reply: "STATUS: SUCCESS " + key };
  };
  for (let i = 0; i < 12 && !s.result; i++) await advance(s, worker);
  expect(roles).toEqual(new Set(["plan", "build", "reviewer"]));
  expect(s.result?.verdict).toBe("NEEDS_CHANGES");
  const before = JSON.stringify(s);
  expect(() => correct(s, "retry")).toThrow(/Review round limit/);
  expect(JSON.stringify(s)).toBe(before);
});

test("large Herdr assignments keep all criteria within the job limit across resume", async () => {
  const { s } = setup();
  s.brief = "b".repeat(8000);
  const acceptance = {
    supported: Array.from({ length: 8 }, (_, i) => String(i) + "a".repeat(6501)),
    invariants: ["x"],
  };
  s.workflow = createWorkflow({
    checkpoints: ["CP1"],
    runtime: "herdr",
    target: "local",
    requiredChecks: s.settings.required_checks,
    policy: { acceptance },
  });
  s.goals = ["Greet"];
  s.phase = "build";
  s.attempts = 1;
  s.implementer = { job: "build", session: "one" };
  s.reviewer = { job: "review", session: "two" };
  let first = "";
  const worker: typeof import("../../src/workers/delivery-worker.ts").turn = async (
    _,
    role,
    owner,
    key,
    prompt,
  ) => {
    expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(12_000);
    const file = prompt.match(/^Assignment file: (.+)$/m)![1]!;
    const count = Number(prompt.match(/^Assignment parts: (\d+)/m)?.[1]);
    expect(count).toBeGreaterThan(1);
    const body = Array.from({ length: count }, (_, i) => {
      const part = readFileSync(file.replace(/-1\.txt$/, "-" + (i + 1) + ".txt"), "utf8");
      expect(Buffer.byteLength(part)).toBeLessThan(51200);
      return part;
    }).join("");
    expect(body).toContain(s.brief);
    expect(body).toContain(JSON.stringify(acceptance));
    if (!first) {
      first = file;
      return;
    }
    if (key.endsWith(":plan")) expect(file).toBe(first);
    else if (role === "reviewer") {
      expect(prompt).toContain("Diff: " + join(folder(s), "candidate.diff"));
      return {
        actor: owner!,
        reply: body.slice(body.indexOf("Review-assignment:")).replace("<decision>", "PASS"),
      };
    } else writeFileSync(join(s.repo, "hello"), "Hello");
    return { actor: owner!, reply: "STATUS: SUCCESS " + key };
  };
  await advance(s, worker);
  const missed = structuredClone(s);
  await advance(missed, async (_, _role, owner, key) => ({
    actor: owner!,
    reply: "STATUS: SUCCESS " + key,
    missingRead: true,
  }));
  expect(missed.result?.verdict).toBe("INSUFFICIENT_EVIDENCE");
  const original = readFileSync(first, "utf8");
  writeFileSync(first, "changed");
  await expect(advance(s, worker)).rejects.toThrow(/assignment changed/i);
  writeFileSync(first, original);
  for (let i = 0; i < 12 && !s.result; i++) await advance(s, worker);
  expect(s.result?.verdict).toBe("PASS");
});
