import { projectSettingsRoot } from "../shared/paths.ts";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { canonicalYamlFile, yaml } from "../intake-task/factory-settings.ts";
import { validateBlueprint, type Blueprint } from "../workflow/blueprint.ts";
import { validateSample } from "../performance/store.ts";
import { readEvalFiles } from "./eval-files.ts";
import { answer } from "../score/judge.ts";
import { protectedChange, type WorkerApprovals } from "../upgrade/state.ts";

const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const parse = (file: string) => {
  const raw = readFileSync(file, "utf8");
  return yaml(canonicalYamlFile(raw, file), file);
};
type Outcome = {
  score: number;
  defects: number;
  regressions: number;
  firstPass: boolean;
  freshTokens: number;
  durationMs: number;
  wallMs?: number;
  label?: string;
  reason?: string;
};
type Row = { caseId: string; sample: number; variant: "baseline" | "candidate"; result: Outcome };
export type Evidence = {
  version: 1;
  repo: string;
  suite: string;
  inputs: string;
  runner: string;
  baseline: Blueprint;
  candidate: Blueprint;
  samples: number;
  cases: string[];
  rows: Row[];
  scorer?: string;
  approvedWorkers?: WorkerApprovals;
};
export function blueprint(path: string): Blueprint {
  const value = JSON.parse(readFileSync(path, "utf8"));
  // Preview includes display metadata alongside the validated graph. It
  // never changes policy, routing or triggers when imported as a trial.
  for (const field of ["adaptive", "workflow_policy", "selection", "schedule"]) delete value[field];
  const graph = value as Blueprint;
  const checks = Object.values(graph.stages ?? {}).flatMap((s) => (s.check ? [s.check] : []));
  validateBlueprint(graph, checks);
  return graph;
}
function inputs(repo: string, suite: string, scorerSlug?: string) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(suite)) throw new Error("Invalid suite ID.");
  if (scorerSlug !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(scorerSlug))
    throw new Error("Invalid scorer ID.");
  const capture: { slug: string; parsed?: { value: Record<string, unknown>; body: string } } = {
    slug: scorerSlug ?? "",
  };
  const validation = readEvalFiles(repo, undefined, capture);
  if (validation.problems.length) throw new Error(validation.problems.join("; "));
  if (!validation.suites.some((s) => s.slug === suite)) throw new Error("Suite not found.");
  const dir = join(repo, projectSettingsRoot(repo), "benchmarks", suite),
    manifestFile = join(dir, "suite.yaml");
  const raw = readFileSync(manifestFile, "utf8"),
    manifest = parse(manifestFile);
  const cases = manifest.tasks as string[];
  if (!Array.isArray(cases) || cases.length < 3)
    throw new Error("At least three distinct suite cases are required.");
  const files = cases.map((id) => readFileSync(join(dir, "tasks", id + ".yaml"), "utf8"));
  const tasks = cases.map((id, i) => ({ id, ...yaml(canonicalYamlFile(files[i]!, id), id) }));
  let scorer:
      | {
          body: string;
          labels: { value: string; score: number; description?: string }[];
          passingScore: number;
        }
      | undefined,
    scorerRaw: string | undefined;
  if (scorerSlug) {
    if (!validation.scorers.some((x) => x.slug === scorerSlug) || !capture.parsed)
      throw new Error("Scorer not found.");
    scorerRaw = readFileSync(
      join(repo, projectSettingsRoot(repo), "scorers", scorerSlug, "scorer.md"),
      "utf8",
    );
    scorer = {
      body: capture.parsed.body,
      labels: capture.parsed.value.labels as {
        value: string;
        score: number;
        description?: string;
      }[],
      passingScore: capture.parsed.value.passingScore as number,
    };
  }
  return { cases, tasks, scorer, digest: hash(JSON.stringify([raw, files, scorerRaw ?? null])) };
}
function outcome(value: unknown): Outcome {
  const v = value as Outcome;
  if (
    !v ||
    typeof v !== "object" ||
    typeof v.firstPass !== "boolean" ||
    !Number.isFinite(v.score) ||
    v.score < 0 ||
    v.score > 100 ||
    ![v.defects, v.regressions, v.freshTokens, v.durationMs].every(Number.isSafeInteger) ||
    v.defects < 0 ||
    v.regressions < 0 ||
    v.freshTokens <= 0 ||
    v.durationMs <= 0
  )
    throw new Error("Runner returned incomplete or invalid metrics.");
  if (v.wallMs !== undefined && (!Number.isSafeInteger(v.wallMs) || v.wallMs <= 0))
    throw new Error("Invalid observed wall time.");
  validateSample({
    version: 1,
    id: "trial",
    at: new Date().toISOString(),
    source: "trial",
    runtime: "paseo",
    role: "build",
    provider: "local",
    model: "runner",
    category: "benchmark",
    complexity: "matched",
    status: v.firstPass ? "passed" : "failed",
    retries: 0,
    ...v,
  });
  return {
    score: v.score,
    defects: v.defects,
    regressions: v.regressions,
    firstPass: v.firstPass,
    freshTokens: v.freshTokens,
    durationMs: v.durationMs,
    ...(v.wallMs === undefined ? {} : { wallMs: v.wallMs }),
    ...(v.label === undefined ? {} : { label: v.label }),
    ...(v.reason === undefined ? {} : { reason: v.reason }),
  };
}
export type TrialOptions = {
  repo: string;
  suite: string;
  baseline?: string;
  candidate: string;
  runner: string;
  output: string;
  samples: number;
  scorer?: string;
  approvedWorkers?: WorkerApprovals;
};
type Versions = Pick<Evidence, "baseline" | "candidate">;
type TrialInputs = Omit<TrialOptions, "output">;

function prepareTrials(options: TrialInputs, versions?: Versions) {
  const repo = realpathSync(options.repo),
    suite = inputs(repo, options.suite, options.scorer);
  if (!Number.isSafeInteger(options.samples) || options.samples < 2 || options.samples > 100)
    throw new Error("Samples must be between 2 and 100 per case and variant.");
  if (!isAbsolute(options.runner)) throw new Error("Provide an absolute local runner path.");
  const runner = realpathSync(options.runner);
  accessSync(runner, constants.X_OK);
  const runnerDigest = hash(readFileSync(runner));
  const baseline = versions?.baseline ?? (options.baseline && blueprint(options.baseline));
  if (!baseline) throw new Error("Missing --baseline.");
  const candidate = versions?.candidate ?? blueprint(options.candidate);
  protectedChange(baseline, candidate, false, options.approvedWorkers);
  return { repo, suite, runner, runnerDigest, baseline, candidate };
}

export function previewTrials(options: TrialInputs, versions?: Versions) {
  const { suite, runner, baseline, candidate } = prepareTrials(options, versions);
  return {
    suite: options.suite,
    cases: suite.cases.length,
    samplesPerCase: options.samples,
    trials: suite.cases.length * options.samples * 2,
    baseline: baseline.digest,
    candidate: candidate.digest,
    runner,
    scorer: options.scorer ?? null,
    autoPromote: false as const,
  };
}

export function runTrials(
  options: TrialOptions,
  onComplete?: (evidence: Evidence) => unknown,
  versions?: Versions,
) {
  const output = resolve(options.output);
  if (existsSync(output)) throw new Error("Evidence output already exists; choose a new path.");
  const { repo, suite, runner, runnerDigest, baseline, candidate } = prepareTrials(
    options,
    versions,
  );
  const rows: Row[] = [];
  for (const task of suite.tasks)
    for (let sample = 0; sample < options.samples; sample++)
      for (const variant of (sample % 2
        ? ["candidate", "baseline"]
        : ["baseline", "candidate"]) as Row["variant"][]) {
        const dir = mkdtempSync(join(tmpdir(), "caffeine-trial-"));
        try {
          const started = process.hrtime.bigint();
          const child = spawnSync(runner, [], {
            cwd: dir,
            env: {},
            input: JSON.stringify({
              task,
              blueprint: variant === "baseline" ? baseline : candidate,
              sample,
              ...(suite.scorer ? { scorer: suite.scorer } : {}),
            }),
            encoding: "utf8",
            timeout: 300000,
            maxBuffer: 1024 * 1024,
          });
          if (child.error || child.status !== 0)
            throw new Error(
              `Local runner failed: ${child.error?.message ?? child.stderr.slice(0, 1000)}`,
            );
          const wallMs = Math.max(
            1,
            Math.ceil(Number(process.hrtime.bigint() - started) / 1_000_000),
          );
          let result = JSON.parse(child.stdout) as Record<string, unknown>;
          if (suite.scorer) {
            if (typeof result.judgment !== "string" || typeof result.firstPass !== "boolean")
              throw new Error("Runner must return a scorer judgment and firstPass.");
            const judged = answer(
              result.judgment,
              suite.scorer.labels.map((l) => l.value),
            );
            if (!judged) throw new Error("Runner returned an invalid scorer judgment.");
            const label = suite.scorer.labels.find((l) => l.value === judged.label)!;
            result = {
              ...result,
              score: label.score * 100,
              firstPass: result.firstPass && label.score >= suite.scorer.passingScore,
              label: judged.label,
              reason: judged.reason,
            };
          }
          rows.push({ caseId: task.id, sample, variant, result: { ...outcome(result), wallMs } });
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
  if (
    inputs(repo, options.suite, options.scorer).digest !== suite.digest ||
    hash(readFileSync(runner)) !== runnerDigest
  )
    throw new Error("Suite or runner changed during trials.");
  const evidence: Evidence = {
    version: 1,
    repo,
    suite: options.suite,
    inputs: suite.digest,
    runner: runnerDigest,
    baseline,
    candidate,
    samples: options.samples,
    cases: suite.cases,
    rows,
    ...(options.scorer ? { scorer: options.scorer } : {}),
    ...(options.approvedWorkers ? { approvedWorkers: options.approvedWorkers } : {}),
  };
  const upgrade = onComplete?.(evidence);
  writeEvidence(output, evidence);
  return { output, trials: rows.length, ...(upgrade === undefined ? {} : { upgrade }) };
}
function evidenceText(evidence: Evidence) {
  return JSON.stringify(evidence, null, 2) + "\n";
}
export function matchesEvidence(path: string, evidence: Evidence) {
  return readFileSync(path).equals(Buffer.from(evidenceText(evidence)));
}
export function writeEvidence(output: string, evidence: Evidence) {
  const bytes = evidenceText(evidence);
  if (existsSync(output)) {
    if (matchesEvidence(output, evidence)) return;
    throw new Error("Evidence output already exists with different contents.");
  }
  const temp = mkdtempSync(join(dirname(output), ".caffeine-trial-"));
  try {
    const ready = join(temp, "evidence.json");
    writeFileSync(ready, bytes, { flag: "wx", mode: 0o600 });
    try {
      linkSync(ready, output);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || !matchesEvidence(output, evidence))
        throw e;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function compareTrials(file: string, repoPath: string, runnerPath: string) {
  return compareEvidence(JSON.parse(readFileSync(file, "utf8")) as Evidence, repoPath, runnerPath);
}
export function verifyTrialInputs(e: Evidence, repoPath: string, runnerPath: string) {
  const repo = realpathSync(repoPath);
  if (
    e.version !== 1 ||
    e.repo !== repo ||
    !isAbsolute(runnerPath) ||
    hash(readFileSync(realpathSync(runnerPath))) !== e.runner
  )
    throw new Error("Evidence project or runner mismatch.");
  const suite = inputs(repo, e.suite, e.scorer);
  if (suite.digest !== e.inputs || JSON.stringify(suite.cases) !== JSON.stringify(e.cases))
    throw new Error("Evidence is stale: suite changed.");
  return suite;
}
export function compareEvidence(e: Evidence, repoPath: string, runnerPath: string) {
  const suite = verifyTrialInputs(e, repoPath, runnerPath);
  if (
    !Number.isSafeInteger(e.samples) ||
    e.samples < 2 ||
    e.samples > 100 ||
    !Array.isArray(e.rows) ||
    e.rows.length !== e.cases.length * e.samples * 2
  )
    throw new Error("Missing or invalid trials.");
  validateBlueprint(
    e.baseline,
    Object.values(e.baseline.stages).flatMap((s) => (s.check ? [s.check] : [])),
  );
  validateBlueprint(
    e.candidate,
    Object.values(e.candidate.stages).flatMap((s) => (s.check ? [s.check] : [])),
  );
  protectedChange(e.baseline, e.candidate, false, e.approvedWorkers);
  const keys = new Set<string>();
  let baselineTokens = 0,
    candidateTokens = 0,
    baselineMs = 0,
    candidateMs = 0,
    baselineScore = 0,
    candidateScore = 0,
    baselineWall = 0,
    candidateWall = 0,
    wallComplete = true;
  for (const id of e.cases)
    for (let n = 0; n < e.samples; n++) {
      const pair = (["baseline", "candidate"] as const).map((variant) => {
        const matches = e.rows.filter(
          (row) => row.caseId === id && row.sample === n && row.variant === variant,
        );
        if (matches.length !== 1) throw new Error("Missing or duplicate matched trial.");
        keys.add(`${id}/${n}/${variant}`);
        const result = outcome(matches[0]!.result);
        if (suite.scorer) {
          const label = suite.scorer.labels.find((l) => l.value === result.label);
          if (
            !label ||
            typeof result.reason !== "string" ||
            !result.reason.trim() ||
            result.score !== label.score * 100 ||
            (result.firstPass && label.score < suite.scorer.passingScore)
          )
            throw new Error("Scorer evidence does not match the rubric.");
        }
        return result;
      });
      const [a, b] = pair as [Outcome, Outcome];
      if (
        !a.firstPass ||
        !b.firstPass ||
        a.regressions ||
        b.regressions ||
        b.defects > a.defects ||
        b.score < a.score ||
        b.freshTokens > a.freshTokens * 1.1 ||
        b.durationMs > a.durationMs * 1.1
      )
        throw new Error(`Quality or per-case efficiency regression: ${id} sample ${n}.`);
      if (a.wallMs === undefined || b.wallMs === undefined) wallComplete = false;
      else {
        baselineWall += a.wallMs;
        candidateWall += b.wallMs;
      }
      baselineTokens += a.freshTokens;
      candidateTokens += b.freshTokens;
      baselineMs += a.durationMs;
      candidateMs += b.durationMs;
      baselineScore += a.score;
      candidateScore += b.score;
    }
  if (keys.size !== e.rows.length) throw new Error("Unexpected trial.");
  const count = e.cases.length * e.samples;
  const eligible =
    (candidateTokens <= baselineTokens * 0.9 && candidateMs <= baselineMs) ||
    (candidateMs <= baselineMs * 0.9 && candidateTokens <= baselineTokens);
  return {
    eligible,
    cases: e.cases.length,
    samplesPerCase: e.samples,
    baseline: {
      score: baselineScore / count,
      freshTokens: baselineTokens / count,
      durationMs: baselineMs / count,
      ...(wallComplete ? { observedWallMs: baselineWall / count } : {}),
    },
    candidate: {
      score: candidateScore / count,
      freshTokens: candidateTokens / count,
      durationMs: candidateMs / count,
      ...(wallComplete ? { observedWallMs: candidateWall / count } : {}),
    },
  };
}
