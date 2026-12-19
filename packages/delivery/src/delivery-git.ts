import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitEnv } from "@caffeine/core/intake-task/repo-config";
import { Refused } from "@caffeine/core/jobs/runtime";

export type Checks = Record<string, string[]>;
export type Candidate = { repo: string; baseline: string; run: string };
export function validateChecks(ids: string[], checks: Checks) {
  if (
    !ids.length ||
    !checks ||
    typeof checks !== "object" ||
    Array.isArray(checks) ||
    ids.length !== Object.keys(checks).length ||
    !ids.every(
      (id) =>
        Object.hasOwn(checks, id) &&
        Array.isArray(checks[id]) &&
        checks[id]!.length &&
        checks[id]![0]?.trim() &&
        checks[id]!.every((arg) => typeof arg === "string" && !arg.includes("\0")),
    )
  )
    throw new Refused(
      "Supply an explicit argv array per required check, with at least one check and no extra commands.",
    );
}

export function deliveryGit(repo: string, args: string[], overrides?: NodeJS.ProcessEnv) {
  return execFileSync("git", ["-C", repo, ...args], {
    env: { ...gitEnv(), ...overrides },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
const git = (repo: string, ...args: string[]) => deliveryGit(repo, args);
export function baselineTree(repo: string, baseline: string) {
  return git(repo, "rev-parse", baseline + "^{tree}").trim();
}

export function verifyBaseline({ repo, baseline }: Candidate) {
  if (
    git(repo, "rev-parse", "HEAD").trim() !== baseline ||
    git(repo, "diff", "--cached", "--name-only", "HEAD")
  )
    throw new Refused(
      "HEAD or the real Git index changed. Keep the original checkout and reconcile before continuing.",
    );
}

// Include new files in the reviewed tree without touching the user's staging area.
export function freeze(candidate: Candidate) {
  const { repo, baseline, run } = candidate;
  verifyBaseline(candidate);
  const tmp = mkdtempSync(join(run, "index-"));
  try {
    const env = { ...gitEnv(), GIT_INDEX_FILE: join(tmp, "index") };
    const index = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], {
        env,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
    index("read-tree", baseline);
    const changes = index("ls-files", "--modified", "--others", "--exclude-standard", "-z").split(
      "\0",
    );
    if (
      changes.some((path) =>
        path
          .split("/")
          .some((name) => name.toLowerCase().startsWith(".env") && name !== ".env.sample"),
      )
    )
      throw new Refused("The candidate contains a restricted environment file.");
    index("add", "-A", "--", ".");
    const tree = index("write-tree").trim();
    if (index("diff", "--name-only", "--ignore-submodules=none"))
      throw new Refused("Unstable working tree or dirty submodule.");
    return tree;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
export function assertFrozen(candidate: Candidate, tree: string) {
  if (freeze(candidate) !== tree)
    throw new Refused(
      "Candidate changed after freeze. The earlier evidence cannot pass this tree.",
    );
}
export function diffFile(candidate: Candidate, tree: string, folder: string, verify = false) {
  const path = join(folder, "candidate.diff");
  const diff = git(
    candidate.repo,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--binary",
    candidate.baseline,
    tree,
  );
  if (!diff) throw new Refused("The implementer produced no changes.");
  if (verify) {
    if (readFileSync(path, "utf8") !== diff)
      throw new Refused("The review diff differs from the frozen tree.");
  } else writeFileSync(path, diff, { mode: 0o600 });
  return path;
}
export function runCheck(
  candidate: Candidate,
  tree: string,
  id: string,
  argv: string[],
  folder: string,
  index: number,
) {
  assertFrozen(candidate, tree);
  const log = join(folder, "check-" + index + ".log");
  // A pre-existing log without its receipt denotes an unknown outcome, never a reason to rerun.
  const fd = openSync(log, "wx", 0o600);
  try {
    const result = spawnSync(argv[0]!, argv.slice(1), {
      cwd: candidate.repo,
      env: gitEnv(),
      stdio: ["ignore", fd, fd],
      timeout: 120000,
    });
    if (result.error) throw result.error;
    assertFrozen(candidate, tree);
    return {
      required_check: id,
      baseline_commit: candidate.baseline,
      candidate_tree: tree,
      status: result.status === 0 ? "PASS" : "FAIL",
      log,
    };
  } finally {
    closeSync(fd);
  }
}
