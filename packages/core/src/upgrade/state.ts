import { hostPath } from "../shared/paths.ts";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { defaultBlueprint, validateBlueprint, type Blueprint } from "../workflow/blueprint.ts";

const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map(
            (key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
          )
          .join(",")}}`
      : JSON.stringify(value);
export const sameValue = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const projectPath = (repo: string) => {
  try {
    const checkout = realpathSync(repo);
    const common = execFileSync("git", ["-C", checkout, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return realpathSync(resolve(checkout, common));
  } catch {
    try {
      return realpathSync(repo);
    } catch {
      return resolve(repo);
    }
  }
};
const root = () =>
  hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "upgrades");
// Managed ticket delivery clones the same GitHub project per issue.
// Host policy is still authorized against the explicit operator checkout.
export function projectKey(repo: string) {
  try {
    // Match the managed worker's first effective fetch URL, including Git URL rewrites.
    const remote = execFileSync("git", ["-C", repo, "remote", "get-url", "origin"], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      },
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .replace(/\.git$/, "");
    const slug =
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9-]+\/[a-z0-9_.-]+)$/i.exec(
        remote,
      )?.[1];
    if (slug) return "github:" + slug.toLowerCase();
  } catch {
    /* No recognized GitHub origin. Keep state local to the Git common directory. */
  }
  return projectPath(repo);
}
const file = (repo: string) => join(root(), sha(projectKey(repo)), "state.sqlite");
export type WorkerApprovals = Record<string, string[]>;
type Version = { blueprint: Blueprint; parent: string | null; approvedWorkers?: WorkerApprovals };
type Head = {
  origin: string;
  active: string;
  revision?: number;
  versions: Record<string, Version>;
};
type Db = import("node:sqlite").DatabaseSync;
function open(repo: string, write: boolean): Db | undefined {
  const path = file(repo);
  if (!write) {
    try {
      lstatSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }
  if (write) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const dir = lstatSync(dirname(path));
    if (
      !dir.isDirectory() ||
      dir.isSymbolicLink() ||
      dir.mode & 0o077 ||
      (typeof process.getuid === "function" && dir.uid !== process.getuid())
    )
      throw new Error("Upgrade state directory must be private and owned by the operator.");
    if (existsSync(path) && (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()))
      throw new Error("Invalid upgrade state file.");
  }
  const dirStat = lstatSync(dirname(path));
  if (
    !dirStat.isDirectory() ||
    dirStat.isSymbolicLink() ||
    dirStat.mode & 0o077 ||
    (typeof process.getuid === "function" && dirStat.uid !== process.getuid())
  )
    throw new Error("Upgrade state directory must be private and owned by the operator.");
  if (existsSync(path)) {
    const st = lstatSync(path);
    if (
      !st.isFile() ||
      st.isSymbolicLink() ||
      st.mode & 0o077 ||
      (typeof process.getuid === "function" && st.uid !== process.getuid())
    )
      throw new Error("Upgrade state file must be private and owned by the operator.");
  }
  const { DatabaseSync } = createRequire(import.meta.url)(
    "node:sqlite",
  ) as typeof import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: !write, timeout: 5000 });
  if (write) {
    chmodSync(path, 0o600);
    db.exec(
      "CREATE TABLE IF NOT EXISTS head (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
    );
  }
  return db;
}
function head(db: Db): Head | undefined {
  const row = db.prepare("SELECT data FROM head WHERE id=1").get();
  return row ? (JSON.parse(String(row.data)) as Head) : undefined;
}
function put(db: Db, value: Head) {
  db.prepare("INSERT INTO head VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(
    JSON.stringify(value),
  );
}
function transaction<T>(db: Db, action: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function protectedChange(
  base: Blueprint,
  candidate: Blueprint,
  allowSame = false,
  approvals: WorkerApprovals = {},
) {
  const a = structuredClone(base),
    b = structuredClone(candidate);
  for (const [id, stage] of Object.entries(a.stages)) {
    const next = b.stages[id];
    if (!next || !next.prompt.startsWith(stage.prompt))
      throw new Error("Candidate may only append stage prompt guidance.");
    next.prompt = stage.prompt;
    if (next.worker !== stage.worker && approvals[id]?.includes(next.worker))
      next.worker = stage.worker;
  }
  b.digest = a.digest;
  if (!sameValue(a, b)) throw new Error("Candidate changes protected graph or worker rules.");
  if (!allowSame && base.digest === candidate.digest)
    throw new Error("Candidate must change a prompt.");
}
export function validateWorkerChanges(
  tree: string,
  original: Blueprint,
  candidate: Blueprint,
  runtime: string,
) {
  for (const [id, stage] of Object.entries(candidate.stages)) {
    if (stage.worker === original.stages[id]?.worker) continue;
    if (runtime !== "paseo")
      throw new Error("A worker upgrade requires Paseo. Herdr and Orca use fixed Pi assignments.");
    const root = tree.includes("\t.coffee-bean\0") ? ".coffee-bean" : ".caffeine";
    const path = `${root}/workers/${stage.worker}/worker.md`;
    const found = tree
      .split("\0")
      .some((line) => /^100(644|755) blob [a-f0-9]{40}\t/.test(line) && line.endsWith("\t" + path));
    if (!found)
      throw new Error(
        `Approved worker ${stage.worker} must be committed in the project's factory.`,
      );
  }
}
function checked(h: Head, original: Blueprint, checks: readonly string[]): Blueprint {
  if (
    !h ||
    h.origin !== original.digest ||
    !h.versions ||
    !h.versions[h.origin] ||
    !h.versions[h.active]
  )
    throw new Error("Active upgrade is stale or invalid for this project's committed Blueprint.");
  if (!sameValue(h.versions[h.origin]!.blueprint, original))
    throw new Error("Upgrade origin does not match the committed Blueprint.");
  const value = h.versions[h.active]!.blueprint;
  validateBlueprint(value, checks);
  protectedChange(original, value, true, h.versions[h.active]!.approvedWorkers ?? {});
  return value;
}
export function activeBlueprint(
  repo: string,
  original: Blueprint | undefined,
  checks: readonly string[],
): Blueprint | undefined {
  const db = open(repo, false);
  if (!db) return original;
  try {
    const h = head(db);
    return h ? checked(h, original ?? defaultBlueprint, checks) : original;
  } finally {
    db.close();
  }
}
export function status(repo: string) {
  const db = open(repo, false);
  if (!db) return { active: null, versions: [] };
  try {
    const h = head(db);
    const latest = db
      .prepare(
        "SELECT json_extract(data,'$.evidence.suite') AS suite, json_extract(data,'$.upgrade.reason') AS reason FROM operations ORDER BY rowid DESC LIMIT 1",
      )
      .get();
    return {
      ...(h ? { origin: h.origin } : {}),
      active: h?.active ?? null,
      versions: Object.entries(h?.versions ?? {}).map(([digest, v]) => ({
        digest,
        parent: v.parent,
      })),
      ...(latest ? { lastTrial: String(latest.suite) + " · " + String(latest.reason) } : {}),
    };
  } finally {
    db.close();
  }
}
export function activeState(repo: string) {
  const db = open(repo, false);
  if (!db) return { active: null, revision: 0 };
  try {
    const h = head(db);
    return { active: h?.active ?? null, revision: h?.revision ?? 0 };
  } finally {
    db.close();
  }
}
export function lookupOperation(repo: string, id: string): unknown | undefined {
  const db = open(repo, false);
  if (!db) return;
  try {
    const row = db.prepare("SELECT data FROM operations WHERE id=?").get(id);
    return row ? JSON.parse(String(row.data)) : undefined;
  } finally {
    db.close();
  }
}
// Promotion and its execution receipt commit together. The caller supplies only its in-memory execution evidence.
export function completeOperation(
  repo: string,
  id: string,
  receipt: unknown,
  origin: Blueprint,
  baseline: Blueprint,
  candidate: Blueprint,
  checks: readonly string[],
  promote: boolean,
  approvals: WorkerApprovals = {},
  expectedRevision = 0,
  activation?: { check: () => void; source?: { id: string; receipt: unknown } },
) {
  const db = open(repo, true)!;
  try {
    return transaction(db, () => {
      const source = activation?.source;
      if (source) {
        const row = db.prepare("SELECT data FROM operations WHERE id=?").get(source.id);
        if (!row || !sameValue(JSON.parse(String(row.data)), source.receipt))
          throw new Error("Local trial receipt changed before adoption.");
      }
      const existing = db.prepare("SELECT data FROM operations WHERE id=?").get(id);
      if (existing)
        throw new Error("Trial operation completed concurrently; retry to recover its receipt.");
      let h = head(db);
      if (!h)
        h = {
          origin: origin.digest,
          active: origin.digest,
          versions: { [origin.digest]: { blueprint: origin, parent: null } },
        };
      if ((h.revision ?? 0) !== expectedRevision)
        throw new Error(
          "Active Blueprint changed during trials; rerun against the current version.",
        );
      const current = checked(h, origin, checks);
      if (current.digest !== baseline.digest || !sameValue(current, baseline))
        throw new Error(
          "Active Blueprint changed during trials; rerun against the current version.",
        );
      validateBlueprint(candidate, checks);
      protectedChange(baseline, candidate, false, approvals);
      protectedChange(origin, candidate, false, approvals);
      if (promote) {
        activation?.check();
        if (
          h.versions[candidate.digest] &&
          !sameValue(h.versions[candidate.digest]!.blueprint, candidate)
        )
          throw new Error("Immutable Blueprint version conflict.");
        h.versions[candidate.digest] ??= {
          blueprint: candidate,
          parent: baseline.digest,
          approvedWorkers: approvals,
        };
        h.active = candidate.digest;
        h.revision = (h.revision ?? 0) + 1;
        put(db, h);
      }
      db.prepare("INSERT INTO operations VALUES (?, ?)").run(id, JSON.stringify(receipt));
      return receipt;
    });
  } finally {
    db.close();
  }
}
export function rollback(repo: string, target: string) {
  if (!/^[a-f0-9]{64}$/.test(target))
    throw new Error("Supply a Blueprint version digest with --version.");
  const db = open(repo, false);
  if (!db) throw new Error("No promoted Blueprint exists.");
  db.close();
  const writable = open(repo, true)!;
  try {
    return transaction(writable, () => {
      const h = head(writable);
      if (!h || !h.versions[target]) throw new Error("Unknown Blueprint version.");
      const old = h.active;
      if (old !== target) {
        h.active = target;
        h.revision = (h.revision ?? 0) + 1;
        put(writable, h);
      }
      return { active: target, previous: old, changed: old !== target };
    });
  } finally {
    writable.close();
  }
}
