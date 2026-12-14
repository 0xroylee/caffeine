import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { LarkChannel, normalize, normalizeCardAction, type CardActionEvent, type NormalizedMessage } from "@larksuite/channel";
import type { createLarkAdapter } from "@larksuite/vercel-chat-adapter";

export type SpoolDisposition = "ingested" | "skipped" | "failed" | "expired";
export type SpoolAck = Exclude<SpoolDisposition, "expired"> | "waiting-for-root";
type Row = { state: string | null; attempts: number; first_claim_at: number | null; waiting_for_root: number } | undefined;
type Store = {
  click: (evt: CardActionEvent) => SpoolAck;
  lookup: (root: string) => string | undefined;
  readsWithoutRoot: (message: Pick<NormalizedMessage, "content" | "rawContentType" | "mentionedBot">) => boolean;
  read: (id: string) => Row;
  record: (id: string, state: SpoolDisposition) => Row;
  claim: (id: string) => Row;
  wait: (id: string) => Row;
  discardClaim: (id: string) => void;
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
  if (message_type === "text") {
    try { JSON.parse(content); } catch { return undefined; }
  }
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
    } satisfies Parameters<typeof normalize>[0],
  };
}

function cardEnvelopeFrom(value: unknown, name: string) {
  const envelope = object(value, ["header", "event"]);
  const header = object(envelope?.header, ["event_id", "event_type", "create_time"]);
  const event = object(envelope?.event, ["host", "operator", "action", "context"]);
  const operator = object(event?.operator, ["open_id"]);
  const action = object(event?.action, ["tag", "value"]);
  const actionValue = object(action?.value, ["actionId", "index"]);
  const context = object(event?.context, ["open_message_id", "open_chat_id"]);
  if (!identifier(header?.event_id) || !/^[A-Za-z0-9_-]{1,123}$/.test(header.event_id) ||
      name !== `card_${header.event_id}.json` || header.event_type !== "card.action.trigger" ||
      !optionalTimestamp(header.create_time) || event?.host !== "im_message" ||
      !identifier(operator?.open_id) || action?.tag !== "button" || actionValue?.actionId !== "coffee.intake" ||
      typeof actionValue.index !== "number" || !Number.isInteger(actionValue.index) || actionValue.index < 0 || actionValue.index > 2 ||
      !identifier(context?.open_message_id) || !identifier(context?.open_chat_id)) return undefined;
  const click = normalizeCardAction({ operator: { open_id: operator.open_id }, action: { tag: "button", value: actionValue },
    context: { open_message_id: context.open_message_id, open_chat_id: context.open_chat_id } });
  if (!click) return undefined;
  return { click, id: `card_${header.event_id}`, time: Number(header.create_time) || 0 };
}

export class SpoolUsageError extends Error {}
const runFile = promisify(execFile);
async function checkDirectory(path: string, scope: "spool" | "ancestor" = "spool") {
  let entry: Stats;
  try { entry = await lstat(path); } catch { throw new SpoolUsageError(`Spool directory ${path}: cannot inspect`); }
  if (!entry.isDirectory()) throw new SpoolUsageError(`Spool directory ${path}: not a directory`);
  const uid = process.getuid?.();
  const ancestor = scope === "ancestor";
  if (uid === undefined || (entry.uid !== uid && !(ancestor && entry.uid === 0))) {
    throw new SpoolUsageError(`Spool directory ${path}: owner mismatch`);
  }
  if (entry.mode & (ancestor ? 0o022 : 0o077)) {
    throw new SpoolUsageError(`Spool directory ${path}: permissions must deny group and other ${ancestor ? "write access" : "access"}`);
  }
  if (process.platform === "darwin") {
    let stdout: string;
    try { ({ stdout } = await runFile("/bin/ls", ["-led", path])); }
    catch { throw new SpoolUsageError(`Spool directory ${path}: ACL cannot be inspected`); }
    if (stdout.split("\n").slice(1).some((line) => line.includes(" allow "))) throw new SpoolUsageError(`Spool directory ${path}: ACL allows access`);
  }
}

async function trustedSpoolPath(dir: string) {
  try { await mkdir(dir, { recursive: true, mode: 0o700 }); }
  catch { throw new SpoolUsageError(`Spool directory ${dir}: cannot create`); }
  let spoolDir: string;
  try { spoolDir = await realpath(dir); }
  catch { throw new SpoolUsageError(`Spool directory ${dir}: cannot resolve`); }
  const ancestors: string[] = [];
  for (let path = spoolDir; path !== dirname(path);) {
    path = dirname(path);
    ancestors.push(path);
  }
  // Check each parent before trusting the directory entries it contains.
  for (const path of ancestors.reverse()) await checkDirectory(path, "ancestor");
  await checkDirectory(spoolDir);
  return spoolDir;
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

type Candidate = { name: string; path: string } & ({ kind: "message"; payload: NonNullable<ReturnType<typeof envelopeFrom>> } | { kind: "card"; payload: NonNullable<ReturnType<typeof cardEnvelopeFrom>> });

export function createSpoolChannelFactory({ dir, onError = (name: string) => console.error("Spool file rejected:", JSON.stringify(name)) }: { dir: string; onError?: (name: string) => void }) {
  const configuredDir = resolve(dir);
  let store: Store | undefined;
  let waiting: { id: string; resolve: (state: SpoolAck) => void } | undefined;
  const ack = (id: string, state: SpoolAck) => { if (waiting?.id === id) waiting.resolve(state); };
  const factory: Factory = (opts) => {
    const channel = new LarkChannel({ ...opts, transport: "webhook" });
    const connect = channel.connect.bind(channel), disconnect = channel.disconnect.bind(channel);
    let stopped = false, running: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    let spoolDir: string, processing: string, rejected: string, lock: string;
    let locked = false;
    async function takeLock() {
      for (;;) {
        try {
          const file = await open(lock, "wx", 0o600);
          try { await file.writeFile(String(process.pid)); }
          catch (error) { await file.close(); await unlink(lock).catch(() => {}); throw error; }
          await file.close(); locked = true; return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new SpoolUsageError(`Spool lock ${lock}: cannot create`);
        }
        let pid: number;
        try {
          const file = await open(lock, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > 32) throw new Error("invalid lock");
            const contents = await file.readFile("utf8");
            if (!/^[1-9]\d*$/.test(contents)) throw new Error("invalid lock");
            pid = Number(contents);
            if (!Number.isSafeInteger(pid)) throw new Error("invalid lock");
          } finally { await file.close(); }
        } catch { throw new SpoolUsageError(`Spool lock ${lock}: cannot inspect`); }
        try { process.kill(pid, 0); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") {
            try { await unlink(lock); } catch { throw new SpoolUsageError(`Spool lock ${lock}: cannot remove stale lock`); }
            continue;
          }
          throw new SpoolUsageError("another Coffee Bean listener holds the spool");
        }
        throw new SpoolUsageError("another Coffee Bean listener holds the spool");
      }
    }
    async function releaseLock() {
      if (!locked) return;
      locked = false;
      await unlink(lock);
    }
    const deferred = new Set<string>();
    const reject = async (path: string, name: string) => {
      try {
        await ensureDirectory(rejected);
        await rename(path, join(rejected, name));
      } catch {
        console.error("Spool file could not be quarantined:", JSON.stringify(name));
        return false;
      }
      onError(name);
      return true;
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
          // Do not overwrite a recovered claim with a newly published duplicate.
          if (folder === spoolDir && recovered.has(name)) continue;
          const id = name.slice(0, -5);
          const validId = /^[A-Za-z0-9_-]{1,128}$/.test(id);
          if (validId) {
            try {
              const row = store.read(id);
              if (!row || (row.state === null && row.first_claim_at === null)) store.claim(id);
            } catch {
              console.error("Spool file could not be completed:", JSON.stringify(name));
              continue;
            }
          }
          try {
            if (folder === spoolDir) {
              const target = join(processing, name);
              await rename(path, target);
              path = target;
            }
            const entry = await lstat(path);
            if (!entry.isFile() || entry.size > maxFileBytes) throw new Error("Invalid spool file");
            const value = JSON.parse(await readBounded(path, entry));
            if (name.startsWith("card_")) {
              const payload = cardEnvelopeFrom(value, name);
              if (!payload) throw new Error("Invalid spool envelope");
              candidates.push({ name, path, kind: "card", payload });
            } else {
              const payload = envelopeFrom(value, name);
              if (!payload) throw new Error("Invalid spool envelope");
              candidates.push({ name, path, kind: "message", payload });
            }
          } catch {
            await reject(path, name);
            if (validId) {
              try { store.discardClaim(id); }
              catch { console.error("Spool file could not be completed:", JSON.stringify(name)); }
            }
          }
        }
      }
      const sortFields = (candidate: Candidate) => candidate.kind === "card"
        ? { root: 1, time: candidate.payload.time, id: candidate.payload.id }
        : { root: Number(Boolean(candidate.payload.event.message.root_id)), time: Number(candidate.payload.event.message.create_time) || 0, id: candidate.payload.event.message.message_id };
      candidates.sort((a, b) => {
        const x = sortFields(a), y = sortFields(b);
        return x.root - y.root || x.time - y.time || x.id.localeCompare(y.id);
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
    async function dispatch(store: Store, candidate: Candidate) {
      const { name, path, payload } = candidate;
      const id = candidate.kind === "card" ? candidate.payload.id : candidate.payload.event.message.message_id;
      const root = candidate.kind === "message" ? candidate.payload.event.message.root_id : undefined;
      const existing = store.read(id);
      const remove = () => unlink(path).catch(() => reject(path, name));
      if (existing?.state === "expired") {
        if (await reject(path, name)) console.error(`Spool file expired: ${name}`);
        return;
      }
      if (existing && existing.state !== "failed" && existing.state !== null) { await remove(); return; }
      const waitForRoot = async () => {
        const row = store.wait(id);
        if (row?.first_claim_at != null && Date.now() - row.first_claim_at > 86400000) {
          store.record(id, "expired");
          if (await reject(path, name)) console.error(`Spool file expired: ${name}`);
        }
      };
      // Keep replies that need their root out of the SDK's seen cache while waiting.
      if (candidate.kind === "message" && root && (!store.lookup(root) || (
        existing?.waiting_for_root === 1 && existing.first_claim_at != null && Date.now() - existing.first_claim_at > 86400000
      ))) {
        const type = candidate.payload.event.message.message_type;
        const independent = (type === "text" || type === "post") &&
          await normalize(candidate.payload.event, { botIdentity: channel.getBotIdentity() }).then(store.readsWithoutRoot, () => false);
        if (!independent) {
          await waitForRoot();
          return;
        }
      }
      if (existing && existing.attempts >= 2) { await reject(path, name); return; }
      let disposition: SpoolAck;
      if (candidate.kind === "card") {
        try { disposition = store.click(candidate.payload.click); } catch { disposition = "failed"; }
      } else {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const result = new Promise<SpoolAck>((resolve) => {
          waiting = { id, resolve };
          timeout = setTimeout(() => resolve("failed"), 300_000);
        });
        try {
          // Private dispatcher is pinned to @larksuite/channel 0.7.1.
          const shim = channel as unknown as { dispatcher: { invoke: (event: unknown) => Promise<unknown> } };
          await shim.dispatcher.invoke(payload);
          disposition = await result;
        } catch {
          disposition = "failed";
        } finally { if (timeout) clearTimeout(timeout); waiting = undefined; }
      }
      if (disposition === "waiting-for-root") { await waitForRoot(); return; }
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
    channel.connect = async () => {
      if (locked) throw new SpoolUsageError("another Coffee Bean listener holds the spool");
      spoolDir = await trustedSpoolPath(configuredDir);
      processing = join(spoolDir, "processing");
      rejected = join(spoolDir, "rejected");
      lock = join(spoolDir, ".listener.lock");
      try { await mkdir(processing, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new SpoolUsageError(`Spool directory ${processing}: cannot create`); }
      await checkDirectory(processing);
      try { await lstat(rejected); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new SpoolUsageError(`Spool directory ${rejected}: cannot inspect`); }
      try { await lstat(rejected); await checkDirectory(rejected); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await takeLock();
      try { await connect(); stopped = false; running = tick(); }
      catch (error) { await releaseLock(); throw error; }
    };
    channel.disconnect = async () => {
      stopped = true; if (timer) clearTimeout(timer);
      try { await running; await disconnect(); } finally { await releaseLock(); }
    };
    return channel;
  };
  return Object.assign(factory, { ack, bind: (value: Store) => { store = value; } });
}
