import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LarkChannel } from "@larksuite/channel";
import { openBridge } from "../../../src/lark/bridge.ts";
import { createSpoolChannelFactory } from "../../../src/lark/spool-channel.ts";

const [dir, mode, interruptedId] = process.argv.slice(2) as [string, string, string?];
const appId = "cli_fixture", chatId = "oc_fixture", botId = "ou_fixture_bot";
const repo = "fixture/product", issuePath = join(dir, "issue.json");
const rejectNetwork = () => { throw new Error("Unexpected network request in spool journey"); };
globalThis.fetch = Object.assign(async () => rejectNetwork(), { preconnect: rejectNetwork });
LarkChannel.prototype.connect = async function () {
  const channel = this as any;
  channel.botIdentity = { openId: botId };
  channel.safety.setBotIdentity(channel.botIdentity);
  channel.registerDispatcherHandlers();
};

const spool = createSpoolChannelFactory({ dir: join(dir, "spool") });
const bridge = openBridge({
  appId, chatId, appSecret: "fixture", stateDir: dir,
  ...(mode.startsWith("kickoff") && {
    githubRequester: "ou_fixture_user",
    deliveryStateDir: dir,
    deliveryBackend: { repo, advance: () => ({ state: "running", runId: "run_fixture" }) },
    tracker: {
      repo,
      find: () => null,
      create: (title: string, body: string) => {
        writeFileSync(issuePath, JSON.stringify({ title, body }));
        return `https://github.com/${repo}/issues/7`;
      },
      read: async () => {
        const issue = JSON.parse(readFileSync(issuePath, "utf8"));
        appendFileSync(join(dir, "verifications"), `${mode}\n`);
        if (mode === "kickoff-hold") await new Promise(() => {});
        return { ...issue, open: mode !== "kickoff-closed" };
      },
    },
  }),
  ...(mode === "privacy" && {
    grill: ({ request }) => {
      throw Object.assign(new Error("Fixture model failure"), { detail: `Model stderr echoed ${request}` });
    },
  }),
  channelFactory: (opts) => {
    const channel = spool(opts);
    const dispatcher = (channel as unknown as { dispatcher: { invoke: (envelope: any) => Promise<unknown> } }).dispatcher;
    const invoke = dispatcher.invoke.bind(dispatcher);
    dispatcher.invoke = (envelope) => {
      appendFileSync(join(dir, "dispatches"), `${envelope.event.message.message_id}\n`);
      return invoke(envelope);
    };
    return channel;
  },
  onDisposition: (id, state) => {
    if (id === interruptedId) {
      writeFileSync(join(dir, "interrupted-ack"), state);
      return;
    }
    spool.ack(id, state);
  },
  request: async (request) => {
    if (request.url.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "fixture" });
    return Response.json({ code: 0, data: { message_id: "om_fixture_ack", create_time: String(Date.now() - 1000) } });
  },
});
spool.bind({ lookup: bridge.lookup, read: bridge.readDisposition, record: bridge.recordDisposition });
const stop = new Promise<void>((resolve) => process.once("SIGTERM", () => resolve()));
await bridge.chat.initialize();
writeFileSync(join(dir, "ready"), "1");
await stop;
await bridge.chat.shutdown();
const board = await bridge.team.channel("requests").messages();
writeFileSync(join(dir, "board.json"), JSON.stringify(board.messages.map(({ text, re }) => ({ text, re }))));
await bridge.close();
