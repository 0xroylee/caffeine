import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { adoptedJobId, decodeRuntime, isPaseoLoopback, json, Refused } from "@caffeine/core/jobs/runtime";
import { isReadyReply } from "@caffeine/core/routes/verify/ready";
import { assignmentMessage } from "@caffeine/core/intake-task/initial-delivery";
import type { Binding, JobIdentity, PaseoProfile, RuntimeAdapter } from "@caffeine/core/jobs/runtime";

const reply = Schema.decodeUnknownSync(
  Schema.Struct({
    Id: Schema.optionalKey(Schema.Unknown),
    Archived: Schema.optionalKey(Schema.Unknown),
    ArchivedAt: Schema.optionalKey(Schema.Unknown),
    Cwd: Schema.String,
    Provider: Schema.String,
    Status: Schema.String,
    PendingPermissions: Schema.optionalKey(Schema.Unknown),
    Model: Schema.optionalKey(Schema.String),
    Thinking: Schema.optionalKey(Schema.String),
    Mode: Schema.optionalKey(Schema.String),
  }),
);
const namedAgents = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      cwd: Schema.String,
      archivedAt: Schema.Unknown,
      status: Schema.optionalKey(Schema.Unknown),
      labels: Schema.optionalKey(Schema.Unknown),
      workspaceId: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);
const messages = Schema.decodeUnknownSync(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
        messageId: Schema.optionalKey(Schema.String),
        name: Schema.optionalKey(Schema.String),
        status: Schema.optionalKey(Schema.String),
        error: Schema.optionalKey(Schema.Unknown),
        callId: Schema.optionalKey(Schema.String),
        agentMessage: Schema.optionalKey(Schema.Struct({
          event: Schema.optionalKey(Schema.String),
          text: Schema.optionalKey(Schema.String),
        })),
      }),
    ),
  }),
);
const title = (job: JobIdentity) => "caffeine/" + job.id;
const ready = (job: JobIdentity) => "READY " + job.id;
const absolute = (cwd: string) => cwd === "~" ? homedir() : cwd.startsWith("~/") ? resolve(homedir(), cwd.slice(2)) : cwd;
const workspaceLabel = (job: JobIdentity) => "caffeine.local-workspace=" + job.id;
const safeId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9]/.test(id) && !/[^A-Za-z0-9_-]/.test(id);

function needsLocalWorkspace(checkout: string) {
  const { PASEO_AGENT_ID, PASEO_WORKSPACE_ID, PASEO_AGENT_CWD } = process.env;
  return Boolean(PASEO_AGENT_ID?.trim() || PASEO_WORKSPACE_ID?.trim()) && PASEO_AGENT_CWD !== checkout;
}

function localWorkspaceArgs(job: JobIdentity) {
  if (!needsLocalWorkspace(job.checkout)) return [];
  const args = ["--new-workspace", "local"];
  const caller = process.env.PASEO_AGENT_CWD;
  if (caller && isAbsolute(caller)) {
    try {
      if (realpathSync(caller) !== job.checkout) args.push("--label", workspaceLabel(job));
    } catch {
      // Preserve placement without claiming provenance for an unknown caller checkout.
    }
  }
  return args;
}

function call(job: JobIdentity, args: string[], timeout?: number) {
  if (job.runtime.backend !== "paseo") throw new Error("Expected a Paseo job.");
  // An explicit endpoint belongs to the job. Inherited CLI targeting must agree with local scope.
  const endpoint = job.runtime.host;
  if (!endpoint && (process.env.PASEO_HOST || process.env.PASEO_HOME))
    throw new Refused("Set the local Paseo endpoint in workers.yaml for this environment.");
  return json(
    "paseo",
    [...args, ...(endpoint ? ["--host", endpoint] : []), "--json"],
    job.checkout,
    timeout,
  );
}

function modeFor(runtime: PaseoProfile) {
  if (runtime.provider === "pi") return undefined;
  return runtime.mode ?? (runtime.provider === "claude" ? (runtime.advisory ? "plan" : "auto") :
    "auto-review");
}

function inspect(job: JobIdentity, binding: Binding) {
  const info = reply(call(job, ["inspect", binding.target]));
  if (job.runtime.backend !== "paseo") throw new Error("Expected a Paseo job.");
  if (job.id === adoptedJobId(job.runtime, binding)) {
    if (info.Cwd !== job.checkout) throw new Refused("Paseo agent checkout differs from the adopted session's checkout.");
    return info;
  }
  const model = job.runtime.model;
  const mode = modeFor(job.runtime);
  if (
    info.Cwd !== job.checkout ||
    info.Provider !== job.runtime.provider ||
    (model && info.Model !== model) ||
    (job.runtime.thinking && info.Thinking !== job.runtime.thinking) ||
    (mode !== undefined && info.Mode !== mode)
  )
    throw new Refused("Paseo agent route differs from the job's pinned route.");
  return info;
}
const logOptions = { preflight: ["--tail", "100"], text: ["--filter", "text"], full: [] };

function log(job: JobIdentity, binding: Binding, view: keyof typeof logOptions = "text") {
  return messages(call(job, ["logs", binding.target, ...logOptions[view]])).items;
}
function findAgent(job: JobIdentity) {
  const role = job.runtime.backend === "paseo" && job.runtime.role;
  const hits = namedAgents(call(job, ["ls", "--global", "--all", ...(role ? ["--label", "caffeine.job=" + job.id] : [])])).filter(
    (agent) => absolute(agent.cwd) === job.checkout && (role || agent.name === title(job) || agent.name === "coffee-bean/" + job.id),
  );
  if (hits.length === 1 && hits[0]?.archivedAt == null) return hits[0];
}

function deliveryAgentAvailable(job: JobIdentity, binding: Binding) {
  if (!job.runtime.delivery) return true;
  const agent = findAgent(job);
  if (agent && agent.id !== binding.target)
    throw new Refused("Paseo agent differs from the delivery's recorded binding.");
  return !!agent;
}

export const paseoRuntime: RuntimeAdapter = {
  async adopt(target, host) {
    const job: JobIdentity = {
      id: target,
      checkout: process.cwd(),
      runtime: { backend: "paseo", enabled: true, host, provider: "claude" },
      pane: null,
    };
    const info = reply(call(job, ["inspect", target]));
    const runtime = decodeRuntime({
      ...job.runtime,
      provider: info.Provider,
      ...(info.Model ? { model: info.Model } : {}),
      ...(info.Thinking ? { thinking: info.Thinking } : {}),
      ...(info.Mode ? { mode: info.Mode } : {}),
    });
    return {
      checkout: info.Cwd,
      runtime,
      binding: { target, session: null, generation: null, endpoint: null },
    };
  },
  async launch(job) {
    if (job.runtime.backend !== "paseo") throw new Error("Expected a Paseo job.");
    const { model, thinking, provider } = job.runtime;
    const mode = modeFor(job.runtime);
    call(job, [
      "run",
      "--cwd",
      job.checkout,
      ...localWorkspaceArgs(job),
      "--title",
      title(job),
      "--provider",
      provider,
      ...(model ? ["--model", model] : []),
      ...(thinking ? ["--thinking", thinking] : []),
      ...(mode === undefined ? [] : ["--mode", mode]),
      ...(job.runtime.role ? ["--label", "caffeine.job=" + job.id, "--label", "caffeine.role=" + job.runtime.role] : []),
      "--no-wait",
      `Reply only ${ready(job)}. Use no tools and wait for the next message.`,
    ]);
  },
  async find(job) {
    const agent = findAgent(job);
    if (!agent) return null;
    const binding = {
      target: agent.id, session: null, generation: null, endpoint: null,
      ...(safeId(agent.workspaceId) ? { workspaceId: agent.workspaceId } : {}),
    };
    inspect(job, binding);
    if (
      !log(job, binding, "preflight").some(
        (entry) => entry.type === "assistant_message" && isReadyReply(entry.text, job.id),
      )
    )
      return null;
    return binding;
  },
  async observe(job, binding) {
    if (!deliveryAgentAvailable(job, binding))
      return { status: "unavailable", at: new Date().toISOString(), send: false };
    const { Status: status, PendingPermissions: pending } = inspect(job, binding);
    const waiting = Array.isArray(pending) ? pending.length > 0 : !!pending;
    return {
      status,
      at: new Date().toISOString(),
      send: status === "idle" && !waiting,
      ...(waiting ? { waiting: "permission" } : {}),
    };
  },
  async submit(job, binding, prompt) {
    if (!deliveryAgentAvailable(job, binding)) throw new Refused("The Paseo delivery agent is unavailable.");
    if (inspect(job, binding).Status !== "idle") throw new Refused("Paseo worker is busy.");
    const directory = mkdtempSync(join(tmpdir(), "caffeine-job-"));
    try {
      const file = join(directory, "prompt.txt");
      writeFileSync(file, prompt, { mode: 0o600 });
      call(job, [
        "send",
        binding.target,
        "--behavior",
        "queue",
        "--no-wait",
        "--prompt-file",
        file,
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  async receipt(job, binding, prompt) {
    // Paseo can remove trailing whitespace from --prompt-file. Keep the unique
    // operation marker and message body exact and reject ambiguous matches.
    const sent = prompt.trimEnd();
    const matchesPrompt = (input: ReturnType<typeof assignmentMessage>) => input?.text === prompt || input?.text === sent;
    let entries = log(job, binding);
    let inputs = entries.map(assignmentMessage);
    let matches = inputs.filter(matchesPrompt);
    // The text view omits agent_message calls. Read tool output only on a miss.
    if (matches.length === 0) {
      entries = log(job, binding, "full");
      inputs = entries.map(assignmentMessage);
      matches = inputs.filter(matchesPrompt);
    }
    const input = matches[0];
    if (matches.length !== 1 || !input?.messageId) return null;
    const afterInput = inputs.indexOf(input) + 1;
    const after = entries.slice(afterInput);
    const interrupted = inputs.slice(afterInput).some((item) => item !== undefined);
    const output = after.findLast((entry) => entry.type === "assistant_message" && entry.messageId);
    return {
      input: input.messageId,
      output:
        !interrupted && inspect(job, binding).Status === "idle"
          ? (output?.messageId ?? null)
          : null,
    };
  },
};

const workspaces = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({
  workspaceId: Schema.String,
  cwd: Schema.String,
  isolation: Schema.Literals(["local", "worktree"]),
  archivedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
})));
const terminals = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  cwd: Schema.String,
  name: Schema.String,
})));
const workspaceId = (id: unknown): id is string =>
  typeof id === "string" && /^wks_[a-f0-9]{16}$/.test(id);
const archiveTime = (at: unknown): at is string =>
  typeof at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(at) &&
  new Date(at).toJSON()?.slice(0, 19) === at.slice(0, 19);

export function paseoWorkspaceArchiveCommand(job: JobIdentity, binding: Binding) {
  const { runtime } = job;
  if (runtime.backend !== "paseo" || runtime.delivery || runtime.advisory || !/^j-[a-f0-9]{32}$/.test(job.id) ||
      !safeId(binding.target) || !workspaceId(binding.workspaceId)) return;
  const host = runtime.host;
  if (host !== null) {
    const port = Number(host.split(":")[1]);
    if (!isPaseoLoopback(host) || port < 1 || port > 65535) return;
  }

  const checkout = job.checkout;
  if (realpathSync(checkout) !== checkout) return;
  const identity = statSync(checkout, { bigint: true });
  if (!identity.isDirectory()) return;
  const sameCheckout = (entry: typeof identity) => entry.dev === identity.dev && entry.ino === identity.ino;

  const launchLabels = (row: ReturnType<typeof namedAgents>[number]) => row.labels as Record<string, unknown> | undefined;
  const isOwner = (row: ReturnType<typeof namedAgents>[number]) => {
    const labels = launchLabels(row);
    return row.id === binding.target && row.workspaceId === binding.workspaceId &&
      absolute(row.cwd) === checkout && row.status === "closed" &&
      labels?.["caffeine.local-workspace"] === job.id &&
      (runtime.role === undefined
        ? !Object.hasOwn(labels, "caffeine.job") && !Object.hasOwn(labels, "caffeine.role")
        : safeId(runtime.role) && labels["caffeine.job"] === job.id && labels["caffeine.role"] === runtime.role);
  };
  const scope = ["ls", "--global", "--all"];
  const labelled = namedAgents(call(job, [...scope, "--label", workspaceLabel(job)]));
  const agent = labelled[0];
  if (labelled.length !== 1 || !agent || !isOwner(agent) || !archiveTime(agent.archivedAt)) return;
  const info = inspect(job, binding);
  if (info.Id !== binding.target || info.Archived !== true ||
      info.ArchivedAt !== agent.archivedAt || info.Status !== "closed") return;

  const inventory = namedAgents(call(job, scope));
  if (inventory.some(row => !safeId(row.id) || !workspaceId(row.workspaceId))) return;
  const members = inventory.filter(row => {
    const labels = launchLabels(row);
    return row.workspaceId === binding.workspaceId || row.id === binding.target ||
      labels?.["caffeine.local-workspace"] === job.id || labels?.["caffeine.job"] === job.id;
  });
  if (members.length !== 1 || !members[0] || !isOwner(members[0]) ||
      members[0].archivedAt !== agent.archivedAt) return;

  const result = call(job, ["workspace", "ls", "--background"]);
  const list = workspaces(Array.isArray(result) ? result : (result as { workspaces?: unknown })?.workspaces);
  if (list.some(row => !workspaceId(row.workspaceId) || !isAbsolute(row.cwd) ||
      (row.cwd === checkout && row.archivedAt != null && !archiveTime(row.archivedAt)))) return;
  const matches = list.filter(row => row.workspaceId === binding.workspaceId);
  const workspace = matches[0];
  if (matches.length !== 1 || !workspace ||
      workspace.cwd !== checkout || workspace.isolation !== "local" || workspace.archivedAt != null) return;
  for (const row of list) {
    if (row === workspace || row.isolation !== "local" || archiveTime(row.archivedAt)) continue;
    try {
      const entry = statSync(row.cwd, { bigint: true });
      if (!entry.isDirectory() || sameCheckout(entry)) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
    }
  }
  if (terminals(call(job, ["terminal", "ls", "--all"]))
    .some(row => !workspaceId(row.workspaceId) || row.workspaceId === binding.workspaceId)) return;
  if (realpathSync(checkout) !== checkout || !sameCheckout(statSync(checkout, { bigint: true }))) return;
  return ["paseo", "workspace", "archive", binding.workspaceId, ...(host ? ["--host", "'" + host + "'"] : [])].join(" ");
}

export function paseoAdvisoryReply(job: JobIdentity, binding: Binding, messageId: string) {
  if (job.runtime.backend !== "paseo" || !job.runtime.advisory) throw new Refused("Expected a pinned Paseo advisory.");
  return paseoReply(job, binding, messageId);
}

export function paseoReply(job: JobIdentity, binding: Binding, messageId: string) {
  inspect(job, binding);
  const replies = log(job, binding).filter(item => item.type === "assistant_message" && item.messageId === messageId);
  if (replies.length !== 1 || !replies[0]?.text?.trim()) throw new Refused(
    job.runtime.backend === "paseo" && job.runtime.advisory
      ? "Missing the verified Paseo advisory reply." : "Missing the verified Paseo reply.",
  );
  return replies[0].text;
}

export const paseoManifest = {
  id: "paseo",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["runtime"],
} as const satisfies PluginManifest;

export const paseoPlugin = {
  manifest: paseoManifest,
  implementations: { runtime: paseoRuntime },
} satisfies Plugin<typeof paseoManifest>;
