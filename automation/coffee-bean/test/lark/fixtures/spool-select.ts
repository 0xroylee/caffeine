import { mock } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, mode] = process.argv.slice(2) as [string, string];
const sdk = await import("@larksuite/channel");
const realFactory = sdk.createLarkChannel;
const calls: unknown[] = [];
mock.module("@larksuite/channel", () => ({ ...sdk, createLarkChannel: (opts: any) => { calls.push(opts.transport); return realFactory(opts); } }));
sdk.LarkChannel.prototype.connect = async function () {
  const channel = this as any;
  channel.botIdentity = { openId: "ou_fixture_bot" };
  channel.safety.setBotIdentity(channel.botIdentity);
  channel.registerDispatcherHandlers();
};
const actual = await import("../../../src/lark/bridge.ts");
const realOpenBridge = actual.openBridge;
let bridge: ReturnType<typeof actual.openBridge> | undefined;
mock.module("../../../src/lark/bridge.ts", () => ({ ...actual, openBridge: (opts: Parameters<typeof actual.openBridge>[0]) => {
  bridge = realOpenBridge({ ...opts, request: async (req) => req.url.includes("tenant_access_token")
    ? Response.json({ code: 0, tenant_access_token: "fixture" })
    : Response.json({ code: 0, data: { message_id: "om_ack_fixture" } }) });
  return bridge;
} }));
process.env.LARK_APP_ID = "cli_fixture";
process.env.LARK_APP_SECRET = "fixture";
process.env.COFFEE_LARK_CHAT_ID = "oc_fixture";
process.env.COFFEE_LARK_STATE = dir;
if (mode === "spool" || mode === "trust") process.env.COFFEE_LARK_SOURCE = `spool:${join(dir, "spool")}`;
else delete process.env.COFFEE_LARK_SOURCE;
process.argv = [process.execPath, "cli.mjs", "listen"];
const deadline = Date.now() + 10000;
const timer = setInterval(() => {
  if (mode === "trust" && bridge?.adapter._getChannel()) {
    writeFileSync(join(dir, "selection.json"), JSON.stringify({ calls, ws: !!bridge.adapter._getChannel()?.rawWsClient }));
    clearInterval(timer);
    process.kill(process.pid, "SIGTERM");
  } else if (bridge && (mode === "spool" ? bridge.lookup("om_u11_select") : mode === "default" && calls.length === 1)) {
    writeFileSync(join(dir, "selection.json"), JSON.stringify({ calls, intake: !!bridge.lookup("om_u11_select"), ws: !!bridge.adapter._getChannel()?.rawWsClient }));
    clearInterval(timer);
    process.kill(process.pid, "SIGTERM");
  } else if (Date.now() > deadline) { clearInterval(timer); process.exit(4); }
}, 25);
try { await import("../../../src/lark/cli-main.ts"); } finally { clearInterval(timer); }
