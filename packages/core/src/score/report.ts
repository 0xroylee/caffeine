import { all, type RecordScore } from "./store.ts";
export function report(state: string, repo: string, json: boolean, warn: (message: string) => void): string {
  const records = all(state, repo, warn), groups = new Map<string, RecordScore[]>();
  for (const r of records) groups.set(r.scorer, [...(groups.get(r.scorer) ?? []), r]);
  const summaries = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([scorer, entries]) => {
    const graded = entries.filter(r => r.label !== undefined), labels: Record<string, number> = {};
    for (const r of graded) labels[r.label!] = (labels[r.label!] ?? 0) + 1;
    return { scorer, graded: graded.length, labels, passRate: graded.length ? graded.filter(r => r.pass).length / graded.length : null, mean: graded.length ? graded.reduce((n, r) => n + r.score!, 0) / graded.length : null, notScored: entries.filter(r => r.notScored).map(r => ({ pr: r.pr, reason: r.notScored })), tokens: graded.reduce((n, r) => n + r.tokens!.total, 0) };
  });
  if (json) return JSON.stringify({ repo, scorers: summaries });
  if (!summaries.length) return `No saved scores for ${repo}.`;
  return summaries.map(s => `${s.scorer}: ${s.graded} graded, pass rate ${s.passRate === null ? "n/a" : `${Math.round(s.passRate * 100)}%`}, mean ${s.mean === null ? "n/a" : s.mean.toFixed(2)} · ${Object.entries(s.labels).map(([label, count]) => `${label} ${count}`).join(", ") || "no labels"} · not scored ${s.notScored.length}${s.notScored.length ? ` (${s.notScored.map(r => `#${r.pr} ${r.reason}`).join(", ")})` : ""} · ${s.tokens.toLocaleString("en-US")} tokens`).join("\n");
}
