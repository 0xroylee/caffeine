import { setting } from "../shared/environment.ts";
import { hostPath } from "../shared/paths.ts";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

export type Sample = {
  version: 1;
  id: string;
  at: string;
  source: "delivery" | "trial";
  runtime: "paseo" | "herdr" | "orca";
  role: string;
  model: string;
  provider: string;
  effort?: string;
  category: string;
  complexity: string;
  status: "passed" | "failed" | "pending";
  firstPass?: boolean;
  defects?: number;
  retries: number;
  revision?: number;
  durationMs?: number;
  freshTokens?: number;
  cacheRead?: number;
  interruptions?: number;
  regressions?: number;
  caseId?: string;
  suite?: string;
  score?: number;
};

const fields = [
  "version",
  "id",
  "at",
  "source",
  "runtime",
  "role",
  "model",
  "provider",
  "effort",
  "category",
  "complexity",
  "status",
  "firstPass",
  "defects",
  "retries",
  "revision",
  "durationMs",
  "freshTokens",
  "cacheRead",
  "interruptions",
  "regressions",
  "caseId",
  "suite",
  "score",
] as const;
const label = (v: unknown) =>
  typeof v === "string" &&
  v.length <= 128 &&
  /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]*$/.test(v) &&
  !v.includes("..");
function clean(input: unknown): Sample | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const s = input as Record<string, unknown>;
  if (
    s.version !== 1 ||
    !label(s.id) ||
    !label(s.role) ||
    !label(s.model) ||
    !label(s.provider) ||
    !label(s.category) ||
    !label(s.complexity) ||
    typeof s.at !== "string" ||
    !Number.isFinite(Date.parse(s.at)) ||
    !["delivery", "trial"].includes(s.source as string) ||
    !["paseo", "herdr", "orca"].includes(s.runtime as string) ||
    !["passed", "failed", "pending"].includes(s.status as string)
  )
    return;
  for (const k of ["effort", "suite"]) if (s[k] !== undefined && !label(s[k])) return;
  if (
    s.caseId !== undefined &&
    (typeof s.caseId !== "string" ||
      s.caseId.length > 128 ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(s.caseId) ||
      s.caseId.includes(".."))
  )
    return;
  for (const k of [
    "retries",
    "revision",
    "defects",
    "durationMs",
    "freshTokens",
    "cacheRead",
    "interruptions",
    "regressions",
  ])
    if (
      (k === "retries" || s[k] !== undefined) &&
      (typeof s[k] !== "number" || !Number.isSafeInteger(s[k]) || (s[k] as number) < 0)
    )
      return;
  if (
    s.score !== undefined &&
    (typeof s.score !== "number" || !Number.isFinite(s.score) || s.score < 0 || s.score > 100)
  )
    return;
  if (s.firstPass !== undefined && typeof s.firstPass !== "boolean") return;
  return Object.fromEntries(
    fields.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]),
  ) as Sample;
}
export function validateSample(value: unknown): Sample {
  const sample = clean(value);
  if (!sample) throw new Error("Invalid performance sample.");
  return sample;
}
function location() {
  return hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "performance");
}
export function samplesFile() {
  return join(location(), "samples.sqlite");
}
function open(readOnly: boolean) {
  const file = samplesFile();
  if (!readOnly) mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = createRequire(import.meta.url)(
    "node:sqlite",
  ) as typeof import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly, timeout: 5000 });
  if (!readOnly) {
    chmodSync(file, 0o600);
    db.exec("CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  }
  return db;
}
export function readSamples(): Sample[] {
  if (setting("PERFORMANCE") === "off" || !existsSync(samplesFile()))
    return [];
  try {
    const db = open(true);
    try {
      return db
        .prepare("SELECT data FROM samples ORDER BY id")
        .all()
        .flatMap((row) => {
          try {
            return [validateSample(JSON.parse(String(row.data)))];
          } catch {
            return [];
          }
        });
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}
// False means disabled, already present, or not saved. Malformed input throws.
export function saveSample(sample: Sample): boolean {
  const value = validateSample(sample);
  if (setting("PERFORMANCE") === "off") return false;
  try {
    const db = open(false);
    try {
      // Trials are immutable. A later workflow revision can settle an earlier
      // pending/failed observation, but must not double-count the same delivery.
      const sql =
        value.source === "delivery" && value.revision !== undefined
          ? `INSERT INTO samples(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data
           WHERE json_valid(samples.data) AND json_extract(samples.data,'$.source')='delivery'
             AND json_extract(samples.data,'$.revision') < json_extract(excluded.data,'$.revision')`
          : "INSERT OR IGNORE INTO samples (id, data) VALUES (?, ?)";
      return db.prepare(sql).run(value.id, JSON.stringify(value)).changes === 1;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}
