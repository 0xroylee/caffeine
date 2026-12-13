import { readFileSync } from "node:fs";
import { schedule } from "./cases.mjs";

export function median(numbers) {
  const values = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export function summarize(rows) {
  const slots = schedule();
  if (rows.length !== slots.length || slots.some((slot, i) =>
    Object.entries(slot).some(([k, v]) => rows[i][k] !== v))) throw Error("Expected the 45 scheduled attempts in order");

  const matched = rows.filter(row => rows.every(r =>
    r.task !== row.task || r.round !== row.round || r.qualified));
  const summary = {};
  for (const arm of "ABC") {
    const all = rows.filter(r => r.arm === arm);
    const sample = matched.filter(r => r.arm === arm);
    const sum = fn => all.reduce((total, r) => total + fn(r), 0);
    const range = fn => {
      if (!sample.length) return null;
      const values = sample.map(fn);
      return [Math.min(...values), median(values), Math.max(...values)];
    };
    const counts = item => sum(r => r[item]?.length ?? 0);
    summary[arm] = {
      attempts: all.length, qualified: sum(r => Number(r.qualified)), matched: sample.length,
      failed: sum(r => Number(r.errors.length > 0)), retries: sum(r => r.retries ?? 0),
      missed: counts("missed"), unsupported: counts("unsupported"), unverified: counts("unverified"),
      wrong: sum(r => Number(r.wrong === true)), unscored: sum(r => Number(!r.answer)),
      recordedUSD: Number(sum(r => r.estimatedUSD ?? 0).toFixed(9)),
      reads: sum(r => r.reads ?? 0), searches: sum(r => r.searches ?? 0),
      fresh: range(r => r.fresh), cached: range(r => r.cached), output: range(r => r.output),
      totalTokens: range(r => r.fresh + r.cached + r.output),
      estimatedUSD: range(r => r.estimatedUSD), ms: range(r => r.ms),
      retrievalCalls: range(r => r.reads + r.searches),
      indexMs: arm === "C" ? range(r => r.indexMs) : null, viewMs: range(r => r.viewMs),
    };
  }
  return summary;
}

if (import.meta.main) {
  const rows = readFileSync(process.argv[2], "utf8").trim().split("\n").map(line => JSON.parse(line));
  console.log(JSON.stringify(summarize(rows), null, 2));
}
