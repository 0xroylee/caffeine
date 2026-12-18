import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBridge } from "../../../plugins/lark/src/bridge.ts";
import type { Ticket, TicketTracker } from "../../../packages/messaging/src/contracts.ts";
import type { Tracker } from "../../../packages/messaging/src/github.ts";

test("Lark Linear mode uses the same confirmed brief and GitHub delivery queue", async () => {
  const root = mkdtempSync(join(tmpdir(), "lark-linear-"));
  let stamp = 1000,
    ticket: Ticket | undefined,
    gh: { title: string; body: string; url: string } | undefined,
    linearCreates = 0,
    githubCreates = 0,
    launches = 0,
    linked = false;
  const callbacks = new Map<string, (payload: unknown) => Promise<void> | void>(),
    pending: Promise<unknown>[] = [],
    outbound: string[] = [];
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async find(marker) {
      return ticket?.body.includes(marker) ? ticket : null;
    },
    async create(title, body) {
      linearCreates++;
      return (ticket = {
        id: "L1",
        url: "https://linear.app/acme/issue/ABC-1/x",
        title,
        body,
        state: "Todo",
        labels: [],
      });
    },
    async read() {
      return ticket!;
    },
    async findGithubLink() {
      return linked;
    },
    async linkGithub() {
      linked = true;
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find(marker) {
      return gh?.body.includes(marker) ? gh.url : null;
    },
    async create(title, body) {
      githubCreates++;
      gh = { title, body, url: "https://github.com/acme/app/issues/12" };
      return gh.url;
    },
    async read() {
      return { title: gh!.title, body: gh!.body, open: true };
    },
  };
  const bridge = openBridge({
    appId: "app",
    appSecret: "fixture",
    chatId: "group",
    stateDir: root,
    githubRequester: "user",
    tracker: github,
    plugin: {
      settings: { requester: "user", namespace: "lark:app:group", githubRepo: "acme/app" },
      tracker,
    },
    deliveryStateDir: join(root, "deliveries"),
    deliveryBackend: {
      repo: "acme/app",
      async advance() {
        launches++;
        return { state: "running", runId: "run" };
      },
    },
    channelFactory: () =>
      ({
        on: (k: string, fn: (payload: unknown) => Promise<void> | void) => callbacks.set(k, fn),
        connect: async () => {},
        disconnect: async () => {},
        botIdentity: { openId: "bot" },
      }) as never,
    request: async (req) => {
      if (new URL(req.url).pathname.includes("tenant_access_token"))
        return Response.json({ code: 0, tenant_access_token: "fixture" });
      const body = (await req.json()) as { content: string };
      outbound.push(JSON.parse(body.content).text);
      return Response.json({
        code: 0,
        data: { message_id: `ack-${outbound.length}`, create_time: String(++stamp) },
      });
    },
  });
  const processMessage = bridge.chat.processMessage.bind(bridge.chat);
  bridge.chat.processMessage = (...args) => {
    const p = processMessage(...args);
    pending.push(p);
    return p;
  };
  async function emit(id: string, text: string, user = "user", rootId?: string) {
    await callbacks.get("message")!({
      chatId: "group",
      messageId: id,
      rootId,
      senderId: user,
      content: text,
      chatType: "group",
      rawContentType: "text",
      mentionedBot: true,
      createTime: ++stamp,
      mentions: [],
      resources: [],
    });
    await Promise.all(pending.splice(0));
  }
  try {
    await bridge.chat.initialize();
    await emit("bad", "Do this", "other");
    expect(outbound).toHaveLength(0);
    await emit("root", "Fix catalog");
    await emit("criteria", "Catalog works", "user", "root");
    await emit("confirm", "confirm", "user", "root");
    expect(linearCreates).toBe(1);
    expect(githubCreates).toBe(0);
    expect(launches).toBe(0);
    expect(bridge.issueUrl("root")).toContain("linear.app");
    await emit("start", "start delivery", "user", "root");
    expect(githubCreates).toBe(1);
    expect(launches).toBe(1);
    expect(linked).toBe(true);
    expect(bridge.deliveryStatus("root")?.issueUrl).toBe("https://github.com/acme/app/issues/12");
    expect(outbound.some((text) => text.includes("Ticket filed"))).toBe(true);
    await emit("existing", "釐清 " + ticket!.url);
    expect(bridge.issueUrl("existing")).toBe(ticket!.url);
    await emit("prefixed", "開始實作 ABC-1");
    expect(bridge.issueUrl("prefixed")).toBe(ticket!.url);
    expect(launches).toBe(1);
    expect(linearCreates).toBe(1);
  } finally {
    await bridge.chat.shutdown();
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});
