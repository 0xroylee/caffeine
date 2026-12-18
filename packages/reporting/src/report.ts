import { readSamples, type Sample } from "@caffeine/core/performance/store";
import type { ReportingCapability } from "@caffeine/plugin-contract";
import { readManifests, type Manifest } from "./manifest.ts";

export const readReportSamples: ReportingCapability["readSamples"] = readSamples;

type Metric = { mean: number; count: number };
export type Summary = {
  source: Sample["source"];
  runtime: Sample["runtime"];
  role: string;
  category: string;
  complexity: string;
  model: string;
  provider: string;
  effort?: string;
  suite?: string;
  count: number;
  firstPass?: Metric;
  score?: Metric;
  cacheRead?: Metric;
  interruptions?: Metric;
  regressions?: Metric;
  defects?: Metric;
  retries: Metric;
  freshTokens?: Metric;
  durationMs?: Metric;
};

function metric(values: (number | undefined)[]): Metric | undefined {
  const known = values.filter(
    (value): value is number => value !== undefined && Number.isFinite(value),
  );
  return known.length
    ? { mean: known.reduce((a, b) => a + b, 0) / known.length, count: known.length }
    : undefined;
}

export function summarize(samples: Sample[]): Summary[] {
  const groups = new Map<string, Sample[]>();
  for (const s of samples) {
    const key = JSON.stringify([
      s.source,
      s.runtime,
      s.role,
      s.category,
      s.complexity,
      s.provider,
      s.model,
      s.effort ?? null,
      s.suite ?? null,
    ]);
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => {
      const s = group[0]!;
      const firstPass = metric(
        group.map((x) => (x.firstPass === undefined ? undefined : Number(x.firstPass))),
      );
      const score = metric(group.map((x) => x.score));
      const cacheRead = metric(group.map((x) => x.cacheRead));
      const interruptions = metric(group.map((x) => x.interruptions));
      const regressions = metric(group.map((x) => x.regressions));
      const defects = metric(group.map((x) => x.defects));
      const freshTokens = metric(group.map((x) => x.freshTokens));
      const durationMs = metric(group.map((x) => x.durationMs));
      return {
        source: s.source,
        runtime: s.runtime,
        role: s.role,
        category: s.category,
        complexity: s.complexity,
        model: s.model,
        provider: s.provider,
        ...(s.effort === undefined ? {} : { effort: s.effort }),
        ...(s.suite === undefined ? {} : { suite: s.suite }),
        count: group.length,
        ...(score ? { score } : {}),
        ...(cacheRead ? { cacheRead } : {}),
        ...(interruptions ? { interruptions } : {}),
        ...(regressions ? { regressions } : {}),
        ...(firstPass === undefined ? {} : { firstPass }),
        ...(defects === undefined ? {} : { defects }),
        retries: metric(group.map((x) => x.retries))!,
        ...(freshTokens === undefined ? {} : { freshTokens }),
        ...(durationMs === undefined ? {} : { durationMs }),
      };
    })
    .sort((a, b) =>
      JSON.stringify([
        a.source,
        a.runtime,
        a.role,
        a.category,
        a.complexity,
        a.provider,
        a.model,
        a.effort,
        a.suite,
      ]).localeCompare(
        JSON.stringify([
          b.source,
          b.runtime,
          b.role,
          b.category,
          b.complexity,
          b.provider,
          b.model,
          b.effort,
          b.suite,
        ]),
      ),
    );
}

// Each case contributes equally, regardless of the number of recorded runs.
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

type CaseStats = { fresh: number; time: number; defects: number; score?: number };
function caseStats(rows: Sample[]): CaseStats | undefined {
  // Missing quality or efficiency evidence cannot establish a safe comparison.
  if (
    rows.some(
      (s) =>
        s.status !== "passed" ||
        s.firstPass !== true ||
        s.retries !== 0 ||
        s.defects === undefined ||
        s.regressions === undefined ||
        s.regressions !== 0 ||
        s.freshTokens === undefined ||
        s.durationMs === undefined ||
        !Number.isFinite(s.defects) ||
        !Number.isFinite(s.freshTokens) ||
        !Number.isFinite(s.durationMs) ||
        s.defects < 0 ||
        s.freshTokens <= 0 ||
        s.durationMs <= 0,
    )
  )
    return;
  const scores = rows.map((s) => s.score);
  if (
    scores.some((x) => x !== undefined) &&
    scores.some((x) => x === undefined || !Number.isFinite(x))
  )
    return;
  const score = scores.every((x) => x !== undefined) ? median(scores as number[]) : undefined;
  return {
    fresh: median(rows.map((s) => s.freshTokens!)),
    time: median(rows.map((s) => s.durationMs!)),
    defects: median(rows.map((s) => s.defects!)),
    ...(score === undefined ? {} : { score }),
  };
}

export function recommend(samples: Sample[], manifests: Manifest[] = readManifests()): string[] {
  const output: string[] = [];
  for (const manifest of manifests) {
    const cases = [...new Set(manifest.cases)];
    const models = [...new Set(manifest.models)];
    if (
      !manifest.suite ||
      cases.length < 3 ||
      cases.length !== manifest.cases.length ||
      cases.some((x) => !x) ||
      models.length < 2 ||
      models.length !== manifest.models.length ||
      models.some((x) => !x) ||
      !Number.isInteger(manifest.minRuns) ||
      manifest.minRuns < 2
    )
      continue;
    const cohorts = new Map<string, Sample[]>();
    for (const s of samples) {
      if (s.source !== "trial" || s.suite !== manifest.suite || !models.includes(s.model)) continue;
      const key = JSON.stringify([s.runtime, s.role, s.category, s.complexity, s.effort ?? null]);
      const rows = cohorts.get(key) ?? [];
      rows.push(s);
      cohorts.set(key, rows);
    }
    for (const cohort of cohorts.values()) {
      const byModel = new Map<string, Map<string, CaseStats>>();
      let complete = true;
      for (const model of models) {
        const rows = cohort.filter((s) => s.model === model);
        // A bare model name must not combine multiple providers.
        if (
          new Set(rows.map((s) => s.provider)).size !== 1 ||
          new Set(rows.map((s) => s.id)).size !== rows.length
        ) {
          complete = false;
          break;
        }
        const stats = new Map<string, CaseStats>();
        for (const caseId of cases) {
          const matching = rows.filter((s) => s.caseId === caseId);
          if (matching.length < manifest.minRuns) {
            complete = false;
            break;
          }
          const value = caseStats(matching);
          if (value) stats.set(caseId, value);
        }
        if (!complete) break;
        byModel.set(model, stats);
      }
      if (!complete) continue;
      const eligible = models.filter((model) => byModel.get(model)!.size === cases.length);
      for (const candidate of eligible)
        for (const baseline of eligible) {
          if (candidate === baseline) continue;
          const a = cases.map((id) => byModel.get(candidate)!.get(id)!);
          const b = cases.map((id) => byModel.get(baseline)!.get(id)!);
          const quality = a.every(
            (x, i) =>
              x.defects <= b[i]!.defects &&
              ((x.score === undefined && b[i]!.score === undefined) ||
                (x.score !== undefined && b[i]!.score !== undefined && x.score >= b[i]!.score!)),
          );
          // A per-case slowdown or token increase over 10% is a major regression.
          const noMajorRegression = a.every(
            (x, i) => x.fresh <= b[i]!.fresh * 1.1 && x.time <= b[i]!.time * 1.1,
          );
          const freshA = median(a.map((x) => x.fresh)),
            freshB = median(b.map((x) => x.fresh));
          const timeA = median(a.map((x) => x.time)),
            timeB = median(b.map((x) => x.time));
          const efficient =
            (freshA <= freshB * 0.9 && timeA <= timeB) ||
            (timeA <= timeB * 0.9 && freshA <= freshB);
          if (!quality || !noMajorRegression || !efficient) continue;
          const scope = cohort[0]!;
          output.push(
            `${candidate} over ${baseline}: ${manifest.suite}, ${scope.runtime}, ${scope.role}, ${scope.category}, ${scope.complexity}, effort ${scope.effort ?? "unspecified"}; ${cases.length} matched cases, at least ${manifest.minRuns} runs each. Median fresh tokens ${freshA} vs ${freshB}; time ${timeA}ms vs ${timeB}ms. All runs passed first pass without recorded regressions; per-case quality is no worse. Observational evidence; more cases may change the result. No route changed.`,
          );
        }
    }
  }
  return output;
}
