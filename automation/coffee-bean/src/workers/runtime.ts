import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { parse } from "yaml";
import { selectRuntime } from "../shared/runtime-selection.ts";
import type { SavedJob } from "./store.ts";

const Paseo = Schema.Struct({
  harness: Schema.optionalKey(Schema.Never),
  backend: Schema.Literal("paseo"),
  enabled: Schema.Boolean,
  host: Schema.NullOr(Schema.String),
  provider: Schema.Literals(["claude", "pi"]),
  model: Schema.optionalKey(Schema.String),
  thinking: Schema.optionalKey(Schema.String),
});
const Herdr = Schema.Struct({
  harness: Schema.optionalKey(Schema.Never),
  backend: Schema.Literal("herdr"),
  enabled: Schema.Boolean,
  session: Schema.String,
  delivery: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      run: Schema.String,
      role: Schema.Literals(["implementer", "reviewer"]),
    }),
  ),
  configRoot: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  tools: Schema.Array(Schema.Literals(["read", "grep", "find", "ls", "bash", "edit", "write"])),
  startTimeoutMs: Schema.Number,
});
const Orca = Schema.Struct({
  harness: Schema.optionalKey(Schema.Never),
  backend: Schema.Literal("orca"),
  enabled: Schema.Boolean,
  dedicated: Schema.Boolean,
  userDataPath: Schema.String,
  statusExtension: Schema.String,
  delivery: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      run: Schema.String,
      role: Schema.Literals(["implementer", "reviewer"]),
    }),
  ),
  provider: Schema.String,
  model: Schema.String,
  tools: Schema.Array(Schema.Literals(["read", "grep", "find", "ls", "bash", "edit", "write"])),
  startTimeoutMs: Schema.Number,
});
const dsh = {
  harness: Schema.Literal("dsh"),
  enabled: Schema.Boolean,
  provider: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  thinking: Schema.optionalKey(Schema.NonEmptyString),
};
const PaseoDsh = Schema.Struct({
  ...dsh,
  backend: Schema.Literal("paseo"),
  host: Schema.NullOr(Schema.String),
});
const OrcaDsh = Schema.Struct({
  ...dsh,
  backend: Schema.Literal("orca"),
  dedicated: Schema.Literal(true),
  userDataPath: Schema.String,
  delivery: Schema.optionalKey(Schema.Never),
});
export const decodeRuntime = Schema.decodeUnknownSync(
  Schema.Union([Paseo, Herdr, Orca, PaseoDsh, OrcaDsh]),
);
export type Runtime = ReturnType<typeof decodeRuntime>;
export type Dsh = Extract<Runtime, { harness: "dsh" }>;

// Both hosts accept the opaque ACP model ID. A bare name can select another provider.
export function dshModel(route: Dsh) {
  return JSON.stringify([route.provider, route.model]);
}

export function verifyDsh(route: Dsh, model: unknown, effort: unknown) {
  if (model !== dshModel(route) || (route.thinking && effort !== route.thinking))
    throw new Refused(
      "DeepSeek Harness model or effort differs from the pinned job. Check the host's DSH model list.",
    );
}
export type Backend = Runtime["backend"];
export type JobIdentity = {
  id: string;
  checkout: string;
  runtime: Runtime;
  pane: string | null;
};
export const ready = (job: JobIdentity) => "READY " + job.id;
export const readyPrompt = (job: JobIdentity) =>
  `Reply only ${ready(job)}. Use no tools and wait for the next message.`;
export type Binding = {
  target: string;
  session: string | null;
  generation: string | null;
  endpoint: string | null;
  processId?: number;
};
export type Observation = {
  status: string;
  at: string;
  send: boolean;
  lastStatus?: string;
  lastAt?: string;
};
export type Receipt = { input: string; output: string | null };
export type RuntimeAdapter = {
  launch(job: SavedJob): Promise<void>;
  find(job: SavedJob): Promise<Binding | null>;
  observe(job: SavedJob, binding: Binding): Promise<Observation>;
  submit(job: SavedJob, binding: Binding, prompt: string): Promise<void | Receipt>;
  receipt(
    job: SavedJob,
    binding: Binding,
    prompt: string,
    input?: string | null,
  ): Promise<Receipt | null>;
  finishedAfterExit?(job: SavedJob, binding: Binding): Promise<boolean>;
};

export class Refused extends Error {}

export function jobStatePath() {
  const path =
    process.env.COFFEE_WORKER_STATE ?? join(homedir(), ".local/state/coffee-bean/workers");
  if (!isAbsolute(path)) throw new Error("COFFEE_WORKER_STATE must be an absolute path.");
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
export function workerSettings() {
  const path =
    process.env.COFFEE_WORKER_CONFIG ?? join(homedir(), ".config/coffee-bean/workers.yaml");
  let raw: Record<string, unknown>;
  try {
    raw = obj(parse(readFileSync(path, "utf8"), { uniqueKeys: true }));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    if (process.env.COFFEE_WORKER_CONFIG)
      throw new Error("Worker configuration file does not exist.");
    raw = { schemaVersion: 1 };
  }
  if (raw.schemaVersion !== 1) throw new Error("Expected workers.yaml schemaVersion 1.");
  const selected = selectRuntime(raw.defaultBackend ?? "paseo", "job");
  const backends = obj(raw.backends ?? {});
  const paseoRaw = obj(backends.paseo ?? {});
  const herdrRaw = obj(backends.herdr ?? {});
  const orcaRaw = obj(backends.orca ?? {});
  if (paseoRaw.mode !== undefined && paseoRaw.mode !== "auto")
    throw new Error("Paseo Claude jobs use auto mode.");
  if (herdrRaw.delivery !== undefined)
    throw new Error("Delivery identities are assigned by bean delivery.");
  if (herdrRaw.kinds !== undefined && JSON.stringify(herdrRaw.kinds) !== '["pi"]')
    throw new Error("The Herdr adapter supports Pi.");
  for (const raw of [paseoRaw, orcaRaw]) {
    if (raw.harness !== "dsh") continue;
    if (
      ["provider", "model", ...(raw.thinking === undefined ? [] : ["thinking"])].some(
        (key) => typeof raw[key] !== "string" || !raw[key].trim() || raw[key] !== raw[key].trim(),
      )
    )
      throw new Refused(
        "Set the exact DSH provider and model IDs and optional thinking ID in workers.yaml.",
      );
    if (raw.mode !== undefined || raw.tools !== undefined || raw.effort !== undefined)
      throw new Refused(
        "Use thinking for DSH effort. Configure tools and permissions in the harness.",
      );
  }
  const paseo =
    paseoRaw.harness === "dsh"
      ? Schema.decodeUnknownSync(PaseoDsh)({
          enabled: true,
          host: null,
          ...paseoRaw,
          backend: "paseo",
        })
      : Schema.decodeUnknownSync(Paseo)({
          enabled: true,
          host: null,
          provider: "claude",
          ...paseoRaw,
          backend: "paseo",
        });
  const herdr = Schema.decodeUnknownSync(Herdr)({
    enabled: false,
    session: "coffee-bean",
    provider: "",
    model: "",
    tools: [],
    startTimeoutMs: 30_000,
    ...herdrRaw,
    backend: "herdr",
    configRoot: herdrConfigRoot(),
  });
  if (orcaRaw.delivery !== undefined)
    throw new Error("Delivery identities are assigned by bean delivery.");
  const orca =
    orcaRaw.harness === "dsh"
      ? Schema.decodeUnknownSync(OrcaDsh)({
          enabled: false,
          ...orcaRaw,
          backend: "orca",
        })
      : Schema.decodeUnknownSync(Orca)({
          enabled: false,
          dedicated: false,
          userDataPath: "",
          statusExtension: "",
          provider: "",
          model: "",
          tools: [],
          startTimeoutMs: 30_000,
          ...orcaRaw,
          backend: "orca",
        });
  if (orca.harness === "dsh") {
    if (!isAbsolute(orca.userDataPath))
      throw new Refused("Set an absolute Orca userDataPath for DSH Chat.");
  } else if (
    orca.enabled &&
    (!orca.dedicated ||
      !isAbsolute(orca.userDataPath) ||
      !isAbsolute(orca.statusExtension) ||
      !orca.provider ||
      !orca.model)
  )
    throw new Error(
      "Orca requires dedicated: true, absolute userDataPath and statusExtension paths, and a Pi provider and model.",
    );
  if (
    !orca.harness &&
    (!Number.isSafeInteger(orca.startTimeoutMs) ||
      orca.startTimeoutMs < 1000 ||
      orca.startTimeoutMs > 60_000)
  )
    throw new Error("Specify an Orca timeout between 1000 and 60000 ms.");
  if (
    !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(herdr.session) ||
    !Number.isSafeInteger(herdr.startTimeoutMs) ||
    herdr.startTimeoutMs < 1000 ||
    herdr.startTimeoutMs > 60_000
  )
    throw new Error("Specify a valid Herdr session and timeout between 1000 and 60000 ms.");
  if (herdr.enabled && (!herdr.provider || !herdr.model))
    throw new Error("Set the Herdr Pi provider and model in workers.yaml.");
  if (paseo.host && !/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(paseo.host))
    throw new Error("Paseo jobs require the local daemon or an explicit loopback endpoint.");
  return { selected, paseo, herdr, orca } as const;
}

export type HerdrProfile = Extract<Runtime, { backend: "herdr" }>;
export type PiProfile = Extract<Runtime, { backend: "herdr" | "orca"; tools: readonly string[] }>;
export function localProfile(backend: "herdr" | "orca" = "herdr") {
  const profile = workerSettings()[backend];
  if (!profile.enabled) throw new Refused(backend + " is disabled in workers.yaml.");
  if (profile.harness === "dsh")
    throw new Refused(
      "DSH Chat supports standalone jobs only. Use Pi for reviewed local delivery.",
    );
  if (!profile.tools.includes("read") || !profile.tools.some((t) => t === "edit" || t === "write"))
    throw new Refused("Local delivery requires read and edit or write in the Pi tool allowlist.");
  return profile;
}

export function command(name: string, args: string[], cwd: string, timeout = 12_000) {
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
  return resolve(process.env.COFFEE_WORKER_ASSETS ?? import.meta.dirname);
}

export const maxPromptBytes = 12_000;

export function operationPrompt(marker: string, text: string) {
  return marker + "\n\n" + text;
}
