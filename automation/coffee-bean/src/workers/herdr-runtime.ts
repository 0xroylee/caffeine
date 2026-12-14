import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as Schema from "effect/Schema";
import {
  command,
  operationPrompt,
  herdrConfigRoot,
  json,
  Refused,
  workerAssets,
} from "./runtime.ts";
import type { Binding, RuntimeAdapter } from "./runtime.ts";
import type { Operation, SavedJob } from "./store.ts";

const agent = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  pane_id: Schema.String,
  cwd: Schema.String,
  agent_status: Schema.String,
  agent_session: Schema.optionalKey(
    Schema.Struct({
      agent: Schema.String,
      kind: Schema.String,
      source: Schema.String,
      value: Schema.String,
    }),
  ),
});
const agents = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({ agents: Schema.Array(agent) }),
  }),
);
const paneInfo = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({
      pane: Schema.Struct({ cwd: Schema.String, foreground_cwd: Schema.String }),
    }),
  }),
);
const identify = Schema.decodeUnknownSync(
  Schema.Struct({
    session: Schema.String,
    generation: Schema.String,
    ready: Schema.Boolean,
    verified: Schema.optionalKey(Schema.Boolean),
  }),
);
const locator = Schema.decodeUnknownSync(
  Schema.Struct({
    session: Schema.String,
    generation: Schema.String,
    endpoint: Schema.String,
  }),
);
const response = Schema.decodeUnknownSync(
  Schema.Struct({
    refused: Schema.optionalKey(Schema.String),
    submitted: Schema.optionalKey(Schema.Boolean),
    session: Schema.optionalKey(Schema.String),
    generation: Schema.optionalKey(Schema.String),
  }),
);
const event = Schema.decodeUnknownSync(
  Schema.Struct({
    type: Schema.String,
    id: Schema.optionalKey(Schema.String),
    parentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(
      Schema.Struct({
        role: Schema.String,
        content: Schema.Union([
          Schema.String,
          Schema.Array(
            Schema.Struct({
              type: Schema.String,
              text: Schema.optionalKey(Schema.String),
              name: Schema.optionalKey(Schema.String),
              id: Schema.optionalKey(Schema.String),
              arguments: Schema.optionalKey(Schema.Unknown),
            }),
          ),
        ]),
        toolCallId: Schema.optionalKey(Schema.String),
        toolName: Schema.optionalKey(Schema.String),
        isError: Schema.optionalKey(Schema.Boolean),
        usage: Schema.optionalKey(Schema.Unknown),
        stopReason: Schema.optionalKey(Schema.String),
        provider: Schema.optionalKey(Schema.String),
        model: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
const name = (job: SavedJob) => "cb-" + job.id.slice(2, 26);
class SocketOffline extends Refused {}

function settings(job: SavedJob) {
  if (
    job.runtime.backend !== "herdr" ||
    !job.pane ||
    !job.socket ||
    !job.sessionFile ||
    !job.launchToken
  )
    throw new Error("Incomplete Herdr job binding.");
  if (process.env.HERDR_SOCKET_PATH || process.env.HERDR_CLIENT_SOCKET_PATH)
    throw new Refused("Run local job commands outside a Herdr pane.");
  if (job.runtime.configRoot !== herdrConfigRoot())
    throw new Refused("Use the Herdr config directory pinned for this job.");
  return {
    runtime: job.runtime,
    pane: job.pane,
    socket: job.socket,
    session: job.sessionFile,
    token: job.launchToken,
  };
}

function call(job: SavedJob, args: string[], timeout?: number) {
  return json(
    "herdr",
    ["--session", settings(job).runtime.session, ...args],
    job.checkout,
    timeout,
  );
}
function findAgent(job: SavedJob) {
  const { pane, session } = settings(job);
  const rows = agents(call(job, ["agent", "list"])).result.agents;
  const matches = rows.filter((item) => item.agent_session?.value === session);
  const match = matches[0];
  return matches.length === 1 &&
    match?.name === name(job) &&
    match.pane_id === pane &&
    match.cwd === job.checkout &&
    match.agent_session?.source === "herdr:pi" &&
    match.agent_session.kind === "path" &&
    match.agent_session.agent === "pi"
    ? match
    : null;
}

function socketRequest(
  job: SavedJob,
  endpoint: string,
  request: Record<string, unknown>,
): Promise<unknown> {
  const { socket, token } = settings(job);
  if (dirname(endpoint) !== dirname(socket))
    throw new Refused("Pi socket is outside the private directory.");
  const directory = lstatSync(dirname(socket));
  if (!existsSync(endpoint))
    throw new SocketOffline("The bound Pi process is no longer available.");
  const file = lstatSync(endpoint);
  const uid = process.getuid?.();
  if (
    !directory.isDirectory() ||
    !file.isSocket() ||
    directory.uid !== uid ||
    file.uid !== uid ||
    directory.mode & 0o077 ||
    file.mode & 0o077
  )
    throw new Refused("Pi socket ownership or permissions differ from the job binding.");
  return new Promise((resolve, reject) => {
    const connection = createConnection(endpoint);
    let data = "";
    let sent = false;
    connection.setEncoding("utf8");
    connection.setTimeout(3000, () => connection.destroy(new Error("Pi socket timeout.")));
    connection.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        !sent && (error.code === "ENOENT" || error.code === "ECONNREFUSED")
          ? new SocketOffline("The bound Pi process is no longer available.")
          : error,
      ),
    );
    connection.on("connect", () => {
      sent = true;
      const { runtime } = settings(job);
      const profile = runtime.delivery
        ? {
            provider: runtime.provider,
            model: runtime.model,
            tools: runtime.tools,
            role: runtime.delivery.role,
            run: runtime.delivery.run,
          }
        : undefined;
      connection.write(JSON.stringify({ ...request, token, profile }) + "\n");
    });
    connection.on("data", (chunk: string) => {
      data += chunk;
      if (data.length > 4096) connection.destroy(new Error("Invalid Pi socket response."));
    });
    connection.on("end", () => {
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
    connection.on("close", () => reject(new Error("Pi socket closed before replying.")));
  });
}

async function current(job: SavedJob) {
  const match = findAgent(job);
  if (!match) return null;
  const manifest = settings(job).socket;
  if (!existsSync(manifest)) return null;
  const file = lstatSync(manifest);
  if (!file.isFile() || file.uid !== process.getuid?.() || file.mode & 0o077)
    throw new Refused("Pi socket locator must be private to this user.");
  const discovered = locator(JSON.parse(readFileSync(manifest, "utf8")));
  if (!existsSync(discovered.endpoint)) return null;
  try {
    const data = await socketRequest(job, discovered.endpoint, { kind: "identify" });
    const failure = response(data).refused;
    if (failure) throw new Refused(failure);
    const result = identify(data);
    if (settings(job).runtime.delivery && !result.verified)
      throw new Refused("The Pi extension did not verify the delivery profile.");
    if (result.session !== discovered.session || result.generation !== discovered.generation)
      throw new Refused("Pi socket identity differs from the locator.");
    return {
      binding: { target: match.pane_id, ...discovered },
      ready: result.ready,
      state: match.agent_status,
    };
  } catch (cause) {
    if (cause instanceof SocketOffline) return null;
    throw cause;
  }
}

function verifySavedSession(job: SavedJob, path: string) {
  if (!job.binding) return;
  if (!existsSync(path)) throw new Refused("The saved Pi session file is missing.");
  const file = openSync(path, "r");
  try {
    const header = Buffer.alloc(8192);
    const length = readSync(file, header);
    const first = header.toString("utf8", 0, length).split("\n")[0];
    let saved;
    try {
      saved = first && event(JSON.parse(first));
    } catch {
      throw new Refused("The saved Pi session header needs review.");
    }
    if (!saved || saved.type !== "session" || saved.id !== job.binding.session)
      throw new Refused("The saved Pi session file does not match the original worker.");
  } finally {
    closeSync(file);
  }
}

export const herdrRuntime: RuntimeAdapter = {
  async launch(job) {
    const { runtime, pane, socket, session, token } = settings(job);
    verifySavedSession(job, session);
    if (
      command("herdr", ["--version"], job.checkout).trim() !== "herdr 0.9.0" ||
      !["1.7.0", ...(runtime.delivery ? ["1.10.0"] : [])].includes(
        command("pi", ["--version"], job.checkout).trim(),
      )
    )
      throw new Refused(
        runtime.delivery
          ? "Local delivery requires Herdr 0.9.0 and Pi 1.7.0 or 1.10.0."
          : "Herdr jobs require Herdr 0.9.0 and Pi 1.7.0.",
      );
    const running = agents(call(job, ["agent", "list"])).result.agents;
    if (running.some((item) => item.agent_session?.value === session))
      throw new Refused(
        "Pi already occupies the saved session. Exit the unmanaged restored worker in Herdr before resuming.",
      );
    if (running.some((item) => item.pane_id === pane))
      throw new Refused("The recorded Herdr pane already contains another worker.");
    const view = paneInfo(call(job, ["pane", "get", pane])).result.pane;
    if (view.cwd !== job.checkout || view.foreground_cwd !== job.checkout)
      throw new Refused("Herdr pane checkout does not match the requested checkout.");
    const extension = join(workerAssets(), "herdr-submit.ts");
    if (!existsSync(extension)) throw new Refused("The Coffee Bean Pi extension is missing.");
    const integration = join(
      process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"),
      "extensions/herdr-agent-state.ts",
    );
    if (!existsSync(integration))
      throw new Refused("Install Herdr's bundled Pi integration first.");
    call(
      job,
      [
        "agent",
        "start",
        name(job),
        "--kind",
        "pi",
        "--pane",
        pane,
        "--timeout",
        String(runtime.startTimeoutMs),
        "--",
        "--provider",
        runtime.provider,
        "--model",
        runtime.model,
        ...(runtime.delivery
          ? ["--no-context-files", "--no-prompt-templates", "--thinking", "off"]
          : []),
        "--no-mcp",
        "--no-extensions",
        "--no-skills",
        ...(runtime.tools.length ? ["--tools", runtime.tools.join(",")] : ["--no-tools"]),
        "--session",
        session,
        "-e",
        integration,
        "-e",
        extension,
        "--coffee-worker-socket",
        socket,
        "--coffee-worker-token",
        token,
        "--coffee-worker-session",
        session,
      ],
      runtime.startTimeoutMs + 2000,
    );
  },
  async find(job) {
    return (await current(job))?.binding ?? null;
  },
  async observe(job, binding) {
    const observed = await current(job);
    const agrees = observed?.binding.session === binding.session;
    const matches = agrees && observed?.binding.generation === binding.generation;
    const status = observed?.state ?? "unavailable";
    const settled = status === "idle" || status === "done";
    return {
      status: matches
        ? settled && !observed?.ready
          ? "working"
          : status
        : agrees
          ? "needs resume"
          : "unavailable",
      at: new Date().toISOString(),
      send: matches && settled && observed?.ready === true,
    };
  },
  async submit(job, binding, prompt) {
    if (!findAgent(job))
      throw new Refused("Original Herdr Pi session is unavailable or ambiguous.");
    if (!binding.endpoint) throw new Refused("Pi socket binding is missing.");
    const result = response(
      await socketRequest(job, binding.endpoint, { kind: "submit", ...binding, text: prompt }),
    );
    if (result.refused) throw new Refused(result.refused);
    if (!result.submitted) throw new Error("Pi submission has no receipt.");
  },
  async receipt(job, binding, prompt) {
    const entries = transcript(job, binding);
    if (!entries) return null;
    const users = entries.filter(({ message }) => {
      if (message?.role !== "user") return false;
      const content = message.content;
      return (
        (typeof content === "string"
          ? content
          : content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("")) === prompt
      );
    });
    const input = users[0];
    if (users.length !== 1 || !input?.id) return null;
    const branch = new Set([input.id]);
    let output: string | null = null;
    for (const entry of entries.slice(entries.indexOf(input) + 1)) {
      if (
        !entry.id ||
        !entry.parentId ||
        !branch.has(entry.parentId) ||
        entry.message?.role === "user"
      )
        continue;
      branch.add(entry.id);
      if (entry.message?.role === "assistant" && entry.message.stopReason === "stop") {
        if (output !== null) return { input: input.id, output: null };
        output = entry.id;
      }
    }
    return { input: input.id, output };
  },
};

function transcript(job: SavedJob, binding: Binding) {
  const path = settings(job).session;
  if (!existsSync(path)) return null;
  const contents = readFileSync(path, "utf8");
  const lines = contents
    .slice(0, contents.lastIndexOf("\n") + 1)
    .trimEnd()
    .split("\n");
  if (!lines[0]) return null;
  const entries = lines.map((line) => {
    const data: unknown = JSON.parse(line);
    return event(data);
  });
  if (entries[0]?.type !== "session" || entries[0].id !== binding.session)
    throw new Error("Pi session file differs from the saved binding.");
  return entries;
}

// A delivery consumes the exact native turn whose receipt was recorded by this job.
export async function deliveryReply(job: SavedJob, operation: Operation) {
  const { runtime } = settings(job);
  if (
    !job.binding ||
    !runtime.delivery ||
    operation.state !== "completed" ||
    !operation.input ||
    !operation.output
  )
    throw new Refused("Missing completed Herdr operation.");
  const receipt = await herdrRuntime.receipt(
    job,
    job.binding,
    operationPrompt(operation.marker, operation.prompt),
  );
  if (receipt?.input !== operation.input || receipt.output !== operation.output)
    throw new Refused("Herdr operation evidence changed.");
  const items = transcript(job, job.binding);
  const matches = items?.filter((row) => row.id === operation.output);
  const reply = matches?.[0]?.message;
  if (
    matches?.length !== 1 ||
    !reply ||
    reply.role !== "assistant" ||
    reply.provider !== runtime.provider ||
    reply.model !== runtime.model ||
    reply.stopReason !== "stop"
  )
    throw new Refused("Expected one final Pi reply on the pinned model.");
  let missingRead = false;
  const review = runtime.delivery.role === "reviewer" && operation.seq > 1;
  const assignment = operation.prompt.match(
    /^[^\n]+ Read the full assignment with the read tool before acting\.\nAssignment file: (.+)\n/,
  )?.[1];
  if (review || assignment) {
    const byId = new Map(items?.map((item) => [item.id, item]));
    let parent = matches[0]!.parentId;
    const diff = operation.prompt.match(/^Diff: (.*)$/m)?.[1];
    const successful = new Map<string, string>();
    const reads = new Map<string, string[]>();
    const visited = new Set<string>();
    while (parent && parent !== operation.input && !visited.has(parent)) {
      visited.add(parent);
      const item = byId.get(parent);
      const msg = item?.message;
      if (msg?.role === "toolResult" && msg.toolName === "read" && !msg.isError && msg.toolCallId)
        successful.set(
          msg.toolCallId,
          typeof msg.content === "string"
            ? msg.content
            : msg.content.map((p) => p.text ?? "").join(""),
        );
      if (msg?.role === "assistant" && Array.isArray(msg.content))
        for (const p of msg.content) {
          const path = (p.arguments as { path?: string } | undefined)?.path;
          if (p.type === "toolCall" && p.name === "read" && p.id && successful.has(p.id) && path)
            reads.set(path, [...(reads.get(path) ?? []), successful.get(p.id)!]);
        }
      parent = item?.parentId;
    }
    if (parent !== operation.input) throw new Refused("The review branch changed.");
    missingRead = review && (!diff || !reads.has(diff));
    if (assignment) {
      const count = Number(operation.prompt.match(/^Assignment parts: (\d+)$/m)?.[1]);
      const hash = createHash("sha256");
      if (!count) missingRead = true;
      for (let i = 1; i <= count; i++) {
        const path = assignment.replace(/-1\.txt$/, "-" + i + ".txt");
        const part = readFileSync(path, "utf8");
        hash.update(part);
        if (
          !reads
            .get(path)
            ?.some((text) => text.replaceAll("\r\n", "\n").includes(part.replaceAll("\r\n", "\n")))
        )
          missingRead = true;
      }
      if (!assignment.endsWith("assignment-" + hash.digest("hex") + "-1.txt"))
        throw new Refused("The saved assignment changed.");
    }
  }
  const text =
    typeof reply.content === "string"
      ? reply.content
      : reply.content
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join("");
  // Sum only assistant messages on the verified turn, including tool calls.
  // Some providers omit counters. Leave the entire turn unmeasured in that case.
  const byId = new Map(items?.map((row) => [row.id, row]));
  let id: string | null | undefined = operation.output;
  let freshTokens = 0,
    cacheRead = 0;
  const seen = new Set<string>();
  while (id && id !== operation.input && !seen.has(id)) {
    seen.add(id);
    const row = byId.get(id);
    if (row?.message?.role === "assistant") {
      const u = row.message.usage as Record<string, number> | undefined;
      if (
        !u ||
        ![u.input, u.output, u.cacheRead, u.cacheWrite].every(
          (n) => Number.isSafeInteger(n) && n! >= 0,
        )
      )
        break;
      freshTokens += u.input! + u.output! + u.cacheWrite!;
      cacheRead += u.cacheRead!;
    }
    id = row?.parentId;
  }
  return {
    reply: text,
    ...(missingRead ? { missingRead: true } : {}),
    ...(id === operation.input && freshTokens > 0 ? { usage: { freshTokens, cacheRead } } : {}),
  };
}
