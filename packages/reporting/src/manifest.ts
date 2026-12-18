import { setting } from "@caffeine/core/shared/environment";
import { hostPath } from "@caffeine/core/shared/paths";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
export type Manifest = { suite: string; cases: string[]; models: string[]; minRuns: number };
const path = () =>
  join(
    hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "performance"),
    "suites",
  );
const id = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,99}$/.test(v) && !v.includes("..");
function list(a: unknown, min: number): a is string[] {
  return (
    Array.isArray(a) &&
    a.length >= min &&
    a.every((x) => typeof x === "string" && x.split("/").every(id)) &&
    new Set(a).size === a.length
  );
}
export function manifest(value: unknown): Manifest {
  const s = value as Manifest;
  if (
    !s ||
    !id(s.suite) ||
    !list(s.cases, 3) ||
    s.cases.some((x) => x.includes("/")) ||
    !list(s.models, 2) ||
    !Number.isSafeInteger(s.minRuns) ||
    s.minRuns < 2
  )
    throw new Error(
      "A trial manifest needs a suite ID, at least three distinct cases, two models and two runs per model and case.",
    );
  return { suite: s.suite, cases: s.cases, models: s.models, minRuns: s.minRuns };
}
export function saveManifest(s: Manifest) {
  if (setting("PERFORMANCE") === "off")
    throw new Error("Performance collection is disabled.");
  const dir = path(),
    value = manifest(s);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, value.suite + ".json");
  try {
    writeFileSync(file, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    if (!isDeepStrictEqual(JSON.parse(readFileSync(file, "utf8")), value))
      throw new Error("This suite already has a different manifest. Use a new suite ID.");
  }
}
export function readManifests(): Manifest[] {
  const dir = path();
  if (setting("PERFORMANCE") === "off" || !existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .sort()
      .flatMap((file) => {
        if (!file.endsWith(".json")) return [];
        try {
          const spec = manifest(JSON.parse(readFileSync(join(dir, file), "utf8")));
          return file === spec.suite + ".json" ? [spec] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}
