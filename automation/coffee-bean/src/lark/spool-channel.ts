import { mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { LarkChannel } from "@larksuite/channel";
import type { createLarkAdapter } from "@larksuite/vercel-chat-adapter";

type Disposition = "ingested" | "skipped" | "failed";
type Row = { state: string; attempts: number } | undefined;
type Store = { read: (id: string) => Row; record: (id: string, state: Disposition) => Row };
type Factory = NonNullable<NonNullable<Parameters<typeof createLarkAdapter>[0]>["channelFactory"]>;
type Envelope = { header: { event_id: string }; event: { sender: { sender_id: object }; message: { message_id: string; chat_id: string; chat_type: string; message_type: string; content: string; root_id?: string; create_time?: string } } };

export function createSpoolChannelFactory({ dir, onError = (name: string) => console.error("Spool file rejected:", name) }: { dir: string; onError?: (name: string) => void }) {
  let store: Store | undefined;
  let waiting: { id: string; resolve: (state: Disposition) => void } | undefined;
  const ack = (id: string, state: Disposition) => { if (waiting?.id === id) waiting.resolve(state); };
  const factory: Factory = (opts) => {
    const channel = new LarkChannel({ ...opts, transport: "webhook" });
    const connect = channel.connect.bind(channel), disconnect = channel.disconnect.bind(channel);
    let stopped = false, running: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const processing = join(dir, "processing"), rejected = join(dir, "rejected");
    const deferred = new Set<string>();
    const reject = async (path: string, name: string) => { await rename(path, join(rejected, name)); onError(name); };
    async function scan() {
      if (!store) throw new Error("Spool disposition store is not configured.");
      await mkdir(processing, { recursive: true, mode: 0o700 });
      await mkdir(rejected, { recursive: true, mode: 0o700 });
      const candidates: { name: string; path: string; payload: Envelope }[] = [];
      for (const folder of [processing, dir]) {
        for (const name of (await readdir(folder)).filter((n) => n.endsWith(".json") && !n.startsWith("."))) {
          if (deferred.has(name.slice(0, -5))) continue;
          const source = join(folder, name), path = join(processing, name);
          if (folder === dir) {
            // Do not overwrite a recovered claim with a newly published duplicate.
            if ((await readdir(processing)).includes(name)) continue;
            await rename(source, path);
          }
          const contents = await readFile(path, "utf8");
          let payload: Envelope;
          try {
            payload = JSON.parse(contents) as Envelope;
            const m = payload?.event?.message;
            if (!payload || typeof payload !== "object" || typeof payload.header?.event_id !== "string" || !m || !/^[A-Za-z0-9_-]{1,128}$/.test(m.message_id) || name !== `${m.message_id}.json` || ![m.chat_id, m.chat_type, m.message_type, m.content].every((v) => typeof v === "string") || !payload.event.sender?.sender_id || typeof payload.event.sender.sender_id !== "object" || Array.isArray(payload.event.sender.sender_id)) throw new Error("invalid");
          } catch { await reject(path, name); continue; }
          candidates.push({ name, path, payload });
        }
      }
      candidates.sort((a, b) => {
        const x = a.payload.event.message, y = b.payload.event.message;
        return Number(Boolean(x.root_id)) - Number(Boolean(y.root_id)) || (Number(x.create_time) || 0) - (Number(y.create_time) || 0) || x.message_id.localeCompare(y.message_id);
      });
      for (const { name, path, payload } of candidates) {
        if (stopped) return;
        const id = payload.event.message.message_id;
        if (deferred.has(id)) continue;
        const existing = store.read(id);
        if (existing && existing.state !== "failed") { await unlink(path); continue; }
        if (existing && existing.attempts >= 2) { await reject(path, name); continue; }
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const result = new Promise<Disposition>((resolve) => {
          waiting = { id, resolve };
          timeout = setTimeout(() => resolve("failed"), 300_000);
        });
        let disposition: Disposition;
        try {
          // Private dispatcher is pinned to @larksuite/channel 0.7.1.
          const shim = channel as unknown as { dispatcher: { invoke: (event: unknown) => Promise<unknown> } };
          await shim.dispatcher.invoke({ schema: "2.0", header: { ...payload.header, event_type: "im.message.receive_v1" }, event: payload.event });
          disposition = await result;
        } catch {
          disposition = "failed";
        } finally { if (timeout) clearTimeout(timeout); waiting = undefined; }
        const row = store.record(id, disposition);
        if (disposition === "failed") {
          if (row && row.attempts >= 2) { await reject(path, name); continue; }
          deferred.add(id);
          console.error(`Spool file deferred: ${name} (attempt ${row?.attempts ?? 1})`);
          continue;
        }
        await unlink(path);
      }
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
