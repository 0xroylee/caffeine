import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LarkChannel } from "@larksuite/channel";
import { openBridge } from "../../../../plugins/lark/src/bridge.ts";
import { createSpoolChannelFactory } from "../../../../plugins/lark/src/spool-channel.ts";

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
let replyCount = 0;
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
        const open = mode !== "kickoff-closed" && mode !== "kickoff-closed-hold";
        if (mode === "kickoff-closed-hold") { writeFileSync(join(dir, "closed-observed"), JSON.stringify({ open })); await new Promise(() => {}); }
        if (mode === "kickoff-hold") await new Promise(() => {});
        return { ...issue, open };
      },
    },
  }),
  ...(mode === "cards" && {
    cards: true,
    grill: () => ({ questions: [{ question: "想新增什麼？", options: [
      { title: "新增商品", detail: "販售 T-shirt" }, { title: "新增功能", detail: "讓客人自訂印字" },
    ] }] }),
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
    if (request.method === "PUT") {
      const id = new URL(request.url).pathname.split("/").at(-1);
      if (!id?.startsWith("om_fixture_ack_")) throw new Error("Unknown message to edit");
      return Response.json({ code: 0, data: { message_id: id, update_time: String(Date.now() - 1000) } });
    }
    if (request.method === "PATCH") {
      appendFileSync(join(dir, "patches"), `${JSON.stringify({ url: request.url, body: await request.json() })}\n`);
      return Response.json({ code: 0, data: {} });
    }
    appendFileSync(join(dir, "replies"), `${JSON.stringify(await request.json())}\n`);
    return Response.json({ code: 0, data: { message_id: `om_fixture_ack_${++replyCount}`, create_time: String(Date.now() - 1000) } });
  },
});
spool.bind({ click: bridge.clickCard, lookup: bridge.lookup, readsWithoutRoot: bridge.readsWithoutRoot, discardClaim: bridge.discardClaim, claim: bridge.claimDisposition, wait: bridge.waitDisposition, read: bridge.readDisposition, record: bridge.recordDisposition });
const stop = new Promise<void>((resolve) => process.once("SIGTERM", () => resolve()));
await bridge.chat.initialize();
writeFileSync(join(dir, "ready"), "1");
await stop;
await bridge.chat.shutdown();
const board = await bridge.team.channel("requests").messages();
writeFileSync(join(dir, "board.json"), JSON.stringify(board.messages.map(({ text, re }) => ({ text, re }))));
await bridge.close();
