import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { RoleId } from "../routes/resolve.ts";
import { skillDescription } from "./factory-settings.ts";
import { readSkillBlob } from "./repo-config.ts";
import { skillEntryPath, validSkillName } from "./skill-scope.ts";
import { excludedSkillCompanion, validSkillFilePath } from "./worker-skill-paths.ts";

type FileMode = "100644" | "100755";
export type ProjectSkill = {
  description: string;
  files: { path: string; blob: string; mode: FileMode }[];
};
export type WorkerSkillsPin = {
  root: string;
  shared: string[];
  workers: Partial<Record<RoleId, string[]>>;
  project: Record<string, ProjectSkill>;
};
export type SkillSource = {
  kind: "worker-project" | "shared-project" | "worker-host" | "shared-host";
  path: string;
};
export type SkillFile = { path: string; contents: Buffer; mode: FileMode };
export type SelectedWorkerSkill = {
  name: string;
  description: string;
  source: SkillSource;
  shadowed: SkillSource[];
  searched: SkillSource[];
  invalid?: { source: SkillSource; reason: string }[];
  files?: SkillFile[];
};
export type WorkerSkillResolution = Partial<
  Record<
    RoleId,
    {
      selected: SelectedWorkerSkill[];
      missing: {
        name: string;
        searched: SkillSource[];
        invalid?: { source: SkillSource; reason: string };
      }[];
    }
  >
>;
type Options = {
  includeContents?: boolean;
  env?: NodeJS.ProcessEnv;
  pinned?: (source: SkillSource, name: string) => { description: string } | undefined;
  pinnedHost?: (name: string) => { source: SkillSource; description: string } | undefined;
};
type Candidate = { description: string; files?: SkillFile[] } | { error: string };

function hostRoots(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME || homedir();
  return [
    ...new Set([
      resolve(home, ".agents", "skills"),
      resolve(env.CODEX_HOME || join(home, ".codex"), "skills"),
      resolve(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills"),
      resolve(env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "skills"),
    ]),
  ];
}

function readRegularFile(directory: string, relative: string): Buffer {
  const path = join(directory, relative);
  if (realpathSync(path) !== path) throw new Error("Skill file resolves through a link.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Skill file must be a regular file.");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function hostFiles(directory: string, parent = ""): { path: string; mode: FileMode }[] {
  return readdirSync(join(directory, parent))
    .sort()
    .flatMap((name) => {
      if (excludedSkillCompanion(name)) return [];
      const path = parent ? `${parent}/${name}` : name;
      if (!validSkillFilePath(path)) throw new Error("Unsafe skill file path.");
      const stat = lstatSync(join(directory, path));
      if (stat.isDirectory()) return hostFiles(directory, path);
      if (!stat.isFile()) throw new Error("Skill file must be a regular file.");
      return [{ path, mode: stat.mode & 0o111 ? "100755" : "100644" }];
    });
}

function hostSkill(path: string, name: string, includeContents: boolean): Candidate | undefined {
  // Installers link the skill directory itself. Resolve that one boundary before inspecting files.
  let directory: string;
  try {
    directory = realpathSync(dirname(path));
    lstatSync(join(directory, "SKILL.md"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { error: (error as Error).message };
  }
  try {
    const entry = readRegularFile(directory, "SKILL.md");
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry);
    const description = skillDescription(text, name, path);
    const files = hostFiles(directory);
    return {
      description,
      ...(includeContents
        ? {
            files: files.map((file) => ({
              ...file,
              contents: file.path === "SKILL.md" ? entry : readRegularFile(directory, file.path),
            })),
          }
        : {}),
    };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function collectCandidate(
  repo: string,
  pin: WorkerSkillsPin,
  source: SkillSource,
  name: string,
  options: Options,
  includeContents: boolean,
): Candidate | undefined {
  const saved = options.pinned?.(source, name);
  if (saved) return saved;
  if (source.kind.endsWith("-host")) return hostSkill(source.path, name, includeContents);
  const skill = Object.hasOwn(pin.project, source.path) ? pin.project[source.path] : undefined;
  if (!skill) return undefined;
  return {
    description: skill.description,
    ...(includeContents
      ? {
          files: skill.files.map(({ path, blob, mode }) => {
            if (!validSkillFilePath(path) || (mode !== "100644" && mode !== "100755"))
              throw new Error(`Invalid pinned skill file in ${source.path}.`);
            return { path, mode, contents: readSkillBlob(repo, blob) };
          }),
        }
      : {}),
  };
}

function projectNames(pin: WorkerSkillsPin, root: string): string[] {
  return Object.keys(pin.project).flatMap((path) => {
    if (!path.startsWith(root + "/")) return [];
    const [name, entry, extra] = path.slice(root.length + 1).split("/");
    return validSkillName(name) && entry === "SKILL.md" && extra === undefined ? [name] : [];
  });
}

export function workerSkillNames(pin: WorkerSkillsPin | undefined, worker: RoleId): string[] {
  if (!pin) return [];
  return [
    ...new Set([
      ...pin.shared,
      ...projectNames(pin, `${pin.root}/skills`),
      ...(pin.workers[worker] ?? []),
      ...projectNames(pin, `${pin.root}/workers/${worker}/skills`),
    ]),
  ];
}

export function resolveWorkerSkills(
  repo: string,
  pin: WorkerSkillsPin | undefined,
  workers: readonly RoleId[],
  options: Options = {},
): WorkerSkillResolution {
  const resolved: WorkerSkillResolution = {};
  if (!pin) return resolved;
  const roots = hostRoots(options.env ?? process.env);
  for (const worker of workers) {
    const local = pin.workers[worker] ?? [];
    const names = workerSkillNames(pin, worker);
    if (!names.length) continue;
    const selected: SelectedWorkerSkill[] = [];
    const missing: NonNullable<WorkerSkillResolution[RoleId]>["missing"] = [];
    for (const name of names) {
      if (!validSkillName(name)) throw new Error(`Invalid pinned skill name for worker ${worker}.`);
      const entry = skillEntryPath(name);
      const hostKind = local.includes(name) ? "worker-host" : "shared-host";
      const declared = local.includes(name) || pin.shared.includes(name);
      const hostSources: SkillSource[] = declared
        ? roots.map((root) => ({ kind: hostKind, path: join(root, entry) }))
        : [];
      const committedSources: SkillSource[] = [
        { kind: "worker-project", path: `${pin.root}/workers/${worker}/skills/${entry}` },
        { kind: "shared-project", path: `${pin.root}/skills/${entry}` },
      ];
      const searched = [...committedSources, ...hostSources];
      let skill: SelectedWorkerSkill | undefined;
      let invalid: { source: SkillSource; reason: string } | undefined;
      let savedHost: SkillSource | undefined;
      for (const source of searched) {
        if (source === hostSources[0]) {
          const saved = !skill && options.pinnedHost?.(name);
          if (saved) {
            const original: SkillSource = { kind: hostKind, path: saved.source.path };
            skill = {
              name,
              source: original,
              description: saved.description,
              shadowed: [],
              searched: [
                ...committedSources,
                original,
                ...hostSources.filter((candidate) => candidate.path !== original.path),
              ],
            };
            break;
          }
          savedHost = hostSources.find((candidate) => options.pinned?.(candidate, name));
        }
        if (savedHost && source !== savedHost) continue;
        const candidate = collectCandidate(
          repo,
          pin,
          source,
          name,
          options,
          !skill && options.includeContents === true,
        );
        if (!candidate) continue;
        if ("error" in candidate) {
          const issue = { source, reason: candidate.error };
          if (skill) (skill.invalid ??= []).push(issue);
          else {
            invalid = issue;
            break;
          }
          continue;
        }
        if (skill) skill.shadowed.push(source);
        else {
          skill = { name, source, ...candidate, shadowed: [], searched };
          if (options.includeContents) break;
        }
      }
      if (skill) selected.push(skill);
      else missing.push({ name, searched, ...(invalid ? { invalid } : {}) });
    }
    resolved[worker] = { selected, missing };
  }
  return resolved;
}
