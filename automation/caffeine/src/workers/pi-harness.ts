import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import * as Schema from "effect/Schema";
import { operationPrompt, Refused } from "./runtime.ts";
import type { Binding, SubmissionAccess } from "./runtime.ts";
import type { Operation, SavedJob } from "./store.ts";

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
    processId: Schema.optionalKey(Schema.Number),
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
export class SocketOffline extends Refused {}

export function submission(text: string, access?: SubmissionAccess) {
  return access ? { kind: "submit-assignment", text, access } : { kind: "submit", text };
}

export function piSettings(job: SavedJob) {
  if (job.runtime.backend === "paseo" || !job.socket || !job.sessionFile || !job.launchToken)
    throw new Error("Incomplete Pi job binding.");
  return {
    runtime: job.runtime,
    pane: job.pane,
    socket: job.socket,
    session: job.sessionFile,
    token: job.launchToken,
  };
}
const orcaIdentity = Schema.decodeUnknownSync(
  Schema.Struct({
    session: Schema.String,
    generation: Schema.String,
    ready: Schema.Boolean,
    verified: Schema.optionalKey(Schema.Boolean),
    pane: Schema.String,
    cwd: Schema.String,
    file: Schema.String,
    processId: Schema.optionalKey(Schema.Number),
  }),
);

export function readLocator(job: SavedJob) {
  const path = piSettings(job).socket;
  if (!existsSync(path)) return null;
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid?.() || file.mode & 0o077)
    throw new Refused("Pi socket locator must be private to this user.");
  return locator(JSON.parse(readFileSync(path, "utf8")));
}

export function socketRequest(
  job: SavedJob,
  endpoint: string,
  request: Record<string, unknown>,
): Promise<unknown> {
  const { socket, token } = piSettings(job);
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
      const { runtime } = piSettings(job);
      const profile = runtime.delivery
        ? {
            provider: runtime.provider,
            model: runtime.model,
            ...(runtime.backend === "orca" ? { thinking: runtime.thinking ?? "off" } : {}),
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

export function verifySavedSession(job: SavedJob, path: string) {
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

export async function piReceipt(job: SavedJob, binding: Binding, prompt: string) {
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
}

function transcript(job: SavedJob, binding: Binding) {
  const path = piSettings(job).session;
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
  const { runtime } = piSettings(job);
  if (
    !job.binding ||
    !runtime.delivery ||
    operation.state !== "completed" ||
    !operation.input ||
    !operation.output
  )
    throw new Refused("Missing completed Herdr operation.");
  const receipt = await piReceipt(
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
  const assignment = operation.access
    ? operation.access.assignment?.file
    : operation.prompt.match(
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
      const count =
        operation.access?.assignment?.parts ??
        Number(operation.prompt.match(/^Assignment parts: (\d+)$/m)?.[1]);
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

// The host owns terminal discovery and lifecycle. The harness owns Pi's
// private process protocol and native transcript evidence.
export interface HarnessAdapter {
  settings: typeof piSettings;
  readLocator: typeof readLocator;
  identify: typeof identify;
  identifyOrca: typeof orcaIdentity;
  response: typeof response;
  request: typeof socketRequest;
  verifySavedSession: typeof verifySavedSession;
  receipt: typeof piReceipt;
  deliveryReply: typeof deliveryReply;
}
export const piHarness: HarnessAdapter = {
  settings: piSettings,
  readLocator,
  identify,
  identifyOrca: orcaIdentity,
  response,
  request: socketRequest,
  verifySavedSession,
  receipt: piReceipt,
  deliveryReply,
};
