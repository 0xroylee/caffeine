import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Thread } from "chat";
import { openSlack } from "../../../plugins/slack/src/slack.ts";
import { githubTicketTracker } from "../../../packages/messaging/src/github.ts";
import type { Ticket, TicketTracker } from "../../../packages/messaging/src/contracts.ts";
import type { Tracker } from "../../../packages/messaging/src/github.ts";

test("Slack Socket Mode routes allowlisted threads to their configured trackers and existing queue", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-plugin-"));
  let stamp = 1000,
    posts = 0,
    githubCreates = 0,
    linearCreates = 0,
    launches = 0,
    linear: Ticket | undefined,
    link = false;
  const issues = new Map<string, { title: string; body: string; url: string }>();
  const selections: Array<[string, string, string | undefined, string | undefined]> = [];
  const github = (repo: string): Tracker => ({
    repo,
    async find(marker) {
      return (
        [...issues.values()].find((i) => i.body.includes(marker) && i.url.includes(repo))?.url ??
        null
      );
    },
    async create(title, body) {
      githubCreates++;
      const url = `https://github.com/${repo}/issues/${githubCreates}`;
      issues.set(url, { title, body, url });
      return url;
    },
    async read(id) {
      const i = issues.get(`https://github.com/${repo}/issues/${id}`);
      if (!i) throw new Error("missing");
      return { title: i.title, body: i.body, open: true };
    },
  });
  const linearTracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async find(marker) {
      return linear?.body.includes(marker) ? linear : null;
    },
    async create(title, body) {
      linearCreates++;
      return (linear = {
        id: "L1",
        url: "https://linear.app/acme/issue/ABC-1/x",
        title,
        body,
        state: "Todo",
        labels: [],
      });
    },
    async read() {
      return linear!;
    },
    async findGithubLink() {
      return link;
    },
    async linkGithub() {
      link = true;
    },
  };
  const config = {
    stateDir: join(root, "state"),
    deliveryStateDir: join(root, "delivery"),
    chats: [
      { channelId: "C1", requester: "U1", githubRepo: "acme/app", tracker: "github" as const },
      {
        channelId: "C2",
        requester: "U2",
        githubRepo: "acme/app",
        tracker: "linear" as const,
        linearTeamId: "team",
        linearApiKeyEnv: "FIXTURE_KEY",
      },
    ],
  };
  const tokens = { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" };
  const environment = { FIXTURE_KEY: "fixture" };
  // Pin each chat's real adapter identity before reopening with offline doubles.
  await openSlack(config, tokens, environment).close();
  const bridge = openSlack(
    config,
    tokens,
    environment,
    {
      github,
      ticket(kind, repo, team, key, gh) {
        expect(this.github).toBe(github);
        selections.push([kind, repo, team, key]);
        return kind === "linear" ? linearTracker : githubTicketTracker(repo, gh);
      },
      post: async () => ({ id: `posted-${++posts}`, timestamp: ++stamp }),
      backend: (repo) => ({
        repo,
        async advance() {
          launches++;
          return { state: "running", runId: "run-1" };
        },
      }),
    },
  );
  expect(selections).toEqual([
    ["github", "acme/app", undefined, undefined],
    ["linear", "acme/app", "team", "fixture"],
  ]);
  const stamps = new Map<string, number>();
  const send = async (channel: string, id: string, text: string, user: string, mention = false) => {
    const tid = `slack:${channel}:111.000001`;
    const rawText = (mention ? "<@UBOT> " : "") + text;
    const when = stamps.get(id) ?? ++stamp;
    stamps.set(id, when);
    await bridge.handle(
      { id: tid } as Thread,
      {
        id,
        text: rawText,
        raw: { text: rawText },
        isMention: mention,
        author: { userId: user, isMe: false, isBot: false, userName: user, fullName: user },
        metadata: { dateSent: new Date(when), edited: false },
        threadId: tid,
      } as Message,
    );
  };
  try {
    await send("C1", "unauth", "bad", "U2", true);
    expect(posts).toBe(0);
    await send("C1", "m1", "Improve search", "U1", true);
    await send("C1", "m2", "Search succeeds", "U1");
    await send("C1", "m3", "confirm", "U1");
    expect(githubCreates).toBe(1);
    expect(launches).toBe(0);
    await send("C1", "m4", "start delivery", "U1");
    expect(launches).toBe(1);
    await send("C2", "m5", "Improve catalog", "U2", true);
    await send("C2", "m6", "Catalog works", "U2");
    await send("C2", "m7", "confirm", "U2");
    expect(linearCreates).toBe(1);
    expect(githubCreates).toBe(1);
    await send("C2", "m8", "start delivery", "U2");
    expect(githubCreates).toBe(2);
    expect(launches).toBe(2);
    expect(link).toBe(true);
    await send("C2", "m8", "start delivery", "U2");
    expect(githubCreates).toBe(2);
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Slack falls back to the shared selector when an injected selector returns undefined", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-selector-fallback-"));
  let calls = 0;
  try {
    const bridge = openSlack(
      {
        stateDir: root,
        chats: [{ channelId: "C1", requester: "U1", githubRepo: "acme/app", tracker: "github" }],
      },
      { appToken: "fixture", botToken: "fixture" },
      {},
      {
        ticket() {
          calls++;
          return undefined;
        },
      },
    );
    expect(calls).toBe(1);
    await bridge.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pinned Slack SDK makes one HTTP attempt for an ambiguous post and preserves pending state", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-sdk-retry-"));
  let requests = 0,
    clock = 100_000;
  const github = (repo: string): Tracker => ({
    repo,
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async read() {
      throw new Error("unused");
    },
  });
  const config = {
    stateDir: join(root, "state"),
    chats: [
      { channelId: "C1", requester: "U1", githubRepo: "acme/app", tracker: "github" as const },
    ],
  };
  let bridge = openSlack(
    config,
    { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" },
    {},
    {
      github,
      now: () => clock,
      webClientAdapter: async (request) => {
        requests++;
        if (requests === 4) throw new Error("connection dropped after acceptance");
        const status = requests === 1 ? 500 : requests === 2 ? 429 : 200;
        return {
          status,
          statusText: "mock",
          data: status === 200 ? { ok: true, ts: "123.000001", channel: "C1" } : {},
          headers: status === 429 ? { "retry-after": "1" } : {},
          config: request,
          request: { path: "/api/chat.postMessage" },
        };
      },
    },
  );
  const tid = "slack:C1:111.000001",
    event = {
      id: "m1",
      text: "<@UBOT> Work",
      raw: { text: "<@UBOT> Work" },
      isMention: true,
      author: { userId: "U1", isMe: false, isBot: false, userName: "U1", fullName: "U1" },
      metadata: { dateSent: new Date(2000), edited: false },
      threadId: tid,
    } as Message;
  try {
    await bridge.handle({ id: tid } as Thread, event);
    expect(requests).toBe(1);
    await bridge.handle({ id: tid } as Thread, event);
    expect(requests).toBe(1);
    const other = {
      ...event,
      id: "m2",
      threadId: "slack:C1:222.000001",
      metadata: { dateSent: new Date(3000), edited: false },
    } as Message;
    await bridge.handle({ id: other.threadId } as Thread, other);
    expect(requests).toBe(2);
    await bridge.reconcile();
    clock += 999;
    await bridge.reconcile();
    expect(requests).toBe(2);
    clock++;
    await bridge.reconcile();
    expect(requests).toBe(3);
    const third = {
      ...event,
      id: "m3",
      threadId: "slack:C1:333.000001",
      metadata: { dateSent: new Date(4000), edited: false },
    } as Message;
    await bridge.handle({ id: third.threadId } as Thread, third);
    expect(requests).toBe(4);
    const fourth = {
      ...event,
      id: "m4",
      threadId: "slack:C1:444.000001",
      metadata: { dateSent: new Date(5000), edited: false },
    } as Message;
    await bridge.handle({ id: fourth.threadId } as Thread, fourth);
    expect(requests).toBe(5);
    const path = join(
      root,
      "state",
      createHash("sha256").update("slack:C1").digest("hex"),
      "plugin.sqlite",
    );
    const state = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = state
        .prepare("SELECT root,claimed,message_id FROM plugin_outbound ORDER BY root")
        .all();
      expect(rows).toHaveLength(4);
      expect(rows[0]!.message_id).toBeNull();
      expect(rows[1]!.message_id).toBe("123.000001");
      expect(rows[2]!.message_id).toBeNull();
      expect(rows[3]!.message_id).toBe("123.000001");
    } finally {
      state.close();
    }
    await bridge.close();
    bridge = openSlack(
      config,
      { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" },
      {},
      {
        github,
        webClientAdapter: async (request) => {
          requests++;
          return {
            status: 200,
            statusText: "mock",
            data: { ok: true, ts: "123.000001", channel: "C1" },
            headers: {},
            config: request,
            request: { path: "/api/chat.postMessage" },
          };
        },
      },
    );
    await bridge.handle({ id: tid } as Thread, event);
    expect(requests).toBe(5);
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const reviewedHead of ["unchanged", "changed"] as const)
  test(`Slack revalidates a rate-limited PR after restart: ${reviewedHead}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "slack-ticket-429-"));
    const calls: string[] = [];
    const texts: string[] = [];
    let requests = 0,
      stamp = Date.now(),
      clock = 10_000,
      creates = 0,
      launches = 0;
    let issue: { title: string; body: string; url: string } | undefined;
    const github = (repo: string): Tracker => ({
      repo,
      async find(marker) {
        return issue?.body.includes(marker) ? issue.url : null;
      },
      async create(title, body) {
        creates++;
        issue = { title, body, url: `https://github.com/${repo}/issues/1` };
        return issue.url;
      },
      async read() {
        return { title: issue!.title, body: issue!.body, open: true };
      },
    });
    const config = {
      stateDir: join(root, "state"),
      deliveryStateDir: join(root, "delivery"),
      chats: [
        { channelId: "C1", requester: "U1", githubRepo: "acme/app", tracker: "github" as const },
      ],
    };
    const dependencies: NonNullable<Parameters<typeof openSlack>[3]> = {
      github,
      now: () => clock,
      backend: (repo) => ({
        repo,
        async advance() {
          launches++;
          if (launches >= 3 && reviewedHead === "changed")
            return { state: "blocked", runId: "run", reason: "Reviewed head changed" };
          return launches === 1
            ? { state: "running", runId: "run" }
            : { state: "review-ready", runId: "run", prUrl: "https://github.com/acme/app/pull/2" };
        },
      }),
      webClientAdapter: async (request) => {
        requests++;
        const method = request.url!.split("/").at(-1)!;
        calls.push(method);
        const params = new URLSearchParams(String(request.data));
        texts.push(params.get("text") ?? "");
        const ts = method === "chat.update" ? params.get("ts") : ((stamp + 1000) / 1000).toFixed(6);
        const rejected = requests === 3 || requests === 6;
        return {
          status: rejected ? 429 : 200,
          statusText: "mock",
          data: rejected ? {} : { ok: true, ts, channel: "C1" },
          headers: rejected ? { "retry-after": "1" } : {},
          config: request,
          request: { path: "/api/" + method },
        };
      },
    };
    let bridge = openSlack(
      config,
      { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" },
      {},
      dependencies,
    );
    const tid = "slack:C1:111.000001";
    const send = async (id: string, text: string, mention = false) => {
      stamp += 10_000;
      const raw = (mention ? "<@UBOT> " : "") + text;
      await bridge.handle(
        { id: tid } as Thread,
        {
          id,
          text: raw,
          raw: { text: raw },
          isMention: mention,
          author: { userId: "U1", isMe: false, isBot: false, userName: "U1", fullName: "U1" },
          metadata: { dateSent: new Date(stamp), edited: false },
          threadId: tid,
        } as Message,
      );
    };
    try {
      await send("root", "Fix search", true);
      await send("answer", "Search works");
      await send("confirm", "confirm");
      expect(creates).toBe(1);
      expect(requests).toBe(3);
      expect(launches).toBe(0);
      await bridge.close();
      bridge = openSlack(
        config,
        { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" },
        {},
        dependencies,
      );
      clock += 999;
      await bridge.reconcile();
      expect(requests).toBe(3);
      expect(launches).toBe(0);
      clock++;
      await bridge.reconcile();
      expect(requests).toBe(4);
      expect(creates).toBe(1);
      await send("start", "start delivery");
      expect(launches).toBe(1);
      expect(creates).toBe(1);
      await bridge.reconcile();
      expect(creates).toBe(1);
      expect(launches).toBe(1);
      expect(calls).toEqual([
        "chat.postMessage",
        "chat.postMessage",
        "chat.postMessage",
        "chat.postMessage",
        "chat.update",
      ]);
      const db = new DatabaseSync(
        join(
          config.stateDir,
          createHash("sha256").update("slack:C1").digest("hex"),
          "plugin.sqlite",
        ),
      );
      try {
        db.prepare("UPDATE implementation_jobs SET next_at=0 WHERE root=?").run(tid);
        const status = () =>
          db.prepare("SELECT final_notice FROM implementation_jobs WHERE root=?").get(tid)
            ?.final_notice;
        await bridge.reconcile();
        expect(status()).toBe("pending");
        await bridge.close();
        bridge = openSlack(
          config,
          { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" },
          {},
          dependencies,
        );
        clock += 1000;
        await bridge.reconcile();
        await bridge.reconcile();
        expect(calls.slice(5)).toEqual(["chat.update", "chat.update"]);
        expect(status()).toBe("sent");
        expect(creates).toBe(1);
        expect(launches).toBe(3);
        expect(texts[5]).toContain("pull/2");
        if (reviewedHead === "changed") {
          expect(texts[6]).toContain("Reviewed head changed");
          expect(texts[6]).not.toContain("pull/2");
          expect(
            db
              .prepare(
                "SELECT * FROM plugin_outbound WHERE root=? AND event='implementation-pr-v1'",
              )
              .get(tid),
          ).toBeUndefined();
        } else expect(texts[6]).toContain("pull/2");
      } finally {
        db.close();
      }
    } finally {
      await bridge.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

test("a newer summary cancels an older rate-limited Slack summary before its retry", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-stale-rate-"));
  let requests = 0,
    stamp = Date.now(),
    clock = 10_000,
    creates = 0;
  let issue: { title: string; body: string; url: string } | undefined;
  const github = (repo: string): Tracker => ({
    repo,
    async find(marker) {
      return issue?.body.includes(marker) ? issue.url : null;
    },
    async create(title, body) {
      creates++;
      issue = { title, body, url: `https://github.com/${repo}/issues/1` };
      return issue.url;
    },
    async read() {
      return { title: issue!.title, body: issue!.body, open: true };
    },
  });
  const config = {
    stateDir: join(root, "state"),
    chats: [
      { channelId: "C1", requester: "U1", githubRepo: "acme/app", tracker: "github" as const },
    ],
  };
  const bridge = openSlack(
    config,
    { appToken: "fixture", botToken: "fixture", botUserId: "UBOT" },
    {},
    {
      github,
      now: () => clock,
      webClientAdapter: async (request) => {
        requests++;
        const rejected = requests === 2;
        return {
          status: rejected ? 429 : 200,
          statusText: "mock",
          data: rejected ? {} : { ok: true, ts: ((stamp + 1000) / 1000).toFixed(6), channel: "C1" },
          headers: rejected ? { "retry-after": "1" } : {},
          config: request,
          request: { path: "/api/chat.postMessage" },
        };
      },
    },
  );
  const tid = "slack:C1:111.000001";
  const send = async (id: string, text: string, mention = false) => {
    stamp += 10_000;
    const raw = (mention ? "<@UBOT> " : "") + text;
    await bridge.handle(
      { id: tid } as Thread,
      {
        id,
        text: raw,
        raw: { text: raw },
        isMention: mention,
        author: { userId: "U1", isMe: false, isBot: false, userName: "U1", fullName: "U1" },
        metadata: { dateSent: new Date(stamp), edited: false },
        threadId: tid,
      } as Message,
    );
  };
  try {
    await send("root", "Fix search", true);
    await send("old", "Old acceptance");
    await send("new", "New acceptance");
    expect(requests).toBe(3);
    clock += 1000;
    await bridge.reconcile();
    expect(requests).toBe(3);
    await send("confirm", "confirm");
    expect(creates).toBe(1);
    expect(issue!.body).toContain("New acceptance");
    expect(issue!.body).not.toContain("Old acceptance");
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});
