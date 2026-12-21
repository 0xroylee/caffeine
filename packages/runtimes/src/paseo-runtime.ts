import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { adoptedJobId, decodeRuntime, json, Refused } from "@caffeine/core/jobs/runtime";
import { isReadyReply } from "@caffeine/core/routes/verify/ready";
import { assignmentMessage } from "@caffeine/core/intake-task/initial-delivery";
import type { Binding, JobIdentity, PaseoProfile, RuntimeAdapter } from "@caffeine/core/jobs/runtime";

const reply = Schema.decodeUnknownSync(
  Schema.Struct({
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
const absolute = (cwd: string) => cwd.startsWith("~/") ? resolve(homedir(), cwd.slice(2)) : cwd;

function needsLocalWorkspace(checkout: string) {
  const { PASEO_AGENT_ID, PASEO_WORKSPACE_ID, PASEO_AGENT_CWD } = process.env;
  return Boolean(PASEO_AGENT_ID?.trim() || PASEO_WORKSPACE_ID?.trim()) && PASEO_AGENT_CWD !== checkout;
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
      ...(needsLocalWorkspace(job.checkout) ? ["--new-workspace", "local"] : []),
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
    const binding = { target: agent.id, session: null, generation: null, endpoint: null };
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
