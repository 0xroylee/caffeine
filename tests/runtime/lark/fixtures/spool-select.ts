import { mock } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, mode] = process.argv.slice(2) as [string, string];
const sdk = await import("@larksuite/channel");
const realFactory = sdk.createLarkChannel;
const calls: unknown[] = [];
mock.module("@larksuite/channel", () => ({ ...sdk, createLarkChannel: (opts: Parameters<typeof realFactory>[0]) => {
  calls.push(opts.transport);
  writeFileSync(join(dir, "websocket-factory"), String(opts.transport));
  return realFactory(opts);
} }));
sdk.LarkChannel.prototype.connect = async function () {
  writeFileSync(join(dir, "sdk-connect"), "1");
  const channel = this as any;
  channel.botIdentity = { openId: "ou_fixture_bot" };
  channel.safety.setBotIdentity(channel.botIdentity);
  channel.registerDispatcherHandlers();
};
const actual = await import("../../../../plugins/lark/src/bridge.ts");
const realOpenBridge = actual.openBridge;
let bridge: ReturnType<typeof actual.openBridge> | undefined;
mock.module("../../../../plugins/lark/src/bridge.ts", () => ({ ...actual, openBridge: (opts: Parameters<typeof actual.openBridge>[0]) => {
  bridge = realOpenBridge({ ...opts, request: async (req) => req.url.includes("tenant_access_token")
    ? Response.json({ code: 0, tenant_access_token: "fixture" })
    : Response.json({ code: 0, data: { message_id: "om_ack_fixture" } }) });
  return bridge;
} }));
process.env.LARK_APP_ID = "cli_fixture";
process.env.LARK_APP_SECRET = "fixture";
process.env.CAFFEINE_LARK_CHAT_ID = "oc_fixture";
process.env.CAFFEINE_LARK_STATE = dir;
if (mode === "spool" || mode === "trust") process.env.CAFFEINE_LARK_SOURCE = `spool:${join(dir, "spool")}`;
else delete process.env.CAFFEINE_LARK_SOURCE;
process.argv = [process.execPath, "cli.mjs", "listen"];
let ready = false;
const log = console.log;
console.log = (...args) => {
  log(...args);
  if (typeof args[0] === "string" && args[0].startsWith("Listening for mentions")) {
    ready = true;
    writeFileSync(join(dir, "listener-ready"), "1");
  }
};
const deadline = Date.now() + 10000;
const timer = setInterval(() => {
  if (ready && bridge && (mode === "trust" || mode === "default" || (mode === "spool" && bridge.lookup("om_u11_select")))) {
    writeFileSync(join(dir, "selection.json"), JSON.stringify({ calls, intake: !!bridge.lookup("om_u11_select"), ws: !!bridge.adapter._getChannel()?.rawWsClient }));
    clearInterval(timer);
    process.kill(process.pid, "SIGTERM");
  } else if (Date.now() > deadline) { clearInterval(timer); process.exit(4); }
}, 25);
try { await import("../../../../plugins/lark/src/cli-main.ts"); }
finally { clearInterval(timer); console.log = log; }
