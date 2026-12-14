import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { LarkChannel } from "@larksuite/channel";
import type { createLarkAdapter } from "@larksuite/vercel-chat-adapter";

export type SpoolDisposition = "ingested" | "skipped" | "failed";
export type SpoolAck = SpoolDisposition | "waiting-for-root";
type Row = { state: string; attempts: number } | undefined;
type Store = {
  lookup: (root: string) => string | undefined;
  read: (id: string) => Row;
  record: (id: string, state: SpoolDisposition) => Row;
};
type Factory = NonNullable<NonNullable<Parameters<typeof createLarkAdapter>[0]>["channelFactory"]>;
const maxFileBytes = 1024 * 1024;
const messageKeys = [
  "message_id", "chat_id", "chat_type", "message_type", "content", "root_id", "parent_id",
  "thread_id", "create_time", "update_time", "mentions",
];

function object(value: unknown, keys: readonly string[]) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (Object.keys(value).some((key) => !keys.includes(key))) return undefined;
  return value as Record<string, unknown>;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\s\p{Cc}]/u.test(value);
}

function optionalId(value: unknown): value is string | undefined {
  return value === undefined || value === "" || identifier(value);
}

function optionalTimestamp(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && /^\d{1,16}$/.test(value));
}

function platformId(value: unknown) {
  const keys = ["open_id", "user_id", "union_id"] as const;
  const id = object(value, keys);
  if (!id) return undefined;
  const result: Partial<Record<(typeof keys)[number], string>> = {};
  for (const key of keys) {
    const field = id[key];
    if (field === undefined) continue;
    if (!identifier(field)) return undefined;
    result[key] = field;
  }
  return result;
}

function mentionsFrom(value: unknown) {
  if (!Array.isArray(value) || value.length > 50) return undefined;
  const mentions = [];
  for (const item of value) {
    const mention = object(item, ["key", "id", "name"]);
    if (!mention || !identifier(mention.key)) return undefined;
    const { key, name } = mention;
    const id = platformId(mention.id);
    if (!id || (name !== undefined && (typeof name !== "string" || name.length > 256))) return undefined;
    mentions.push({ key, id, ...(name !== undefined && { name }) });
  }
  return mentions;
}

function envelopeFrom(value: unknown, name: string) {
  const envelope = object(value, ["header", "event"]);
  const header = object(envelope?.header, ["event_id"]);
  const event = object(envelope?.event, ["sender", "message"]);
  const sender = object(event?.sender, ["sender_type", "sender_id"]);
  const sender_id = platformId(sender?.sender_id);
  const message = object(event?.message, messageKeys);
  if (!identifier(header?.event_id) || !sender || !sender_id || !message) return undefined;
  const { sender_type } = sender;
  if ((sender_type !== "user" && sender_type !== "app") || (sender_type === "user" && !sender_id.open_id)) return undefined;
  const { message_id, chat_id, chat_type, message_type, content, root_id, parent_id, thread_id, create_time, update_time } = message;
  const mentions = mentionsFrom(message.mentions);
  if (typeof message_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(message_id) || name !== `${message_id}.json` ||
      !identifier(chat_id) || (chat_type !== "group" && chat_type !== "p2p") || !identifier(message_type) ||
      typeof content !== "string" || !optionalId(root_id) || !optionalId(parent_id) || !optionalId(thread_id) ||
      !optionalTimestamp(create_time) || !optionalTimestamp(update_time) || !mentions) return undefined;
  return {
    schema: "2.0",
    header: { event_id: header.event_id, event_type: "im.message.receive_v1" },
    event: {
      sender: { sender_type, sender_id },
      message: {
        message_id, chat_id, chat_type, message_type, content, mentions,
        ...(root_id !== undefined && { root_id }),
        ...(parent_id !== undefined && { parent_id }),
        ...(thread_id !== undefined && { thread_id }),
        ...(create_time !== undefined && { create_time }),
        ...(update_time !== undefined && { update_time }),
      },
    },
  };
}

async function ensureDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw new Error("Invalid spool directory");
}

async function readBounded(path: string, entry: Stats) {
  // Guard against a swap between lstat and open, including to a FIFO that would block the scan.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size > maxFileBytes) {
      throw new Error("Invalid spool file");
    }
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw new Error("Spool file changed while reading");
      offset += bytesRead;
    }
    if ((await file.stat()).size !== bytes.length) throw new Error("Spool file changed while reading");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    await file.close();
  }
}

type Candidate = { name: string; path: string; payload: NonNullable<ReturnType<typeof envelopeFrom>> };

export function createSpoolChannelFactory({ dir, onError = (name: string) => console.error("Spool file rejected:", JSON.stringify(name)) }: { dir: string; onError?: (name: string) => void }) {
  const spoolDir = resolve(dir);
  let store: Store | undefined;
  let waiting: { id: string; resolve: (state: SpoolAck) => void } | undefined;
  const ack = (id: string, state: SpoolAck) => { if (waiting?.id === id) waiting.resolve(state); };
  const factory: Factory = (opts) => {
    const channel = new LarkChannel({ ...opts, transport: "webhook" });
    const connect = channel.connect.bind(channel), disconnect = channel.disconnect.bind(channel);
    let stopped = false, running: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const processing = join(spoolDir, "processing"), rejected = join(spoolDir, "rejected");
    const deferred = new Set<string>();
    const reject = async (path: string, name: string) => {
      try {
        await ensureDirectory(rejected);
        await rename(path, join(rejected, name));
      } catch {
        console.error("Spool file could not be quarantined:", JSON.stringify(name));
        return;
      }
      onError(name);
    };
    async function scan() {
      if (!store) throw new Error("Spool disposition store is not configured.");
      await ensureDirectory(spoolDir);
      await ensureDirectory(processing);
      const recovered = new Set(await readdir(processing));
      const candidates: Candidate[] = [];
      for (const [folder, names] of [[processing, recovered], [spoolDir, await readdir(spoolDir)]] as const) {
        for (const name of names) {
          if (!name.endsWith(".json") || name.startsWith(".") || deferred.has(name.slice(0, -5))) continue;
          let path = join(folder, name);
          try {
            const entry = await lstat(path);
            if (!entry.isFile() || entry.size > maxFileBytes) throw new Error("Invalid spool file");
            // Do not overwrite a recovered claim with a newly published duplicate.
            if (folder === spoolDir) {
              if (recovered.has(name)) continue;
              const target = join(processing, name);
              await rename(path, target);
              path = target;
            }
            const payload = envelopeFrom(JSON.parse(await readBounded(path, entry)), name);
            if (!payload) throw new Error("Invalid spool envelope");
            candidates.push({ name, path, payload });
          } catch {
            await reject(path, name);
          }
        }
      }
      candidates.sort((a, b) => {
        const x = a.payload.event.message, y = b.payload.event.message;
        return Number(Boolean(x.root_id)) - Number(Boolean(y.root_id)) || (Number(x.create_time) || 0) - (Number(y.create_time) || 0) || x.message_id.localeCompare(y.message_id);
      });
      for (const candidate of candidates) {
        if (stopped) return;
        try {
          await dispatch(store, candidate);
        } catch {
          // Keep a claim if its disposition could not be read or committed.
          console.error("Spool file could not be completed:", JSON.stringify(candidate.name));
        }
      }
    }
    async function dispatch(store: Store, { name, path, payload }: Candidate) {
      const { message_id: id, root_id: root } = payload.event.message;
      const existing = store.read(id);
      const remove = () => unlink(path).catch(() => reject(path, name));
      if (existing && existing.state !== "failed") { await remove(); return; }
      // Do not enter the SDK's seen cache until the reply can be saved.
      if (root && !store.lookup(root)) return;
      if (existing && existing.attempts >= 2) { await reject(path, name); return; }
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const result = new Promise<SpoolAck>((resolve) => {
        waiting = { id, resolve };
        timeout = setTimeout(() => resolve("failed"), 300_000);
      });
      let disposition: SpoolAck;
      try {
        // Private dispatcher is pinned to @larksuite/channel 0.7.1.
        const shim = channel as unknown as { dispatcher: { invoke: (event: unknown) => Promise<unknown> } };
        await shim.dispatcher.invoke(payload);
        disposition = await result;
      } catch {
        disposition = "failed";
      } finally { if (timeout) clearTimeout(timeout); waiting = undefined; }
      if (disposition === "waiting-for-root") return;
      const row = store.record(id, disposition);
      if (disposition === "failed") {
        if (row && row.attempts >= 2) { await reject(path, name); return; }
        deferred.add(id);
        console.error(`Spool file deferred: ${name} (attempt ${row?.attempts ?? 1})`);
        return;
      }
      await remove();
    }
    let delay = 1000;
    async function tick() {
      let nextDelay = 1000;
      try {
        await scan();
        delay = 1000;
      } catch {
        console.error("Spool reader scan failed; retrying.");
        nextDelay = delay;
        delay = Math.min(delay * 2, 60_000);
      }
      if (!stopped) timer = setTimeout(() => { running = tick(); }, nextDelay);
    }
    channel.on("reject", (event) => ack(event.messageId, "skipped"));
    channel.connect = async () => { await connect(); stopped = false; running = tick(); };
    channel.disconnect = async () => { stopped = true; if (timer) clearTimeout(timer); await running; await disconnect(); };
    return channel;
  };
  return Object.assign(factory, { ack, bind: (value: Store) => { store = value; } });
}
