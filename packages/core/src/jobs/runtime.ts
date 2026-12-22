import { setting } from "../shared/environment.ts";
import { hostPath, packageRoot } from "../shared/paths.ts";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { parse } from "yaml";
import { selectRuntime, type RuntimeName } from "../shared/runtime-selection.ts";
import type { SavedJob } from "./store.ts";

const delivery = Schema.optionalKey(
  Schema.Struct({
    id: Schema.String,
    run: Schema.String,
    role: Schema.Literals(["implementer", "reviewer"]),
  }),
);
const Paseo = Schema.Struct({
  delivery,
  backend: Schema.Literal("paseo"),
  enabled: Schema.Boolean,
  host: Schema.NullOr(Schema.String),
  provider: Schema.Literals(["claude", "codex", "pi", "antigravity"]),
  advisory: Schema.optionalKey(Schema.Literal(true)),
  model: Schema.optionalKey(Schema.String),
  thinking: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.String),
});
const piFields = {
  harness: Schema.optionalKey(Schema.Literals(["pi", "claude", "codex"])),
  effort: Schema.optionalKey(Schema.Literals(["none", "low", "medium", "high", "xhigh", "max"])),
  fast: Schema.optionalKey(Schema.Boolean),
  provider: Schema.String,
  model: Schema.String,
  tools: Schema.Array(Schema.Literals(["read", "grep", "find", "ls", "bash", "edit", "write"])),
  startTimeoutMs: Schema.Number,
  thinking: Schema.optionalKey(Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"])),
};
const Herdr = Schema.Struct({
  backend: Schema.Literal("herdr"),
  enabled: Schema.Boolean,
  session: Schema.String,
  delivery,
  configRoot: Schema.String,
  ...piFields,
});
const Orca = Schema.Struct({
  backend: Schema.Literal("orca"),
  enabled: Schema.Boolean,
  dedicated: Schema.Boolean,
  userDataPath: Schema.String,
  statusExtension: Schema.String,
  delivery,
  ...piFields,
});
export const decodeRuntime = Schema.decodeUnknownSync(Schema.Union([Paseo, Herdr, Orca]));
export type Runtime = ReturnType<typeof decodeRuntime>;
export type Backend = Runtime["backend"];
export type JobIdentity = {
  id: string;
  checkout: string;
  runtime: Runtime;
  pane: string | null;
};
export type Binding = {
  target: string;
  session: string | null;
  generation: string | null;
  endpoint: string | null;
  processId?: number;
  workspaceId?: string;
};
const adoptedJobPrefix = "j-adopt-";

export function adoptedJobId(runtime: Runtime, binding: Binding) {
  const endpoint = runtime.backend === "paseo" ? runtime.host : binding.endpoint;
  return adoptedJobPrefix + createHash("sha256").update(JSON.stringify([runtime.backend, endpoint, binding.target])).digest("hex");
}

export function isAdoptedJobId(id: string) {
  return id.startsWith(adoptedJobPrefix);
}
export type Observation = {
  status: string;
  at: string;
  send: boolean;
  waiting?: "permission";
  lastStatus?: string;
  lastAt?: string;
};
export type Receipt = { input: string; output: string | null; interrupted?: true };
export type NativeDispatch = { admit(publish: () => void): boolean; beforeSpawn?: () => void; resetAfterAbort?: () => void };
export type RuntimeAdapter = {
  adopt?(target: string, host: string | null): Promise<{ checkout: string; runtime: Runtime; binding: Binding }>;
  launch(job: SavedJob, dispatch?: NativeDispatch): Promise<void>;
  find(job: SavedJob, recover?: {
    maxAttempts: number;
    beforeRetry?: (() => void) | undefined;
    dispatch?: NativeDispatch;
  }): Promise<Binding | null>;
  observe(job: SavedJob, binding: Binding): Promise<Observation>;
  submit(job: SavedJob, binding: Binding, prompt: string, dispatch?: NativeDispatch): Promise<void>;
  receipt(job: SavedJob, binding: Binding, prompt: string): Promise<Receipt | null>;
  finishedAfterExit?(job: SavedJob, binding: Binding): Promise<boolean>;
};

export class Refused extends Error {}
// A native launch can exit after accepting READY without a usable binding.
export class NativeLaunchExhausted extends Refused {
  static readonly reason = "Native launch READY interrupted and the attempt budget is exhausted.";
  readonly acceptedPrompt: string;
  constructor(acceptedPrompt: string) {
    super(NativeLaunchExhausted.reason);
    this.acceptedPrompt = acceptedPrompt;
  }
}
// An adapter can release a durable intent only if no external call was made.
export class DeferredBeforeDispatch extends Refused {}
export class NativeDispatchDeferred extends DeferredBeforeDispatch {
  readonly retryable: boolean;
  constructor(message: string, retryable = true) {
    super(message);
    this.retryable = retryable;
  }
}

export const orcaSlot = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

// Keep the persisted pane_key encoding stable. The read-only store must not
// load live adapters (Orca itself reads the store to verify its inventory).
export function jobPaneKey(runtime: Runtime, pane: string | undefined) {
  switch (runtime.backend) {
    case "paseo":
      if (pane) throw new Refused("--pane applies to local Pi workers.");
      return null;
    case "herdr":
      if (!pane) throw new Refused("Pass --pane for the configured Herdr session.");
      return JSON.stringify([runtime.configRoot, runtime.session, pane]);
    case "orca":
      if (!pane || !orcaSlot.test(pane))
        throw new Refused("Pass a valid dedicated Orca worker slot with --pane.");
      return JSON.stringify(["orca", runtime.userDataPath, pane]);
  }
}

export function jobStatePath() {
  const path =
    setting("WORKER_STATE") ?? hostPath(join(homedir(), ".local/state"), "workers");
  if (!isAbsolute(path)) throw new Error("CAFFEINE_WORKER_STATE must be an absolute path.");
  return path;
}

export function herdrConfigRoot() {
  return resolve(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"));
}

function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a mapping in workers.yaml.");
  return value as Record<string, unknown>;
}
export function workerSettings(native?: Backend, standalone?: Backend | "default", fallback?: () => RuntimeName) {
  const path =
    setting("WORKER_CONFIG") ?? hostPath(join(homedir(), ".config"), "workers.yaml");
  let raw: Record<string, unknown>;
  try {
    raw = obj(parse(readFileSync(path, "utf8"), { uniqueKeys: true }));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    if (setting("WORKER_CONFIG"))
      throw new Error("Worker configuration file does not exist.");
    raw = { schemaVersion: 1 };
  }
  if (raw.schemaVersion !== 1) throw new Error("Expected workers.yaml schemaVersion 1.");
  const selected = selectRuntime(raw.defaultBackend ?? fallback?.() ?? "paseo", "job");
  const backends = obj(raw.backends ?? {});
  const paseoRaw = obj(backends.paseo ?? {});
  const herdrRaw = obj(backends.herdr ?? {});
  const orcaRaw = obj(backends.orca ?? {});
  if (paseoRaw.advisory !== undefined) throw new Error("Advisory profiles are assigned by caffeine blueprint.");
  if (paseoRaw.role !== undefined) throw new Error("Paseo job roles are assigned by caffeine job start.");
  if (paseoRaw.provider === "antigravity")
    throw new Error("Select Antigravity through a Paseo planner role.");
  if (paseoRaw.mode !== undefined && paseoRaw.mode !== "auto")
    throw new Error("Paseo Claude jobs use auto mode.");
  if ([herdrRaw, orcaRaw].some(raw => raw.harness !== undefined || raw.effort !== undefined || raw.fast !== undefined))
    throw new Error("Native harness settings come from delivery routes.");
  if (paseoRaw.delivery !== undefined || herdrRaw.delivery !== undefined)
    throw new Error("Delivery identities are assigned by caffeine delivery.");
  if (herdrRaw.kinds !== undefined && JSON.stringify(herdrRaw.kinds) !== '["pi"]')
    throw new Error("The Herdr adapter supports Pi.");
  const paseoOptions = { ...paseoRaw };
  delete paseoOptions.mode;
  const paseo = Schema.decodeUnknownSync(Paseo)({
    enabled: true,
    host: null,
    provider: "claude",
    ...paseoOptions,
    backend: "paseo",
  });
  const herdrOptions = { ...herdrRaw };
  delete herdrOptions.thinking;
  const herdr = Schema.decodeUnknownSync(Herdr)({
    enabled: false,
    session: "caffeine",
    provider: "",
    model: "",
    tools: [],
    startTimeoutMs: 30_000,
    ...herdrOptions,
    backend: "herdr",
    configRoot: herdrConfigRoot(),
  });
  if (orcaRaw.delivery !== undefined) throw new Error("Delivery identities are assigned by caffeine delivery.");
  const orca = Schema.decodeUnknownSync(Orca)({ enabled: false, dedicated: false, userDataPath: "", statusExtension: "", provider: "", model: "", tools: [], startTimeoutMs: 30_000, ...orcaRaw, backend: "orca" });
  const selectedJob = standalone === "default" ? selected : standalone;
  const validatePi = (backend: Backend) => !native && (!selectedJob || selectedJob === backend);
  if (orca.enabled && (!selectedJob || selectedJob === "orca") &&
      (!orca.dedicated || !isAbsolute(orca.userDataPath) || (validatePi("orca") && (!isAbsolute(orca.statusExtension) || !orca.provider || !orca.model))))
    throw new Error("Orca requires dedicated: true, absolute userDataPath and statusExtension paths, and a Pi provider and model.");
  if (!Number.isSafeInteger(orca.startTimeoutMs) || orca.startTimeoutMs < 1000 || orca.startTimeoutMs > 60_000)
    throw new Error("Specify an Orca timeout between 1000 and 60000 ms.");
  if (
    !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(herdr.session) ||
    !Number.isSafeInteger(herdr.startTimeoutMs) ||
    herdr.startTimeoutMs < 1000 ||
    herdr.startTimeoutMs > 60_000
  )
    throw new Error("Specify a valid Herdr session and timeout between 1000 and 60000 ms.");
  if (herdr.enabled && validatePi("herdr") && (!herdr.provider || !herdr.model))
    throw new Error("Set the Herdr Pi provider and model in workers.yaml.");
  if (paseo.host && !isPaseoLoopback(paseo.host))
    throw new Error("Paseo jobs require the local daemon or an explicit loopback endpoint.");
  // Check commands belong to the host. Only their resolved argv is saved on a
  // delivery, so changing the default file cannot redirect a resumed run.
  return { selected, paseo, herdr, orca, orcaChecksFile: orcaRaw.checksFile, configPath: path } as const;
}

export function isPaseoLoopback(host: string) {
  return /^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(host);
}

export type PaseoProfile = Extract<Runtime, { backend: "paseo" }>;
export type HerdrProfile = Extract<Runtime, { backend: "herdr" }>;
export type PiProfile = Extract<Runtime, { backend: "herdr" | "orca" }>;
export function nativeHarness(profile: Runtime) {
  return profile.backend === "paseo" || profile.harness === "pi" ? undefined : profile.harness;
}

export function nativeWorkerProfile(backend: PiProfile["backend"]) {
  const profile = workerSettings(backend)[backend];
  if (!profile.enabled) throw new Refused(backend + " is disabled in workers.yaml.");
  return profile;
}

export function localProfile(backend: PiProfile["backend"] = "herdr", settings = workerSettings(undefined, backend)) {
  const profile = settings[backend];
  if (!profile.enabled) throw new Refused(backend + " is disabled in workers.yaml.");
  if (!profile.tools.includes("read") || !profile.tools.some((t) => t === "edit" || t === "write"))
    throw new Refused(
      "Local delivery requires read and edit or write in the Pi tool allowlist.",
    );
  return profile;
}

export const workerCommandTimeoutMs = 12_000;
export function command(name: string, args: string[], cwd: string, timeout = workerCommandTimeoutMs) {
  return execFileSync(name, args, {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
export const json = (name: string, args: string[], cwd: string, timeout?: number): unknown =>
  JSON.parse(command(name, args, cwd, timeout));

export function workerAssets() {
  return resolve(setting("WORKER_ASSETS") ?? join(packageRoot(import.meta.url), "runtime/workers"));
}

export const maxPromptBytes = 12_000;

export function operationPrompt(marker: string, text: string) {
  return marker + "\n\n" + text;
}
