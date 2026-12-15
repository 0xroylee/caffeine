import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { durableTransport } from "../../src/plugins/outbound.ts";

test("an uncertain Slack post is pending across restart and cannot be sent twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-send-")),
    path = join(dir, "state.sqlite");
  let calls = 0;
  let db = new DatabaseSync(path),
    transport = durableTransport(db, async () => {
      calls++;
      throw new Error("reply lost after acceptance");
    });
  try {
    expect((await transport.send("thread", "event", "message")).state).toBe("pending");
    db.close();
    db = new DatabaseSync(path);
    transport = durableTransport(db, async () => {
      calls++;
      return { id: "second", timestamp: 5 };
    });
    expect((await transport.send("thread", "event", "message")).state).toBe("pending");
    expect(calls).toBe(1);
    await expect(transport.send("thread", "event", "different")).rejects.toThrow("different text");
    expect((await transport.send("thread", "other", "message")).state).toBe("sent");
    expect(calls).toBe(2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only explicit HTTP 429 is retried after its delay, with a durable finite limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-rate-")),
    path = join(dir, "state.sqlite");
  let calls = 0,
    clock = 1000;
  const reject = async () => {
    calls++;
    throw Object.assign(new Error("rate limited"), {
      code: "slack_webapi_rate_limited_error",
      retryAfter: 2,
    });
  };
  let db = new DatabaseSync(path),
    transport = durableTransport(db, reject, () => clock);
  try {
    expect((await transport.send("thread", "event", "message")).state).toBe("pending");
    expect(calls).toBe(1);
    clock = 2999;
    await transport.retryDue();
    await transport.send("thread", "event", "message");
    expect(calls).toBe(1);
    db.close();
    db = new DatabaseSync(path);
    transport = durableTransport(db, reject, () => clock);
    clock = 3000;
    await transport.retryDue();
    expect(calls).toBe(2);
    clock = 4999;
    await transport.retryDue();
    expect(calls).toBe(2);
    clock = 5000;
    await transport.retryDue();
    expect(calls).toBe(3);
    clock = 100_000;
    await transport.retryDue();
    await transport.send("thread", "event", "message");
    expect(calls).toBe(3);
    expect(transport.receipt("thread", "event")).toBe("pending");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a status or malformed delay without the SDK's explicit 429 proof remains ambiguous", async () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0,
    now = 1000;
  const transport = durableTransport(
    db,
    async (_root, text) => {
      calls++;
      if (text === "status") throw Object.assign(new Error("unknown"), { statusCode: 429 });
      throw Object.assign(new Error("bad retry-after"), {
        code: "slack_webapi_rate_limited_error",
        retryAfter: 0,
      });
    },
    () => now,
  );
  try {
    await transport.send("r", "a", "status");
    await transport.send("r", "b", "delay");
    now += 100_000;
    await transport.retryDue();
    expect(calls).toBe(2);
    expect(transport.receipt("r", "a")).toBe("pending");
    expect(transport.receipt("r", "b")).toBe("pending");
  } finally {
    db.close();
  }
});

test("a rate-limited summary is retried and its receipt enables only a later confirmation", async () => {
  const { createPluginFlow } = await import("../../src/plugins/flow.ts");
  const db = new DatabaseSync(":memory:");
  let now = 1000,
    stamp = 2000,
    summaries = 0,
    creates = 0;
  const transport = durableTransport(
    db,
    async (_root, text) => {
      if (text.startsWith("Brief:")) {
        summaries++;
        if (summaries === 1)
          throw Object.assign(new Error("429"), {
            code: "slack_webapi_rate_limited_error",
            retryAfter: 1,
          });
      }
      return { id: `sent-${++stamp}`, timestamp: stamp };
    },
    () => now,
  );
  const tracker = {
    kind: "github" as const,
    project: "acme/app",
    async find() {
      return null;
    },
    async create(title: string, body: string) {
      creates++;
      return {
        id: "1",
        url: "https://github.com/acme/app/issues/1",
        title,
        body,
        state: "open",
        labels: [],
      };
    },
    async read() {
      throw new Error("unused");
    },
  };
  const github = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async read() {
      throw new Error("unused");
    },
  };
  const flow = createPluginFlow({
    db,
    settings: { requester: "user", namespace: "test", githubRepo: "acme/app" },
    tracker,
    github,
    transport,
    receipt: transport.receipt,
  });
  const msg = (id: string, text: string) => ({
    root: "root",
    id,
    text,
    user: "user",
    timestamp: ++stamp,
    mention: true,
  });
  try {
    await flow.handle(msg("root", "Fix it"));
    await flow.handle(msg("answer", "Works"));
    await flow.handle(msg("early", "confirm"));
    expect(creates).toBe(0);
    now += 999;
    await transport.retryDue(flow.retryOutbound);
    await flow.reconcile();
    expect(summaries).toBe(1);
    now++;
    await transport.retryDue(flow.retryOutbound);
    await flow.reconcile();
    expect(summaries).toBe(2);
    await flow.handle(msg("confirm", "confirm"));
    expect(creates).toBe(1);
  } finally {
    await flow.close();
    db.close();
  }
});
