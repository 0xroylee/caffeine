import { hostPath } from "../shared/paths.ts";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Tokens } from "./judge.ts";
export type RecordScore = {
  schemaVersion: 1; repo: string; pr: number; headSha: string; scorer: string; scorerName: string;
  scorerHash: string; builtin: boolean; judgeModel: string; briefHash?: string;
  briefSource?: { file?: string; issues?: number[]; comments?: number[] };
  sizes?: { rubric: number; labels: number; brief: number; diff: number; total: number; limit: number };
  savedAt: string; durationMs?: number; label?: string; score?: number; pass?: boolean; reason?: string; tokens?: Tokens; notScored?: string;
};
export const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export function root() { return hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "scores"); }
/** Resolve symlinks even when the final state directories do not yet exist. */
export function resolveStatePath(path: string): string {
  let current = path;
  const missing: string[] = [];
  for (;;) {
    try { return join(realpathSync(current), ...missing.reverse()); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      missing.push(basename(current)); current = parent;
    }
  }
}
export function stateInsideRepo(state: string, repo: string): boolean {
  const path = relative(realpathSync(repo), resolveStatePath(state));
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}
export function pathFor(state: string, repo: string, pr: number, scorer: string) { return join(state, ...repo.split("/"), `pr-${pr}--${scorer}.json`); }
export function valid(record: any): record is RecordScore {
  if (record?.schemaVersion !== 1 || typeof record.repo !== "string" || !Number.isSafeInteger(record.pr) || record.pr <= 0 || typeof record.scorer !== "string" || typeof record.scorerName !== "string" || typeof record.scorerHash !== "string" || typeof record.builtin !== "boolean" || typeof record.judgeModel !== "string" || typeof record.savedAt !== "string" || typeof record.headSha !== "string") return false;
  if (typeof record.notScored === "string") return record.label === undefined;
  if (record.notScored !== undefined || typeof record.label !== "string" || typeof record.score !== "number" || !Number.isFinite(record.score) || record.score < 0 || record.score > 1 || typeof record.pass !== "boolean" || typeof record.reason !== "string" || typeof record.briefHash !== "string" || !record.briefSource || !record.sizes) return false;
  const tokenKeys = ["input", "output", "cacheCreation", "cacheRead", "total"];
  const sizeKeys = ["rubric", "labels", "brief", "diff", "total", "limit"];
  if (!tokenKeys.every(key => Number.isSafeInteger(record.tokens?.[key]) && record.tokens[key] >= 0) || !sizeKeys.every(key => Number.isSafeInteger(record.sizes[key]) && record.sizes[key] >= 0)) return false;
  return record.tokens.total === record.tokens.input + record.tokens.output + record.tokens.cacheCreation + record.tokens.cacheRead;
}
export function read(state: string, repo: string, pr: number, scorer: string): RecordScore | undefined {
  try { const value = JSON.parse(readFileSync(pathFor(state, repo, pr, scorer), "utf8")); return valid(value) && value.repo === repo && value.pr === pr && value.scorer === scorer ? value : undefined; } catch { return undefined; }
}
export function save(state: string, value: RecordScore) {
  const path = pathFor(state, value.repo, value.pr, value.scorer);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try { writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 }); renameSync(temp, path); }
  finally { try { unlinkSync(temp); } catch { /* Already renamed or never created. */ } }
}
export function all(state: string, repo: string, warn: (message: string) => void): RecordScore[] {
  const dir = join(state, ...repo.split("/"));
  let names: string[];
  try { names = readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  const values: RecordScore[] = [];
  for (const name of names.filter(n => /^pr-\d+--[a-z0-9][a-z0-9-]*\.json$/.test(n)).sort()) {
    try { const value = JSON.parse(readFileSync(join(dir, name), "utf8")); if (!valid(value) || value.repo !== repo) throw new Error(); values.push(value); }
    catch { warn(`Warning: skipped unreadable score ${name}`); }
  }
  return values;
}
