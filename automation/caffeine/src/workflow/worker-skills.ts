import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import { repoRootEffect } from "../intake-task/repo-config.ts";
import { validSkillFilePath } from "../intake-task/worker-skill-paths.ts";
import {
  resolveWorkerSkills,
  workerSkillNames,
  type WorkerSkillsPin,
  type SkillSource,
} from "../intake-task/worker-skills.ts";
import type { RoleId } from "../routes/resolve.ts";

export type WorkerSkillAssignment = {
  name: string;
  description: string;
  version: string;
  path: string;
};
export type WorkerSkillEnvironment = Pick<
  NodeJS.ProcessEnv,
  "HOME" | "CODEX_HOME" | "CLAUDE_CONFIG_DIR" | "PI_CODING_AGENT_DIR"
>;
type PinnedSkill = Omit<WorkerSkillAssignment, "path"> & { source: string };
type Settings = { baseline_commit: string; worker_skills?: WorkerSkillsPin };
type File = { path: string; mode: "100644" | "100755"; contents: Buffer };

export const WORKER_SKILL_INSTRUCTIONS =
  "Select skills by their metadata or explicit user request. Use the listed pinned paths to read SKILL.md for selected skills. " +
  "Read companion files on demand. Reuse guidance already read in this context at the same version.";
export function workerSkillGuidance(skills: WorkerSkillAssignment[] | undefined) {
  return skills?.length
    ? `Worker skills\n${JSON.stringify(skills, null, 2)}\n${WORKER_SKILL_INSTRUCTIONS}\n`
    : "";
}

export class WorkerSkillsUnavailableError extends Error {}
export class MissingWorkerSkillsError extends WorkerSkillsUnavailableError {}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const sha256 = /^[0-9a-f]{64}$/;
const changed = (path: string): never => {
  throw new WorkerSkillsUnavailableError(
    `Pinned worker skill data changed at ${path}. Restore the original data before retrying.`,
  );
};
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;
const permissions = (stat: { mode: number }) => stat.mode & 0o7777;

function directory(path: string, mode: number, create = false) {
  if (create) {
    try {
      mkdirSync(path, { mode });
    } catch (error) {
      if (errno(error) !== "EEXIST") throw error;
    }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || permissions(stat) !== mode) changed(path);
  return path;
}

function readFile(path: string, allowedModes: readonly number[], optional = false) {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (optional && errno(error) === "ENOENT") return;
    return changed(path);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !allowedModes.includes(permissions(stat))) return changed(path);
    return { bytes: readFileSync(fd), mode: permissions(stat) };
  } finally {
    closeSync(fd);
  }
}

function readPin(path: string): unknown {
  const data = readFile(path, [0o400], true);
  if (!data) return;
  try {
    return JSON.parse(data.bytes.toString("utf8"));
  } catch {
    return changed(path);
  }
}

function pinOnce(path: string, value: unknown) {
  const temp = path + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o400 });
  try {
    linkSync(temp, path);
  } catch (error) {
    if (errno(error) !== "EEXIST") throw error;
  } finally {
    unlinkSync(temp);
  }
}

// Length-framed bytes keep boundaries between arbitrary companion contents unambiguous.
function versionOf(files: File[]) {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(JSON.stringify([file.path, file.mode, file.contents.length]) + "\n");
    hash.update(file.contents);
  }
  return hash.digest("hex");
}

function readSnapshot(root: string, version: string) {
  const path = join(root, version);
  const walk = (dir: string): File[] => {
    const entries = readdirSync(directory(dir, 0o500));
    if (!entries.length) return changed(dir);
    return entries.flatMap((name) => {
      const child = join(dir, name);
      if (lstatSync(child).isDirectory()) return walk(child);
      const file = readFile(child, [0o400, 0o500])!;
      return [
        {
          path: relative(path, child).split(sep).join("/"),
          contents: file.bytes,
          mode: file.mode === 0o500 ? ("100755" as const) : ("100644" as const),
        },
      ];
    });
  };
  const files = walk(path);
  if (!files.some((file) => file.path === "SKILL.md") || versionOf(files) !== version)
    return changed(path);
  return join(path, "SKILL.md");
}

function saveSnapshot(root: string, files: File[]) {
  if (
    !files.some((file) => file.path === "SKILL.md") ||
    files.some((file) => !validSkillFilePath(file.path))
  ) {
    throw new WorkerSkillsUnavailableError("Worker skill contains an invalid companion path.");
  }
  const version = versionOf(files);
  const final = join(root, version);
  if (!lstatSync(final, { throwIfNoEntry: false })) {
    const temp = mkdtempSync(join(root, ".snapshot-"));
    const dirs = new Set([temp]);
    try {
      for (const file of files) {
        const dest = join(temp, file.path);
        for (let parent = dirname(dest); !dirs.has(parent); parent = dirname(parent))
          dirs.add(parent);
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        writeFileSync(dest, file.contents, {
          flag: "wx",
          mode: file.mode === "100755" ? 0o500 : 0o400,
        });
      }
      for (const dir of dirs) chmodSync(dir, 0o500);
      try {
        renameSync(temp, final);
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(errno(error) ?? "")) throw error;
      }
    } finally {
      if (lstatSync(temp, { throwIfNoEntry: false })) {
        for (const dir of dirs) {
          if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) chmodSync(dir, 0o700);
        }
        rmSync(temp, { recursive: true, force: true });
      }
    }
  }
  readSnapshot(root, version);
  return version;
}

function sourcePin(path: string, name: string, source?: string) {
  const pin = readPin(path) as PinnedSkill | undefined;
  if (pin === undefined) return;
  if (
    pin?.name !== name ||
    typeof pin.description !== "string" ||
    !sha256.test(pin.version) ||
    typeof pin.source !== "string" ||
    (source === undefined ? !isAbsolute(pin.source) : pin.source !== source)
  )
    return changed(path);
  return pin;
}

export function workerSkillRunRoot(repoRoot: string, run: string) {
  const inside = (path: string) => {
    const rel = relative(repoRoot, path);
    return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
  };
  const path = resolve(run);
  if (inside(path))
    throw new WorkerSkillsUnavailableError("Keep worker skills outside the checkout.");
  let parent = path;
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
  if (inside(resolve(realpathSync(parent), relative(parent, path)))) {
    throw new WorkerSkillsUnavailableError("Keep worker skills outside the checkout.");
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory() || inside(realpathSync(path))) return changed(path);
  return realpathSync(path);
}

export function workerSkillsForAssignment(
  repo: string,
  run: string,
  settings: Settings,
  worker: RoleId,
  env?: WorkerSkillEnvironment,
): WorkerSkillAssignment[] | undefined {
  const catalog = settings.worker_skills;
  if (!catalog) return;
  const names = workerSkillNames(catalog, worker);
  if (!names.length) return;
  const repoRoot = Effect.runSync(repoRootEffect(repo));
  const root = directory(join(workerSkillRunRoot(repoRoot, run), "worker-skills"), 0o700, true);
  const runPin = join(root, "settings.json");
  const settingsDigest = digest(JSON.stringify([settings.baseline_commit, catalog]));
  if (readPin(runPin) === undefined) pinOnce(runPin, settingsDigest);
  if (readPin(runPin) !== settingsDigest) return changed(runPin);
  const snapshots = directory(join(root, "snapshots"), 0o700, true);
  const assignments = directory(join(root, "assignments"), 0o700, true);
  const sources = directory(join(root, "sources"), 0o700, true);
  const assignment = join(assignments, worker + ".json");
  const sourceFile = (kind: "project" | "host", key: string) =>
    join(sources, digest(kind + ":" + key) + ".json");
  const pinFile = (name: string, source: string) =>
    isAbsolute(source) ? sourceFile("host", name) : sourceFile("project", source);
  const recover = () => {
    const saved = readPin(assignment) as PinnedSkill[] | undefined;
    if (saved === undefined) return;
    if (!Array.isArray(saved) || saved.length !== names.length) return changed(assignment);
    const matched = new Set(names);
    return saved.map((pin) => {
      if (
        !matched.delete(pin?.name) ||
        typeof pin.source !== "string" ||
        !isDeepStrictEqual(sourcePin(pinFile(pin.name, pin.source), pin.name, pin.source), pin)
      )
        return changed(assignment);
      return {
        name: pin.name,
        description: pin.description,
        version: pin.version,
        path: readSnapshot(snapshots, pin.version),
      };
    });
  };
  const saved = recover();
  if (saved) return saved;

  const result = resolveWorkerSkills(repoRoot, catalog, [worker], {
    includeContents: true,
    ...(env ? { env } : {}),
    pinned: (source: SkillSource, name: string) => {
      if (isAbsolute(source.path)) return;
      const path = sourceFile("project", source.path);
      const pin = sourcePin(path, name, source.path);
      return pin && { description: pin.description };
    },
    pinnedHost: (name) => {
      const pin = sourcePin(sourceFile("host", name), name);
      return (
        pin && {
          source: { kind: "shared-host", path: pin.source },
          description: pin.description,
        }
      );
    },
  })[worker];
  if (!result) throw new Error(`Missing worker skill resolution for ${worker}.`);
  if (result.missing.length) {
    throw new MissingWorkerSkillsError(
      `Install missing worker skills for ${worker} and retry. ` +
        result.missing
          .map(({ name, searched, invalid }) => {
            const locations = searched.map(({ path }) => path).join(", ");
            const problem = invalid ? ` Fix ${invalid.source.path} (${invalid.reason}).` : "";
            return `${name} (searched ${locations}).${problem}`;
          })
          .join(" "),
    );
  }

  const skills = result.selected.map(({ name, description, source, files }) => {
    const path = pinFile(name, source.path);
    const expectedSource = isAbsolute(source.path) ? undefined : source.path;
    const pinned = sourcePin(path, name, expectedSource);
    if (pinned) {
      readSnapshot(snapshots, pinned.version);
      return pinned;
    }
    if (!files) return changed(path);
    const version = saveSnapshot(snapshots, files);
    pinOnce(path, { name, description, version, source: source.path });
    return sourcePin(path, name, expectedSource) ?? changed(path);
  });
  pinOnce(assignment, skills);
  return recover() ?? changed(assignment);
}

// The Pi extension uses the existing role pin as an allowlist without sending its contents over the socket.
export function workerSkillManifest(run: string, worker: RoleId, skills: WorkerSkillAssignment[]) {
  const path = join(run, "worker-skills", "assignments", worker + ".json");
  const bytes = readFile(path, [0o400])!.bytes;
  let versions: unknown;
  try {
    const pin: PinnedSkill[] = JSON.parse(bytes.toString("utf8"));
    versions = pin.map(({ name, description, version }) => ({ name, description, version }));
  } catch {
    return changed(path);
  }
  const expected = skills.map(({ name, description, version }) => ({ name, description, version }));
  if (!isDeepStrictEqual(versions, expected)) return changed(path);
  return { worker, digest: createHash("sha256").update(bytes).digest("hex") };
}
