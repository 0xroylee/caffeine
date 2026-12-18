import { mock } from "bun:test";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, id, mode] = process.argv.slice(2) as [string, string, string?];
const spoolDir = join(dir, "spool"), source = join(spoolDir, `${id}.json`);
const fs = await import("node:fs/promises");
const originalRename = fs.rename;
let replaced = false;
mock.module("node:fs/promises", () => ({ ...fs, rename: async (from: string, to: string) => {
  if (!replaced && from === source && to === join(spoolDir, "processing", `${id}.json`)) {
    replaced = true;
    const tmp = join(spoolDir, ".republished.tmp");
    writeFileSync(tmp, readFileSync(source));
    renameSync(tmp, source);
    writeFileSync(join(dir, "republished"), "1");
    if (mode === "hold") await new Promise(() => {});
  }
  return originalRename(from, to);
} }));
const { LarkChannel } = await import("@larksuite/channel");
const { openBridge } = await import("../../../../plugins/lark/src/bridge.ts");
const { createSpoolChannelFactory } = await import("../../../../plugins/lark/src/spool-channel.ts");
LarkChannel.prototype.connect = async function () {
  const channel = this as any;
  channel.botIdentity = { openId: "ou_fixture_bot" };
  channel.safety.setBotIdentity(channel.botIdentity);
  channel.registerDispatcherHandlers();
};
const spool = createSpoolChannelFactory({ dir: spoolDir });
const bridge = openBridge({ appId: "cli_fixture", appSecret: "fixture", chatId: "oc_fixture", stateDir: dir,
  channelFactory: (opts) => {
    const channel = spool(opts);
    const dispatcher = (channel as any).dispatcher, invoke = dispatcher.invoke.bind(dispatcher);
    dispatcher.invoke = (event: unknown) => { appendFileSync(join(dir, "dispatches"), "1\n"); return invoke(event); };
    return channel;
  },
  onDisposition: spool.ack,
  request: async (request) => {
    if (request.url.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "fixture" });
    appendFileSync(join(dir, "replies"), "1\n");
    return Response.json({ code: 0, data: { message_id: "om_ack_fixture" } });
  },
});
spool.bind({ click: bridge.clickCard, lookup: bridge.lookup, readsWithoutRoot: bridge.readsWithoutRoot, discardClaim: bridge.discardClaim, claim: bridge.claimDisposition, wait: bridge.waitDisposition, read: bridge.readDisposition, record: bridge.recordDisposition });
await bridge.chat.initialize();
const deadline = Date.now() + 8000;
while (Date.now() < deadline && bridge.readDisposition(id)?.state !== "ingested" && !existsSync(join(spoolDir, "rejected", `${id}.json`))) await Bun.sleep(25);
writeFileSync(join(dir, "result.json"), JSON.stringify({ disposition: bridge.readDisposition(id), threads: bridge.list() }));
await bridge.chat.shutdown();
await bridge.close();
