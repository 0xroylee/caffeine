import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  resolveBaseline,
  resolveBaseLocalConfig,
  resolveLocalConfig,
  gitEnv,
  type Task,
} from "../intake-task/repo-config.ts";
import { defaultBlueprint, resolveBlueprint } from "../workflow/blueprint.ts";
import {
  blueprint,
  compareEvidence,
  previewTrials,
  runTrials,
  writeEvidence,
  type Evidence,
  type TrialOptions,
} from "../bench/trials.ts";
import {
  activeState,
  completeOperation,
  lookupOperation,
  protectedChange,
  sha,
  sameValue,
  projectPath,
  projectKey,
  validateWorkerChanges,
  type WorkerApprovals,
} from "./state.ts";

type Policy = {
  repo: string;
  runner: string;
  suite: string;
  autoPromote: boolean;
  minSamples: number;
  scorer?: string;
  approvedWorkers?: WorkerApprovals;
  goal: { metric: "tokens" | "latency"; minimumImprovement: number; minimumScore: number };
};
type Receipt = {
  fingerprint: string;
  evidence: Evidence;
  upgrade: {
    promoted: boolean;
    reason: string;
    active: string;
    comparison?: ReturnType<typeof compareEvidence>;
  };
};
const keys = (o: object, list: string[]) => Object.keys(o).every((k) => list.includes(k));
function policyFile(path: string, repo: string): { value: Policy; hash: string } {
  if (!isAbsolute(path)) throw new Error("Supply an absolute host policy path.");
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.mode & 0o077 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  )
    throw new Error("Host policy must be a private operator-owned regular file.");
  const raw = readFileSync(path, "utf8"),
    p = JSON.parse(raw) as Policy;
  if (
    !p ||
    typeof p !== "object" ||
    !keys(p, [
      "repo",
      "runner",
      "suite",
      "autoPromote",
      "minSamples",
      "scorer",
      "approvedWorkers",
      "goal",
    ]) ||
    typeof p.repo !== "string" ||
    !isAbsolute(p.repo) ||
    projectPath(p.repo) !== projectPath(repo) ||
    typeof p.runner !== "string" ||
    !isAbsolute(p.runner) ||
    typeof p.suite !== "string" ||
    typeof p.autoPromote !== "boolean" ||
    !Number.isSafeInteger(p.minSamples) ||
    p.minSamples < 2 ||
    p.minSamples > 100 ||
    !p.goal ||
    typeof p.goal !== "object" ||
    !keys(p.goal, ["metric", "minimumImprovement", "minimumScore"]) ||
    !["tokens", "latency"].includes(p.goal.metric) ||
    typeof p.goal.minimumImprovement !== "number" ||
    !Number.isFinite(p.goal.minimumImprovement) ||
    p.goal.minimumImprovement < 0.1 ||
    p.goal.minimumImprovement > 1 ||
    typeof p.goal.minimumScore !== "number" ||
    !Number.isFinite(p.goal.minimumScore) ||
    p.goal.minimumScore < 0 ||
    p.goal.minimumScore > 100
  )
    throw new Error("Invalid project team policy.");
  if (
    p.scorer !== undefined &&
    (typeof p.scorer !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(p.scorer))
  )
    throw new Error("Invalid scorer in project team policy.");
  if (
    p.approvedWorkers !== undefined &&
    (!p.approvedWorkers ||
      typeof p.approvedWorkers !== "object" ||
      Array.isArray(p.approvedWorkers) ||
      Object.entries(p.approvedWorkers).some(
        ([stage, workers]) =>
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(stage) ||
          !Array.isArray(workers) ||
          !workers.length ||
          workers.some((w) => typeof w !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(w)) ||
          new Set(workers).size !== workers.length,
      ))
  )
    throw new Error("Invalid approved workers in project team policy.");
  return { value: p, hash: sha(raw) };
}
function settings(repo: string, task: Task, base?: string) {
  const resolved = resolveBaseline(repo, base);
  const originPin = resolveBaseLocalConfig(resolved.repo, resolved.base, task);
  const currentPin = resolveLocalConfig(resolved.repo, resolved.base, task);
  return {
    ...resolved,
    origin: originPin.blueprint ?? defaultBlueprint,
    current: currentPin.blueprint ?? defaultBlueprint,
    runtime: currentPin.runtime ?? "paseo",
    checks: currentPin.required_checks,
  };
}
export function propose(options: {
  repo: string;
  task: Task;
  base?: string;
  stage: string;
  promptFile?: string;
  evidence?: string;
  output: string;
}) {
  if (!!options.promptFile === !!options.evidence)
    throw new Error("Supply exactly one of --prompt-file or --evidence.");
  const s = settings(options.repo, options.task, options.base),
    stage = s.current.stages[options.stage];
  if (!stage) throw new Error("Unknown stage.");
  let addition: string;
  if (options.promptFile) addition = readFileSync(options.promptFile, "utf8").trim();
  else {
    const e = JSON.parse(readFileSync(options.evidence!, "utf8")) as Evidence;
    if (e.repo !== s.repo || !Array.isArray(e.rows))
      throw new Error("Evidence does not belong to this project.");
    const failures = [
      ...new Set(
        e.rows
          .filter(
            (r) =>
              r &&
              r.result &&
              (!r.result.firstPass || r.result.defects > 0 || r.result.regressions > 0),
          )
          .map((r) => r.caseId),
      ),
    ];
    if (
      !failures.length ||
      failures.some((id) => typeof id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(id))
    )
      throw new Error("Evidence contains no usable failure cases.");
    addition = `For the reported failure cases (${failures.join(", ")}), check the task's success criteria and verify the relevant behavior before handoff.`;
  }
  if (!addition || Buffer.byteLength(addition) > 8000)
    throw new Error("Prompt addition must be 1–8000 bytes.");
  const source = Object.fromEntries(
    Object.entries(s.current.stages).map(([id, item]) => [
      id,
      {
        worker: item.worker,
        displayName: item.label,
        prompt: item.prompt + (id === options.stage ? "\n\n" + addition : ""),
        to: Object.entries(item.next).map(([when, target]) => ({ when, stage: target })),
        "x-coffee-bean": { action: item.action, ...(item.check ? { check: item.check } : {}) },
      },
    ]),
  );
  const workers = [
    ...new Set(["coordinator-long", ...Object.values(s.current.stages).map((x) => x.worker)]),
  ];
  const candidate = resolveBlueprint(
    { worker: "coordinator-long", start: { to: s.current.start }, stages: source },
    s.checks,
    workers,
  );
  protectedChange(s.current, candidate);
  writeFileSync(resolve(options.output), JSON.stringify(candidate, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  return {
    baseline: s.current.digest,
    candidate: candidate.digest,
    output: resolve(options.output),
  };
}
type PolicyTrial = Pick<TrialOptions, "repo" | "baseline" | "candidate" | "scorer"> &
  Partial<Pick<TrialOptions, "runner" | "suite" | "samples">> & {
    policy: string;
    task: Task;
    base?: string;
  };

function preparePolicyTrial(options: PolicyTrial, operationId?: string) {
  const s = settings(options.repo, options.task, options.base),
    p = policyFile(options.policy, s.repo),
    runner = realpathSync(p.value.runner),
    suite = p.value.suite,
    samples = options.samples ?? 2;
  if (
    (options.runner !== undefined &&
      (!isAbsolute(options.runner) || realpathSync(options.runner) !== runner)) ||
    (options.suite !== undefined && options.suite !== suite) ||
    (options.scorer !== undefined && options.scorer !== p.value.scorer)
  )
    throw new Error("Runner, suite or scorer does not satisfy the project team policy.");
  if (samples < p.value.minSamples)
    throw new Error(
      `The policy requires a higher sample count. Supply --samples ${p.value.minSamples} or more.`,
    );
  const saved =
    operationId === undefined
      ? undefined
      : (lookupOperation(s.repo, operationId) as Receipt | undefined);
  // Promotion can change the active version before the author retries a lost export.
  const base =
    options.baseline === undefined
      ? (saved?.evidence.baseline ?? s.current)
      : blueprint(options.baseline);
  const candidate = blueprint(options.candidate);
  const trial = {
    repo: options.repo,
    candidate: options.candidate,
    runner,
    suite,
    samples,
    ...(p.value.scorer ? { scorer: p.value.scorer } : {}),
    ...(p.value.approvedWorkers ? { approvedWorkers: p.value.approvedWorkers } : {}),
  };
  return { s, p, trial, saved, base, candidate };
}

function checkCurrent({ s, p, base, candidate }: ReturnType<typeof preparePolicyTrial>) {
  const project = projectKey(s.repo);
  const observed = activeState(s.repo);
  if ((observed.active && observed.active !== s.current.digest) || !sameValue(base, s.current))
    throw new Error("Trial baseline must be the current active Blueprint.");
  protectedChange(base, candidate, false, p.value.approvedWorkers);
  protectedChange(s.origin, candidate, false, p.value.approvedWorkers);
  const tree = execFileSync(
    "git",
    ["-C", s.repo, "ls-tree", "-r", "-t", "-z", s.base, "--", ".coffee-bean"],
    { encoding: "utf8", env: gitEnv() },
  );
  validateWorkerChanges(tree, s.origin, candidate, s.runtime);
  return { project, observed };
}

export function previewWithPolicy(options: PolicyTrial) {
  const prepared = preparePolicyTrial(options);
  checkCurrent(prepared);
  const { trial, base, candidate, p } = prepared;
  return {
    ...previewTrials(trial, { baseline: base, candidate }),
    autoPromote: p.value.autoPromote,
    goal: p.value.goal,
  };
}

export function runWithPolicy(options: PolicyTrial & { output: string }) {
  const id = sha(resolve(options.output));
  const prepared = preparePolicyTrial(options, id);
  const { s, p, trial, saved, base, candidate } = prepared;
  const { runner } = trial;
  const fingerprint = sha(
    JSON.stringify({
      repo: s.repo,
      base: s.base,
      task: options.task,
      suite: trial.suite,
      baseline: base,
      candidate,
      runner,
      runnerHash: sha(readFileSync(runner)),
      samples: trial.samples,
      scorer: p.value.scorer ?? null,
      policy: p.hash,
    }),
  );
  if (saved) {
    if (saved.fingerprint !== fingerprint)
      throw new Error("This output belongs to a different trial operation.");
    // Recheck external inputs before recovering an interrupted evidence export.
    try {
      compareEvidence(saved.evidence, s.repo, runner);
    } catch (e) {
      if (!String((e as Error).message).includes("regression")) throw e;
    }
    writeEvidence(resolve(options.output), saved.evidence);
    return {
      output: resolve(options.output),
      trials: saved.evidence.rows.length,
      upgrade: saved.upgrade,
      reused: true,
    };
  }
  const { project, observed } = checkCurrent(prepared);
  return runTrials(
    { ...trial, output: options.output },
    (evidence) => {
      if (
        policyFile(options.policy, s.repo).hash !== p.hash ||
        realpathSync(p.value.runner) !== runner
      )
        throw new Error("Team policy changed during trials.");
      if (projectKey(s.repo) !== project || resolveBaseline(s.repo, options.base).base !== s.base)
        throw new Error("Project baseline changed during trials.");
      let comparison: ReturnType<typeof compareEvidence> | undefined,
        reason = "";
      try {
        comparison = compareEvidence(evidence, s.repo, runner);
      } catch (e) {
        reason = (e as Error).message;
      }
      const minScore = evidence.rows.every((row) => row.result.score >= p.value.goal.minimumScore);
      const metric = p.value.goal.metric === "tokens" ? "freshTokens" : "durationMs";
      // Compare totals directly. Subtracting a rounded ratio from one
      // incorrectly rejects the inclusive boundary (100 -> 90 at 10%).
      let before = 0,
        after = 0;
      for (const row of evidence.rows) {
        if (row.variant === "baseline") before += row.result[metric];
        else after += row.result[metric];
      }
      const promote =
        p.value.autoPromote &&
        !!comparison?.eligible &&
        minScore &&
        (before - after) / before >= p.value.goal.minimumImprovement;
      if (!reason)
        reason = promote
          ? "Team goal met."
          : !p.value.autoPromote
            ? "Automatic promotion is disabled."
            : !minScore
              ? "Minimum score not met."
              : "Team goal or efficiency threshold not met.";
      const upgrade = {
        promoted: promote,
        reason,
        active: promote ? candidate.digest : base.digest,
        ...(comparison ? { comparison } : {}),
      };
      const receipt: Receipt = { fingerprint, evidence, upgrade };
      completeOperation(
        s.repo,
        id,
        receipt,
        s.origin,
        base,
        candidate,
        s.checks,
        promote,
        p.value.approvedWorkers,
        observed.revision,
      );
      return upgrade;
    },
    // The approved objects are the exact inputs to both trials and promotion.
    { baseline: base, candidate },
  );
}
