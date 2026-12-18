import { settingsRoots } from "../shared/paths.ts";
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
  matchesEvidence,
  verifyTrialInputs,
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
  revision?: number;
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
        "x-caffeine": { action: item.action, ...(item.check ? { check: item.check } : {}) },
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
  return { s, p, trial, saved, base, candidate, runner };
}

type TrialContext = Pick<
  ReturnType<typeof preparePolicyTrial>,
  "s" | "p" | "base" | "candidate" | "runner"
>;

function checkCurrent({ s, p, base, candidate }: TrialContext) {
  const project = projectKey(s.repo);
  const observed = activeState(s.repo);
  if ((observed.active && observed.active !== s.current.digest) || !sameValue(base, s.current))
    throw new Error("Trial baseline must be the current active Blueprint.");
  protectedChange(base, candidate, false, p.value.approvedWorkers);
  protectedChange(s.origin, candidate, false, p.value.approvedWorkers);
  const tree = execFileSync(
    "git",
    ["-C", s.repo, "ls-tree", "-r", "-t", "-z", s.base, "--", ...settingsRoots],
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

function trialFingerprint(
  { s, p, base, candidate, runner }: TrialContext,
  task: Task,
  samples: number,
) {
  return sha(
    JSON.stringify({
      repo: s.repo,
      base: s.base,
      task,
      suite: p.value.suite,
      baseline: base,
      candidate,
      runner,
      runnerHash: sha(readFileSync(runner)),
      samples,
      scorer: p.value.scorer ?? null,
      policy: p.hash,
    }),
  );
}

function assess(evidence: Evidence, repo: string, runner: string, goal: Policy["goal"]) {
  let comparison;
  try {
    comparison = compareEvidence(evidence, repo, runner);
  } catch (e) {
    return { refusal: (e as Error).message };
  }
  if (!evidence.rows.every((row) => row.result.score >= goal.minimumScore))
    return { comparison, refusal: "Minimum score not met." };
  const metric = goal.metric === "tokens" ? "freshTokens" : "durationMs";
  // Compare totals directly to preserve the inclusive 10% boundary.
  let before = 0,
    after = 0;
  for (const row of evidence.rows) {
    if (row.variant === "baseline") before += row.result[metric];
    else after += row.result[metric];
  }
  if (!comparison.eligible || (before - after) / before < goal.minimumImprovement)
    return { comparison, refusal: "Team goal or efficiency threshold not met." };
  return { comparison, refusal: null };
}

// A pinned revision can be compared, but activation affects future runs at HEAD.
// Check live inputs after worker validation and while the version lock is held.
function checkActivation(
  { s, p, runner }: TrialContext,
  options: Pick<PolicyTrial, "base" | "policy">,
  project: string,
  evidence: Evidence,
) {
  if (
    projectKey(s.repo) !== project ||
    resolveBaseline(s.repo).base !== s.base ||
    (options.base !== undefined && resolveBaseline(s.repo, options.base).base !== s.base)
  )
    throw new Error("Project baseline changed. Compare against the current HEAD.");
  if (policyFile(options.policy, s.repo).hash !== p.hash)
    throw new Error("Team policy changed before activation.");
  if (realpathSync(p.value.runner) !== runner)
    throw new Error("Runner path changed before activation.");
  verifyTrialInputs(evidence, s.repo, runner);
}

export function runWithPolicy(options: PolicyTrial & { output: string }) {
  const id = sha(resolve(options.output));
  const prepared = preparePolicyTrial(options, id);
  const { s, p, trial, saved, base, candidate, runner } = prepared;
  const fingerprint = trialFingerprint(prepared, options.task, trial.samples);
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
  if (p.value.autoPromote && resolveBaseline(s.repo).base !== s.base)
    throw new Error("Automatic promotion requires the current HEAD.");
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
      const { comparison, refusal } = assess(evidence, s.repo, runner, p.value.goal);
      const promote = p.value.autoPromote && refusal === null;
      const reason =
        comparison && !p.value.autoPromote
          ? "Automatic promotion is disabled."
          : (refusal ?? "Team goal met.");
      const upgrade = {
        promoted: promote,
        reason,
        active: promote ? candidate.digest : base.digest,
        ...(comparison ? { comparison } : {}),
      };
      const receipt: Receipt = { fingerprint, evidence, upgrade, revision: observed.revision };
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
        { check: () => checkActivation(prepared, options, project, evidence) },
      );
      return upgrade;
    },
    // The approved objects are the exact inputs to both trials and promotion.
    { baseline: base, candidate },
  );
}

type Adoption = Pick<PolicyTrial, "repo" | "task" | "base" | "policy"> & { evidence: string };

// Only the host receipt can supply a candidate. The export identifies the
// operator's selection and must still match that receipt exactly.
function reviewTrial(options: Adoption) {
  const id = sha(resolve(options.evidence));
  const s = settings(options.repo, options.task, options.base);
  const saved = lookupOperation(s.repo, id) as Receipt | undefined;
  if (!saved) throw new Error("No local policy trial for this evidence path.");
  const { evidence } = saved;
  if (!matchesEvidence(options.evidence, evidence))
    throw new Error("Evidence differs from the local trial.");
  const p = policyFile(options.policy, s.repo);
  const runner = realpathSync(p.value.runner);
  const context = { s, p, base: evidence.baseline, candidate: evidence.candidate, runner };
  if (trialFingerprint(context, options.task, evidence.samples) !== saved.fingerprint)
    throw new Error("Project, task, policy or runner changed. Run a new comparison.");

  const adoptionId = "adopt:" + id;
  const applied = saved.upgrade.promoted || !!lookupOperation(s.repo, adoptionId);
  const { comparison, refusal } = assess(evidence, s.repo, runner, p.value.goal);
  const active = s.current.digest;
  const baseline = evidence.baseline.digest;
  const candidate = evidence.candidate.digest;
  const result = (decision: string, reason: string) => ({
    context,
    id,
    adoptionId,
    saved,
    applied,
    report: { decision, reason, active, baseline, candidate, comparison },
  });
  if (applied)
    return active === candidate
      ? result("adopted", "Candidate is active.")
      : result("inactive", "Already applied. The active version has since changed.");
  if (
    saved.revision !== activeState(s.repo).revision ||
    baseline !== active ||
    resolveBaseline(s.repo).base !== s.base
  )
    return result("stale", "Run a fresh comparison against the active version.");
  if (refusal !== null || !saved.upgrade.comparison?.eligible || p.value.autoPromote)
    return result("rejected", refusal ?? saved.upgrade.reason);
  return result("ready", "Team goal met. Awaiting adoption.");
}

export function compareUpgrade(options: PolicyTrial & { output: string }) {
  const result = runWithPolicy(options);
  const { report } = reviewTrial({ ...options, evidence: options.output });
  return { output: result.output, trials: result.trials, ...report, reused: "reused" in result };
}

export function adopt(options: Adoption) {
  const { context, id, adoptionId, saved, report, applied } = reviewTrial(options);
  if (applied) return { changed: false, previous: report.baseline, active: report.active };
  if (report.decision !== "ready") throw new Error(report.reason);
  const { s, p, base, candidate } = context;
  const { project, observed } = checkCurrent(context);
  if (saved.revision !== observed.revision)
    throw new Error("Trial inputs changed. Run a fresh comparison.");
  // Preserve the original measurement. A separate operation records explicit
  // adoption atomically with activation and prevents replay after rollback.
  completeOperation(
    s.repo,
    adoptionId,
    {
      source: id,
      evidence: { suite: saved.evidence.suite },
      upgrade: { promoted: true, reason: "Adopted by operator.", active: candidate.digest },
    },
    s.origin,
    base,
    candidate,
    s.checks,
    true,
    p.value.approvedWorkers,
    observed.revision,
    {
      source: { id, receipt: saved },
      check: () => {
        checkActivation(context, options, project, saved.evidence);
        if (!matchesEvidence(options.evidence, saved.evidence))
          throw new Error("Evidence changed before adoption.");
      },
    },
  );
  return { changed: true, previous: base.digest, active: candidate.digest };
}
