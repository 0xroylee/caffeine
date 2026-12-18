import { test, expect } from "bun:test";
import { recommend, summarize } from "../../../packages/reporting/src/report.ts";
import type { Sample } from "../../../packages/core/src/performance/store.ts";

const sample = (overrides: Partial<Sample> = {}): Sample => ({
  version: 1,
  id: "1",
  at: "2026-12-14T00:00:00Z",
  source: "delivery",
  runtime: "paseo",
  role: "builder",
  model: "m",
  provider: "p",
  category: "code",
  complexity: "small",
  status: "passed",
  retries: 0,
  ...overrides,
});

test("summary isolates cohorts and counts only reported metrics", () => {
  const rows = summarize([
    sample({ firstPass: true, defects: 2, freshTokens: 100 }),
    sample({ id: "2", firstPass: false, retries: 2 }),
    sample({ id: "3", source: "trial" }),
    sample({ id: "4", role: "reviewer" }),
    sample({ id: "5", category: "docs" }),
    sample({ id: "6", complexity: "large" }),
    sample({ id: "7", effort: "high" }),
    sample({ id: "8", runtime: "herdr" }),
  ]);
  expect(rows).toHaveLength(7);
  const delivery = rows.find(
    (x) =>
      x.source === "delivery" &&
      x.runtime === "paseo" &&
      x.role === "builder" &&
      x.category === "code" &&
      x.complexity === "small" &&
      !x.effort,
  )!;
  expect(delivery.count).toBe(2);
  expect(delivery.firstPass).toEqual({ mean: 0.5, count: 2 });
  expect(delivery.defects).toEqual({ mean: 2, count: 1 });
  expect(delivery.retries).toEqual({ mean: 1, count: 2 });
  expect(delivery.freshTokens).toEqual({ mean: 100, count: 1 });
  expect(delivery.durationMs).toBeUndefined();
});

const manifest = {
  suite: "core",
  cases: ["a", "b", "c"],
  models: ["fast", "baseline"],
  minRuns: 2,
};
function trials(): Sample[] {
  return manifest.models.flatMap((model) =>
    manifest.cases.flatMap((caseId) =>
      [0, 1].map((run) =>
        sample({
          id: `${model}-${caseId}-${run}`,
          source: "trial",
          suite: "core",
          caseId,
          model,
          firstPass: true,
          defects: 0,
          regressions: 0,
          freshTokens: model === "fast" ? 80 : 100,
          durationMs: 100,
          score: 1,
        }),
      ),
    ),
  );
}

test("recommends a qualified model with matched efficiency evidence", () => {
  const result = recommend(trials(), [manifest]);
  expect(result).toHaveLength(1);
  expect(result[0]).toContain("fast over baseline");
  expect(result[0]).toContain("3 matched cases");
  expect(result[0]).toContain("No route changed");
  const faster = trials().map((s) => ({
    ...s,
    freshTokens: 100,
    durationMs: s.model === "fast" ? 80 : 100,
  }));
  expect(recommend(faster, [manifest])).toHaveLength(1);
});

test("requires all named models, cases, runs and complete quality evidence", () => {
  const rows = trials();
  expect(recommend(rows.slice(1), [manifest])).toEqual([]);
  expect(
    recommend(
      rows.filter((s) => s.model !== "baseline"),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s, i) => (i === 0 ? { ...s, firstPass: false } : s)),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s, i) => (i === 0 ? { ...s, status: "failed" as const } : s)),
      [manifest],
    ),
  ).toEqual([]);
  const missingDefects = rows.map((s) => ({ ...s }));
  delete missingDefects[0]!.defects;
  expect(recommend(missingDefects, [manifest])).toEqual([]);
  expect(recommend(rows, [{ ...manifest, minRuns: 1 }])).toEqual([]);
  expect(recommend(rows, [{ ...manifest, cases: ["a", "b"] }])).toEqual([]);
});

test("rejects regressions, worse quality, mixed scopes and ties", () => {
  const rows = trials();
  expect(
    recommend(
      rows.map((s, i) => (i === 0 ? { ...s, regressions: 1 } : s)),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s) => (s.model === "fast" && s.caseId === "a" ? { ...s, freshTokens: 120 } : s)),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s) => (s.model === "fast" ? { ...s, defects: 1 } : s)),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s) => ({ ...s, freshTokens: 100 })),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s) => (s.model === "fast" ? { ...s, role: "reviewer" } : s)),
      [manifest],
    ),
  ).toEqual([]);
  expect(
    recommend(
      rows.map((s) => (s.model === "fast" && s.caseId === "a" ? { ...s, provider: "other" } : s)),
      [manifest],
    ),
  ).toEqual([]);
});
