import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Schema from "effect/Schema";
import { checkOrcaProfile } from "./orca-runtime.ts";
import { dshModel, json, ready, readyPrompt, Refused, verifyDsh } from "./runtime.ts";
import type { Binding, RuntimeAdapter } from "./runtime.ts";
import type { SavedJob } from "./store.ts";

const inventory = Schema.decodeUnknownSync(
  Schema.Struct({
    truncated: Schema.Literal(false),
    hostScope: Schema.Struct({
      hostIds: Schema.Array(Schema.String),
      omittedHostIds: Schema.Array(Schema.String),
    }),
    agents: Schema.Array(
      Schema.Struct({
        orcaSessionId: Schema.NullOr(Schema.String),
        kind: Schema.String,
        agent: Schema.NullOr(Schema.String),
        state: Schema.String,
        worktreeId: Schema.String,
        hostId: Schema.optionalKey(Schema.String),
        paneKey: Schema.String,
        lastAssistantMessage: Schema.NullOr(Schema.String),
      }),
    ),
  }),
);
type Row = ReturnType<typeof inventory>["agents"][number];

const history = Schema.decodeUnknownSync(
  Schema.Struct({
    orcaSessionId: Schema.String,
    kind: Schema.Literal("chat"),
    source: Schema.Literal("chat"),
    agent: Schema.Literal("dsh"),
    state: Schema.optionalKey(Schema.String),
    entries: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        role: Schema.optionalKey(Schema.String),
        text: Schema.optionalKey(Schema.String),
        shortened: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  }),
);

const catalog = Schema.decodeUnknownSync(
  Schema.Struct({
    agent: Schema.Literal("dsh"),
    models: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        efforts: Schema.Array(Schema.Struct({ value: Schema.String })),
      }),
    ),
  }),
);

function settings(job: SavedJob) {
  const route = job.runtime;
  if (route.backend !== "orca" || route.harness !== "dsh")
    throw new Refused("Expected an Orca DSH job.");
  checkOrcaProfile(route);
  return route;
}

function agent(job: SavedJob, ...args: string[]) {
  settings(job);
  const reply = json(
    "orca",
    ["agent", ...args, "--json"],
    job.checkout,
    args[0] === "models" ? 30_000 : undefined,
  ) as { result: unknown };
  return reply.result;
}

const worktree = (job: SavedJob) => ["--worktree", "path:" + job.checkout];
const address = (id: string) => "orca_session_id:" + id;
function list(job: SavedJob) {
  try {
    const { agents, hostScope } = inventory(agent(job, "list", ...worktree(job)));
    if (
      hostScope.hostIds.length !== 1 ||
      hostScope.hostIds[0] !== "local" ||
      hostScope.omittedHostIds.length
    )
      throw new Error();
    return agents;
  } catch (cause) {
    if (cause instanceof Refused) throw cause;
    throw new Refused(
      "Cannot verify local Orca chats. Check the dedicated profile, registered checkout and orca agent list --json.",
    );
  }
}

// Chat list/read don't expose model choices. Inspect only the route and identity
// fields of the same local Chat record. A /clear can keep Orca's public ID.
function identify(job: SavedJob, row: Row): Binding {
  const route = settings(job);
  const id = row.orcaSessionId;
  if (
    !id ||
    row.hostId !== "local" ||
    row.agent !== "dsh" ||
    row.kind !== "chat" ||
    !row.paneKey.startsWith("structured-agent-session-" + id + ":")
  )
    throw new Refused("The original Orca DSH Chat was replaced or is not local.");
  let record;
  try {
    const db = new DatabaseSync(join(route.userDataPath, "agent-session-domain.db"), {
      readOnly: true,
    });
    try {
      record = db
        .prepare(`SELECT json_extract(record_json,'$.sessionId') AS id,
        json_extract(record_json,'$.location.executionHostId') AS host,
        json_extract(record_json,'$.location.workspaceId') AS workspace,
        json_extract(record_json,'$.launchDirectory') AS cwd,
        json_extract(record_json,'$.provider') AS provider,
        json_extract(record_json,'$.options.model') AS model,
        json_extract(record_json,'$.options.effort') AS effort,
        json_extract(record_json,'$.providerHandleChain[#-1].handle.nativeId') AS native
        FROM agent_session_records WHERE session_id=?`)
        .get(id);
    } finally {
      db.close();
    }
  } catch {
    throw new Refused(
      "Cannot read Orca Chat route evidence. Check the profile's agent-session-domain.db and Orca version.",
    );
  }
  if (
    record?.id !== id ||
    record.host !== "local" ||
    record.workspace !== row.worktreeId ||
    record.provider !== "dsh" ||
    typeof record.native !== "string" ||
    !record.native ||
    (record.cwd !== job.checkout &&
      !(record.cwd === null && row.worktreeId.endsWith("::" + job.checkout)))
  )
    throw new Refused("Orca Chat has no matching local DSH session and checkout evidence.");
  verifyDsh(route, record.model, record.effort);
  return { target: address(id), session: record.native, generation: row.paneKey, endpoint: null };
}

function read(job: SavedJob, target: string) {
  const page = history(agent(job, "read", target, "--limit", "100"));
  if (address(page.orcaSessionId) !== target)
    throw new Refused("Orca returned another conversation's history.");
  return page;
}

function current(job: SavedJob, binding: Binding) {
  const rows = list(job).filter(
    (row) => row.orcaSessionId && address(row.orcaSessionId) === binding.target,
  );
  if (rows.length !== 1 || !rows[0])
    throw new Refused("Missing or ambiguous Orca Chat. Reopen the original conversation.");
  const actual = identify(job, rows[0]);
  if (actual.session !== binding.session || actual.generation !== binding.generation)
    throw new Refused("Orca DSH session changed. Restore the pinned conversation.");
  return rows[0];
}

const settled = (state: string) => state === "done" || state === "waiting";
export const orcaChat: RuntimeAdapter = {
  async launch(job) {
    const route = settings(job);
    list(job);
    let models;
    try {
      models = catalog(agent(job, "models", "--agent", "dsh", ...worktree(job))).models;
    } catch {
      throw new Refused(
        "Check DSH installation, sign-in and Orca Chat support with orca agent models --agent dsh --json.",
      );
    }
    const matches = models.filter((entry) => entry.id === dshModel(route));
    if (
      matches.length !== 1 ||
      (route.thinking && !matches[0]?.efforts.some((e) => e.value === route.thinking))
    )
      throw new Refused(
        "Choose a listed model and optional effort from orca agent models --agent dsh --json.",
      );
    const result = agent(
      job,
      "launch",
      "--agent",
      "dsh",
      "--surface",
      "chat",
      ...worktree(job),
      "--model",
      dshModel(route),
      ...(route.thinking ? ["--effort", route.thinking] : []),
      "--prompt",
      readyPrompt(job),
    ) as { outcome?: { kind: string } };
    if (result?.outcome?.kind === "terminal")
      throw new Refused(
        "Orca opened a terminal. Enable DSH Chat in a version supporting --surface chat.",
      );
  },
  async find(job) {
    const agents = list(job);
    const hits = agents.filter((row) => row.lastAssistantMessage?.trim() === ready(job));
    const row = hits[0];
    if (!row) return null;
    if (
      hits.length !== 1 ||
      agents.filter((a) => a.orcaSessionId === row.orcaSessionId).length !== 1
    )
      throw new Refused("Ambiguous Orca DSH launch. Inspect the dedicated profile.");
    const binding = identify(job, row);
    const page = read(job, binding.target);
    const messages = page.entries.filter((e) => e.kind === "message");
    if (
      messages.length !== 2 ||
      messages[0]?.role !== "user" ||
      messages[0].text !== readyPrompt(job) ||
      messages[1]?.role !== "assistant" ||
      messages[1].text?.trim() !== ready(job)
    )
      return null;
    return binding;
  },
  async observe(job, binding) {
    const row = current(job, binding);
    return { status: row.state, at: new Date().toISOString(), send: settled(row.state) };
  },
  async submit(job, binding, prompt) {
    if (!settled(current(job, binding).state)) throw new Refused("Orca Chat is busy.");
    const result = agent(job, "send", binding.target, prompt) as {
      status: string;
      receipt?: {
        kind: string;
        requestId: string;
        orcaSessionId: string;
        chat: { sessionId: string };
      };
    };
    const receipt = result?.receipt;
    if (
      result.status !== "accepted" ||
      receipt?.kind !== "chat" ||
      !receipt.requestId ||
      address(receipt.orcaSessionId) !== binding.target ||
      receipt.chat.sessionId !== receipt.orcaSessionId
    )
      throw new Error("Unconfirmed Orca send.");
    return { input: receipt.requestId, output: null };
  },
  async receipt(job, binding, prompt, input) {
    current(job, binding);
    const marker = prompt.split("\n")[0]!;
    if (input && input !== marker) {
      const wait = agent(job, "wait", input, "--timeout", "1") as {
        requestId: string;
        orcaSessionId?: string;
        status: string;
        turn: string;
        outcome: string;
      };
      if (
        wait.requestId !== input ||
        !wait.orcaSessionId ||
        address(wait.orcaSessionId) !== binding.target ||
        wait.status !== "done" ||
        wait.turn !== "own" ||
        wait.outcome !== "success"
      )
        return null;
      return { input, output: input };
    }
    // If the CLI lost its admission receipt, match the exact marked turn.
    // Never retry a send without the original request ID.
    const page = read(job, binding.target);
    const matches = page.entries.filter(
      (e) =>
        e.kind === "message" &&
        e.role === "user" &&
        !e.shortened &&
        (e.text === prompt || e.text === prompt.trimEnd()),
    );
    if (matches.length !== 1 || !matches[0] || page.state !== "done") return null;
    const after = page.entries.slice(page.entries.indexOf(matches[0]) + 1);
    if (
      after.some((e) => e.kind === "error" || e.role === "user") ||
      !after.some((e) => e.kind === "message" && e.role === "assistant" && e.text?.trim())
    )
      return null;
    return { input: marker, output: marker };
  },
};
