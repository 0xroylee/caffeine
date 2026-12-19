import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Effect, Schema as S } from "effect";
import { createTextOnce } from "./shared/files.ts";

const label = S.String.check(S.isPattern(/\S/u));
const id = S.String.check(S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/));
const count = S.Number.check(S.isInt(), S.isGreaterThanOrEqualTo(0));
const positive = S.Number.check(S.isInt(), S.isGreaterThan(0));
const review = S.Struct({
  scope: id,
  mode: S.Literals(["required", "advisory"]),
  status: S.Literals([
    "IN_PROGRESS",
    "PASS",
    "NEEDS_CHANGES",
    "INSUFFICIENT_EVIDENCE",
    "INTERRUPTED",
  ]),
});
const checkpoint = S.Struct({
  id,
  title: label,
  state: S.Literals(["pending", "building", "reviewing", "correcting", "blocked", "passed"]),
  reason: S.optionalKey(label),
  round: S.optionalKey(positive),
  reviews: S.optionalKey(S.NonEmptyArray(review)),
});
const route = S.Struct({ provider: label, model: label, effort: S.optionalKey(label), fast: S.optionalKey(S.Boolean) });
const execution = S.Struct({
  blueprint: S.optionalKey(label),
  publication: S.optionalKey(S.Struct({ plugin: label, state: label, prUrl: S.optionalKey(label) })),
  roles: S.Array(S.Struct({
    role: label, requested: S.optionalKey(route), effective: S.optionalKey(route), session: S.optionalKey(label),
  })),
});
export type ExecutionProgress = typeof execution.Type;
export const decodeExecutionProgress = S.decodeUnknownSync(execution);
const snapshot = S.Struct({
  schemaVersion: S.Literal(1),
  revision: positive,
  coordinatorId: label,
  issue: S.optionalKey(label),
  title: label,
  action: S.NullOr(label),
  execution: S.optionalKey(execution),
  units: S.NonEmptyArray(
    S.Struct({
      id,
      freshTokens: S.optionalKey(S.Struct({ used: count, limit: positive })),
      checkpoints: S.NonEmptyArray(checkpoint),
    }),
  ),
});
export type Progress = typeof snapshot.Type;
const decode = S.decodeUnknownSync(snapshot, { onExcessProperty: "error" });

function unique(ids: readonly string[]) {
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate unit, checkpoint or scope ID.");
}
function parse(input: unknown): Progress {
  const data = decode(input);
  unique(data.units.map((u) => u.id));
  for (const unit of data.units) {
    unique(unit.checkpoints.map((c) => c.id));
    for (const c of unit.checkpoints) {
      if (c.state === "blocked" && !c.reason)
        throw new Error("A blocked checkpoint needs a reason.");
      const reviews = c.reviews ?? [];
      unique(reviews.map((r) => r.scope));
      if (c.round || reviews.length || c.state === "reviewing" || c.state === "passed") {
        if (!c.round || !reviews.some((r) => r.scope === "correctness" && r.mode === "required"))
          throw new Error("Include the round and required correctness review.");
      }
      if (c.state === "passed" && reviews.some((r) => r.mode === "required" && r.status !== "PASS"))
        throw new Error("Required scopes must pass before a checkpoint can pass.");
    }
  }
  return data;
}

function readRevision(folder: string, revision: number) {
  const file = join(folder, revision + ".json");
  const data = parse(JSON.parse(readFileSync(file, "utf8")));
  if (data.revision !== revision) throw new Error("Mismatched checkpoint revision.");
  return { data, savedAt: statSync(file).mtime.toISOString() };
}
export function latestProgress(run: string) {
  if (!statSync(run).isDirectory()) throw new Error("Expected a run directory.");
  const folder = join(run, "checkpoints");
  let files: string[];
  try {
    files = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let revision = 0;
  for (const name of files)
    if (/^[1-9]\d*\.json$/.test(name)) revision = Math.max(revision, Number.parseInt(name, 10));
  if (revision) return readRevision(folder, revision);
}

// Snapshots describe progress only. Acceptance still uses the frozen tree and review reports.
export function saveProgress(run: string, input: unknown) {
  const next = parse(input);
  const prev = latestProgress(run)?.data;
  if (isDeepStrictEqual(prev, next)) return next;
  if (next.revision !== (prev?.revision ?? 0) + 1)
    throw new Error("Expected the next revision. Reload progress before saving.");
  if (prev && (prev.coordinatorId !== next.coordinatorId || prev.issue !== next.issue))
    throw new Error("Checkpoint run identity changed.");
  for (const old of prev?.units ?? []) {
    const unit = next.units.find((u) => u.id === old.id);
    if (!unit) throw new Error("Keep existing units.");
    if (old.freshTokens && (!unit.freshTokens || unit.freshTokens.used < old.freshTokens.used))
      throw new Error("Keep cumulative token usage.");
    for (const c of old.checkpoints) {
      const current = unit.checkpoints.find((item) => item.id === c.id);
      if (!current || (current.round ?? 0) < (c.round ?? 0))
        throw new Error("Keep existing checkpoints and their review counts.");
      if (current.round === c.round) {
        for (const review of c.reviews ?? []) {
          if (!current.reviews?.some((r) => r.scope === review.scope && r.mode === review.mode))
            throw new Error("Keep assigned scopes and modes within a review round.");
        }
      }
    }
  }
  const folder = join(run, "checkpoints");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, next.revision + ".json");
  if (
    !Effect.runSync(createTextOnce(file, JSON.stringify(next, null, 2) + "\n")) &&
    !isDeepStrictEqual(readRevision(folder, next.revision).data, next)
  )
    throw new Error("Another writer saved this revision. Reload progress before saving.");
  return next;
}
