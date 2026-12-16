import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { thinkingOptions } from "../routes/catalog.ts";
import { dshModel, json, ready, readyPrompt, Refused, verifyDsh, type Dsh } from "./runtime.ts";
import type { Binding, JobIdentity, RuntimeAdapter } from "./runtime.ts";

const reply = Schema.decodeUnknownSync(
  Schema.Struct({
    Cwd: Schema.String,
    Id: Schema.optionalKey(Schema.String),
    Archived: Schema.optionalKey(Schema.Boolean),
    Provider: Schema.String,
    Status: Schema.String,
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
    agentId: Schema.optionalKey(Schema.String),
    items: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
        messageId: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
const title = (job: JobIdentity) => "coffee-bean/" + job.id;
const dshProvider = "deepseek-harness";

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

function checkDshCatalog(job: JobIdentity, route: Dsh) {
  let models;
  try {
    const response = call(job, ["provider", "models", dshProvider, "--thinking"], 30_000);
    models = Array.isArray(response) ? response : (response as { models: unknown }).models;
    if (!Array.isArray(models)) throw new Error();
  } catch {
    throw new Refused(
      "Check the local Paseo daemon, geoqiao/deepseek-harness plugin and dsh installation with paseo provider diagnostic deepseek-harness.",
    );
  }
  const matches = models.filter((entry) => entry?.id === dshModel(route));
  if (matches.length !== 1)
    throw new Refused(
      "DSH model missing or ambiguous. Check paseo provider models deepseek-harness --thinking --json.",
    );
  if (route.thinking) {
    try {
      if (thinkingOptions(matches[0]).some((v) => (v?.id ?? v) === route.thinking)) return;
    } catch {
      throw new Refused("Cannot read the DSH thinking choices from Paseo.");
    }
    throw new Refused("Unsupported DSH thinking ID. Choose a listed effort or omit thinking.");
  }
}

function inspect(job: JobIdentity, binding: Binding) {
  const info = reply(call(job, ["inspect", binding.target]));
  if (job.runtime.backend !== "paseo") throw new Error("Expected a Paseo job.");
  const route = job.runtime;
  if (route.harness === "dsh") {
    if (
      info.Id !== binding.target ||
      info.Archived !== false ||
      info.Cwd !== job.checkout ||
      info.Provider !== dshProvider
    )
      throw new Refused("Paseo DSH agent identity or checkout differs from the pinned job.");
    verifyDsh(route, info.Model, info.Thinking);
    return info;
  }
  const model = route.model;
  if (
    info.Cwd !== job.checkout ||
    info.Provider !== route.provider ||
    (model && info.Model !== model) ||
    (route.thinking && info.Thinking !== route.thinking) ||
    (route.provider === "claude" && info.Mode !== "auto")
  )
    throw new Refused("Paseo agent route differs from the job's pinned route.");
  return info;
}
function log(job: JobIdentity, binding: Binding, preflight = false) {
  // Paseo paginates the full timeline when --tail is omitted. Filter bulky tool output.
  const page = messages(
    call(job, ["logs", binding.target, ...(preflight ? ["--tail", "100"] : ["--filter", "text"])]),
  );
  if (job.runtime.harness === "dsh" && page.agentId !== binding.target)
    throw new Refused("Paseo returned another agent's timeline.");
  return page.items;
}
function readyId(job: JobIdentity, binding: Binding) {
  const matches = log(job, binding).filter(
    (entry) => entry.type === "assistant_message" && entry.text?.trim() === ready(job),
  );
  return matches.length === 1 ? matches[0]?.messageId : undefined;
}
function checkConversation(job: JobIdentity, binding: Binding) {
  if (
    job.runtime.harness === "dsh" &&
    (!binding.session || readyId(job, binding) !== binding.session)
  )
    throw new Refused("The original Paseo DSH conversation cannot be verified.");
  return inspect(job, binding);
}

export const paseoRuntime: RuntimeAdapter = {
  async launch(job) {
    if (job.runtime.backend !== "paseo") throw new Error("Expected a Paseo job.");
    const route = job.runtime;
    if (route.harness === "dsh") checkDshCatalog(job, route);
    const { thinking } = route;
    const provider = route.harness === "dsh" ? dshProvider : route.provider;
    const model = route.harness === "dsh" ? dshModel(route) : route.model;
    call(job, [
      "run",
      "--cwd",
      job.checkout,
      "--title",
      title(job),
      "--provider",
      provider,
      ...(model ? ["--model", model] : []),
      ...(thinking ? ["--thinking", thinking] : []),
      ...(provider === "claude" ? ["--mode", "auto"] : []),
      "--no-wait",
      readyPrompt(job),
    ]);
  },
  async find(job) {
    const hits = namedAgents(call(job, ["ls", "--global", "--all"])).filter(
      (agent) =>
        agent.name === title(job) &&
        (agent.cwd === job.checkout ||
          (agent.cwd.startsWith("~/") && join(homedir(), agent.cwd.slice(2)) === job.checkout)),
    );
    if (hits.length !== 1 || !hits[0] || hits[0].archivedAt != null) return null;
    const binding: Binding = {
      target: hits[0].id,
      session: null,
      generation: null,
      endpoint: null,
    };
    if (job.runtime.harness === "dsh") {
      const id = readyId(job, binding);
      if (!id) return null;
      binding.session = id;
      inspect(job, binding);
      return binding;
    }
    inspect(job, binding);
    if (
      !log(job, binding, true).some(
        (entry) => entry.type === "assistant_message" && entry.text?.trim() === ready(job),
      )
    )
      return null;
    return binding;
  },
  async observe(job, binding) {
    const status = checkConversation(job, binding).Status;
    return { status, at: new Date().toISOString(), send: status === "idle" };
  },
  async submit(job, binding, prompt) {
    if (checkConversation(job, binding).Status !== "idle")
      throw new Refused("Paseo worker is busy.");
    const directory = mkdtempSync(join(tmpdir(), "coffee-job-"));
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
    const entries = log(job, binding);
    // Paseo can remove trailing whitespace from --prompt-file. Keep the unique
    // operation marker and message body exact and reject ambiguous matches.
    const sent = prompt.trimEnd();
    const matches = entries.filter(
      (entry) => entry.type === "user_message" && (entry.text === prompt || entry.text === sent),
    );
    const input = matches[0];
    if (matches.length !== 1 || !input?.messageId) return null;
    const after = entries.slice(entries.indexOf(input) + 1);
    const interrupted = after.some((entry) => entry.type === "user_message");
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
