import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { hostPath } from "../shared/paths.ts";
import { IncompatibleRuntime, runtimeName, type RuntimeName } from "../shared/runtime-selection.ts";

type HostSettings = {
  schemaVersion: 1;
  runtime?: { default: RuntimeName | null; decided: boolean };
  [key: string]: unknown;
};

function readHostSettings(env: NodeJS.ProcessEnv, validateRuntime: boolean) {
  const parent = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  let path = join(parent, "caffeine", "host.json");
  try {
    path = hostPath(parent, "host.json");
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return { status: "absent", path } as const;
    if (!entry.isFile()) throw new Error("Expected a regular file.");
    const bytes = readFileSync(path);
    const value: HostSettings = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (value?.schemaVersion !== 1) throw new Error("Expected schemaVersion 1.");
    if (validateRuntime && value.runtime !== undefined) {
      if (!value.runtime || typeof value.runtime.decided !== "boolean")
        throw new Error("Expected a runtime decision.");
      if (value.runtime.default !== null) runtimeName(value.runtime.default);
      if (!value.runtime.decided && value.runtime.default !== null)
        throw new Error("An undecided runtime must have a null default.");
    }
    return { status: "ok", path, value, sha256: createHash("sha256").update(bytes).digest("hex") } as const;
  } catch (error) {
    return { status: "needs-repair", path, reason: (error as Error).message } as const;
  }
}

export function readHost(env: NodeJS.ProcessEnv = process.env) {
  return readHostSettings(env, true);
}

function repairMessage(host: Extract<ReturnType<typeof readHost>, { status: "needs-repair" }>) {
  return `Host settings need repair at ${host.path}: ${host.reason}`;
}

export function linkedRuntime() {
  const host = readHost();
  if (host.status === "needs-repair") throw new IncompatibleRuntime(repairMessage(host));
  return host.status === "ok" ? host.value.runtime?.default ?? undefined : undefined;
}

export function publicationBinding(repo: string) {
  const host = readHostSettings(process.env, false);
  if (host.status === "needs-repair") throw new Error(repairMessage(host));
  if (host.status === "absent") return undefined;
  const publication = host.value.publication;
  if (publication === undefined) return undefined;
  const invalid = () => new Error(`Host settings need repair at ${host.path}: invalid publication bindings for ${repo}.`);
  if (!publication || typeof publication !== "object" || !("bindings" in publication) ||
      !Array.isArray(publication.bindings) ||
      publication.bindings.some(binding => !binding || typeof binding.repo !== "string"))
    throw invalid();
  const matches = publication.bindings.filter(binding =>
    binding.repo.toLowerCase() === repo.toLowerCase(),
  );
  if (matches.length > 1 || (matches.length === 1 &&
      (typeof matches[0].plugin !== "string" || Object.keys(matches[0]).some(key => key !== "repo" && key !== "plugin"))))
    throw invalid();
  return matches[0]?.plugin as string | undefined;
}

export function writeHost(
  update: (value: HostSettings) => HostSettings,
  env: NodeJS.ProcessEnv = process.env,
) {
  const host = readHost(env);
  if (host.status === "needs-repair") throw new IncompatibleRuntime(repairMessage(host));
  const value = update(host.status === "ok" ? host.value : { schemaVersion: 1 });
  let temporary: string | undefined;
  try {
    const directory = dirname(host.path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const resolved = realpathSync(directory);
    temporary = join(resolved, `.host-${randomUUID()}.tmp`);
    writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temporary, join(resolved, "host.json"));
    return { path: host.path, value };
  } catch (error) {
    if (temporary && (error as NodeJS.ErrnoException).code !== "EEXIST") {
      try {
        unlinkSync(temporary);
      } catch (cleanup) {
        if ((cleanup as NodeJS.ErrnoException).code !== "ENOENT")
          throw new IncompatibleRuntime(`Cannot write host settings at ${host.path}: ${(error as Error).message}. Cannot remove ${temporary}: ${(cleanup as Error).message}`);
      }
    }
    throw new IncompatibleRuntime(`Cannot write host settings at ${host.path}: ${(error as Error).message}`);
  }
}

export function trustedRepo(checkout: string) {
  const host = readHost();
  if (host.status === "needs-repair") throw new IncompatibleRuntime(repairMessage(host));
  const root = host.status === "ok" ? host.value.repos : undefined;
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new IncompatibleRuntime(`Register the checkout and trusted checks in ${host.path} repos.`);
  const matches = Object.values(root).filter(entry =>
    entry && typeof entry === "object" && Array.isArray(entry.checkouts) && entry.checkouts.includes(checkout));
  const entry = matches[0];
  const invalid = () => new IncompatibleRuntime(`Missing or invalid trusted checkout, checks or slots in ${host.path} repos for ${checkout}.`);
  if (matches.length !== 1 || typeof entry.checksFile !== "string" || !entry.checksFile.startsWith("/"))
    throw invalid();
  if (!entry.slots || typeof entry.slots !== "object" || Array.isArray(entry.slots)) throw invalid();
  return { path: host.path, checksFile: entry.checksFile, slots: entry.slots as Record<string, unknown> };
}
