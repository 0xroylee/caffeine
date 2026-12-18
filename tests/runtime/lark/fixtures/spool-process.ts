import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LarkChannel, createLarkChannel } from "@larksuite/channel";
import { openBridge } from "../../../../plugins/lark/src/bridge.ts";
import { createSpoolChannelFactory } from "../../../../plugins/lark/src/spool-channel.ts";

const [dir, mode, id] = process.argv.slice(2) as [string, string, string];
const spoolDir = join(dir, "spool");
const event = JSON.parse(readFileSync(join(dir, "event.json"), "utf8"));
LarkChannel.prototype.connect = async function () {
  const channel = this as any;
  channel.botIdentity = { openId: "ou_fixture_bot" };
  channel.safety.setBotIdentity(channel.botIdentity);
  channel.registerDispatcherHandlers();
};
const spool = createSpoolChannelFactory({ dir: spoolDir });
let socket: any;
let tokenCalls = 0;
const bridge = openBridge({ appId: "cli_fixture", appSecret: "fixture", chatId: "oc_fixture", stateDir: dir,
  channelFactory: mode === "socket" ? (opts) => { socket = createLarkChannel(opts); return socket; } : (opts) => {
    const channel = spool(opts);
    const dispatcher = (channel as any).dispatcher;
    const invoke = dispatcher.invoke.bind(dispatcher);
    dispatcher.invoke = (value: unknown) => { appendFileSync(join(dir, "dispatches"), "1\n"); return invoke(value); };
    return channel;
  },
  onDisposition: mode === "socket" ? undefined : spool.ack,
  request: async (request) => {
    if (request.url.includes("tenant_access_token")) {
      tokenCalls++;
      if (mode === "fail" || mode === "check" || mode === "fail-first") appendFileSync(join(dir, "attempts"), "1\n");
      if (mode === "block") { writeFileSync(join(dir, "blocked"), "1"); await new Promise(() => {}); }
      if (mode === "fail" || (mode === "fail-first" && tokenCalls === 1)) return Response.json({ code: 1 }, { status: 500 });
      return Response.json({ code: 0, tenant_access_token: "fixture" });
    }
    const body = await request.text();
    appendFileSync(join(dir, "replies"), body + "\n");
    return Response.json({ code: 0, data: { message_id: "om_fixture_reply" } });
  },
});
if (mode !== "socket") spool.bind({ click: bridge.clickCard, lookup: bridge.lookup, readsWithoutRoot: bridge.readsWithoutRoot, discardClaim: bridge.discardClaim, claim: bridge.claimDisposition, wait: bridge.waitDisposition, read: bridge.readDisposition, record: bridge.recordDisposition });
const previousAttempts = mode === "fail" ? bridge.readDisposition(id)?.attempts ?? 0 : 0;
await bridge.chat.initialize();
if (mode === "scan") writeFileSync(join(dir, "ready"), "1");
if (mode === "socket") await socket.dispatcher.invoke({ schema: "2.0", header: { ...event.header, event_type: "im.message.receive_v1" }, event: event.event });
const started = Date.now();
const deadline = started + 12000;
while (Date.now() < deadline) {
  const row = mode === "socket" ? undefined : bridge.readDisposition(id);
  if ((mode === "fail" && row?.state === "failed" && row.attempts > previousAttempts && (row.attempts < 2 || existsSync(join(spoolDir, "rejected", `${id}.json`)))) || (mode === "check" && Date.now() - started > 1500) || (mode === "fail-first" && !!bridge.lookup("om_u11_good") && row?.state === "failed" && Date.now() - started > 1500 && !existsSync(join(spoolDir, "processing", "om_u11_good.json"))) || (mode === "socket" && existsSync(join(dir, "replies"))) || (mode !== "socket" && mode !== "fail" && row?.state === "ingested" && !existsSync(join(spoolDir, "processing", `${id}.json`)))) break;
  await Bun.sleep(25);
}
const rows = (await bridge.team.channel("requests").messages()).messages;
writeFileSync(join(dir, `result-${mode}.json`), JSON.stringify({ rows, threads: bridge.list(), disposition: mode === "socket" ? null : bridge.readDisposition(id) }));
if (mode === "fail") process.exit(0);
await bridge.chat.shutdown();
await bridge.close();
