import { test, expect, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLocalConfig } from "../../src/intake-task/repo-config.ts";
import {
  advance,
  correct,
  folder,
  recoverReview,
  type Delivery,
} from "../../src/workers/delivery.ts";
import { baselineTree, freeze, runCheck, validateChecks } from "../../src/workers/delivery-git.ts";
import { allowedPath } from "../../workers/herdr-submit.ts";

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
