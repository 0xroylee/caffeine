import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { durableTransport } from "@caffeine/messaging/outbound";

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

test("English delivery copy reuses the previous invitation receipt", async () => {
  const db = new DatabaseSync(":memory:");
  const posts: string[] = [];
  const transport = durableTransport(db, async (_root, text) => {
    posts.push(text);
    return { id: "invitation", timestamp: 10 };
  });
  try {
    const event = "implementation-guidance-v1";
    const previous = "如需我實作、驗證並建立 PR，請在此討論串回「開始實作」。";
    const current = "To request implementation, verification, and a PR, reply “start delivery” in this thread.";
    await transport.send("thread", event, previous);
    expect(await transport.send("thread", event, current)).toEqual({
      state: "sent", messageId: "invitation", sentAt: 10,
    });
    expect(posts).toEqual([previous]);
  } finally {
    db.close();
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

test("a rejected PR is exposed as unsent only when due and a blocker clears its old body", async () => {
  const db = new DatabaseSync(":memory:");
  let now = 1000,
    posts = 0;
  const sent: string[] = [];
  const transport = durableTransport(
    db,
    async (_root, text) => {
      posts++;
      sent.push(text);
      if (posts === 1)
        throw Object.assign(new Error("429"), {
          code: "slack_webapi_rate_limited_error",
          retryAfter: 1,
        });
      return { id: `p${posts}`, timestamp: now };
    },
    () => now,
  );
  try {
    await transport.send("r", "implementation-pr-v1", "Old PR");
    expect(transport.receipt("r", "implementation-pr-v1")).toBe("pending");
    now += 1000;
    expect(transport.receipt("r", "implementation-pr-v1")).toBeNull();
    await transport.retryDue();
    expect(posts).toBe(1);
    await transport.send("r", "implementation-blocked-head", "Head changed");
    expect(
      db
        .prepare("SELECT * FROM plugin_outbound WHERE root='r' AND event='implementation-pr-v1'")
        .get(),
    ).toBeUndefined();
    await transport.send("r", "implementation-pr-v1", "New verified PR");
    expect(sent).toEqual(["Old PR", "Head changed", "New verified PR"]);
  } finally {
    db.close();
  }
});

for (const updated of ["implementation-pr-v1", "implementation-blocked-head"]) {
  test(`${updated} supersedes a rate-limited blocker after recovery`, async () => {
    const db = new DatabaseSync(":memory:");
    let now = 1000;
    const sent: string[] = [];
    const transport = durableTransport(db, async (_root, text) => {
      sent.push(text);
      if (sent.length === 1) throw Object.assign(new Error("429"), {
        code: "slack_webapi_rate_limited_error", retryAfter: 1,
      });
      return { id: "receipt", timestamp: now };
    }, () => now);
    try {
      await transport.send("r", "implementation-blocked-review", "Blocked");
      const latest = updated === "implementation-pr-v1" ? "Verified" : "Head changed";
      if (updated === "implementation-pr-v1") await transport.send("r", updated, latest);
      now += 1000;
      await transport.retryDue(async (_root, _event, retry) => {
        await transport.send("r", updated, latest);
        await retry();
        return true;
      });
      await transport.retryDue();
      expect(sent).toEqual(["Blocked", latest]);
    } finally {
      db.close();
    }
  });
}

for (const superseded of [false, true]) {
  test(`due blocker retry follows the ${superseded ? "new" : "current"} queue reason`, async () => {
    const { createPluginFlow } = await import("@caffeine/messaging/flow");
    const db = new DatabaseSync(":memory:");
    const stateDir = mkdtempSync(join(tmpdir(), "blocker-retry-"));
    let now = 1000;
    const posts: string[] = [];
    const transport = durableTransport(db, async (_root, text) => {
      posts.push(text);
      if (posts.length === 1) throw Object.assign(new Error("429"), {
        code: "slack_webapi_rate_limited_error", retryAfter: 1,
      });
      return { id: "notice", timestamp: now };
    }, () => now);
    const repo = "org/repo", issue = `https://github.com/${repo}/issues/1`;
    const flow = createPluginFlow({
      db, stateDir,
      settings: { requester: "u", namespace: "n", githubRepo: repo },
      tracker: { kind: "github", project: repo } as any,
      github: { repo, read: async () => { throw new Error("unexpected read"); } } as any,
      backend: { repo, advance: async () => { throw new Error("unexpected advance"); } },
      transport, receipt: transport.receipt,
    });
    try {
      db.prepare("INSERT INTO plugin_threads(root,requester,title,request,accepted,confirmed,ticket_id,ticket_url,github_url,guide_id) VALUES('r','u','t','req','accepted',1,'1',?,?,'g')").run(issue, issue);
      db.prepare("INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,start_notice,reason) VALUES('r',?,'req','accepted','blocked','run','sent','Review mismatch')").run(issue);
      await flow.reconcile();
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain("Review mismatch");
      if (superseded) db.exec("UPDATE implementation_jobs SET reason='Head changed',notified=0,final_notice=NULL WHERE root='r'");
      now += 1000;
      db.exec("UPDATE implementation_jobs SET next_at=0 WHERE root='r'");
      await transport.retryDue(flow.retryOutbound);
      expect(posts).toHaveLength(1); // Only the queue may send a blocker retry.
      await flow.reconcile();
      expect(posts).toHaveLength(2);
      expect(posts[1]).toContain(superseded ? "Head changed" : "Review mismatch");
      expect(flow.status("r")?.reason).toBe(superseded ? "Head changed" : "Review mismatch");
    } finally {
      await flow.close();
      db.close();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
}

test("an ambiguous PR failure is never cleared or retried by a blocker", async () => {
  const db = new DatabaseSync(":memory:");
  let posts = 0;
  const transport = durableTransport(db, async () => {
    posts++;
    throw new Error("unknown outcome");
  });
  try {
    await transport.send("r", "implementation-pr-v1", "Old PR");
    await transport.send("r", "implementation-blocked-head", "Head changed");
    await transport.retryDue();
    expect(transport.receipt("r", "implementation-pr-v1")).toBe("pending");
    await expect(transport.send("r", "implementation-pr-v1", "New PR")).rejects.toThrow(
      "different text",
    );
    expect(posts).toBe(2);
  } finally {
    db.close();
  }
});

test("a superseded rejected PR is dropped and a newly verified PR can be sent", async () => {
  const db = new DatabaseSync(":memory:");
  let now = 1000,
    calls = 0;
  const transport = durableTransport(
    db,
    async () => {
      calls++;
      if (calls === 1)
        throw Object.assign(new Error("429"), {
          code: "slack_webapi_rate_limited_error",
          retryAfter: 1,
        });
      return { id: "p2", timestamp: now };
    },
    () => now,
  );
  try {
    await transport.send("r", "implementation-pr-v1", "Old PR");
    now += 1000;
    await transport.retryDue(async () => false);
    expect(calls).toBe(1);
    expect(transport.receipt("r", "implementation-pr-v1")).toBeNull();
    expect((await transport.send("r", "implementation-pr-v1", "New PR")).state).toBe("sent");
  } finally {
    db.close();
  }
});

test("a rate-limited summary is retried and its receipt enables only a later confirmation", async () => {
  const { createPluginFlow } = await import("@caffeine/messaging/flow");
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

test("progress edits the original ticket after restart, keeps the issue link and never replays a stale start", async () => {
  const db = new DatabaseSync(":memory:");
  const posts: string[] = [],
    edits: string[] = [];
  let clock = 100,
    limited = true;
  const connect = () =>
    durableTransport(
      db,
      async (_root, text) => {
        posts.push(text);
        return { id: "post-" + posts.length, timestamp: clock };
      },
      () => clock,
      async (_root, id, text) => {
        edits.push(id + " " + text);
        if (limited) {
          limited = false;
          throw Object.assign(new Error("rate limit"), {
            code: "slack_webapi_rate_limited_error",
            retryAfter: 2,
          });
        }
        return id;
      },
    );
  try {
    let transport = connect();
    const issue = "https://github.com/org/app/issues/12";
    await transport.send(
      "root",
      "ticket-filed-r",
      "Ticket filed: " + issue + "\nTo start, reply in this thread",
    );
    expect((await transport.send("root", "implementation-start-v1", "Started")).state).toBe(
      "pending",
    );
    transport = connect();
    const pr = "Ready https://github.com/org/app/pull/13";
    expect((await transport.send("root", "implementation-pr-v1", pr)).messageId).toBe("post-1");
    clock += 3000;
    await transport.retryDue();
    await transport.send("root", "implementation-pr-v1", pr);
    expect(posts).toHaveLength(1);
    expect(edits).toHaveLength(2);
    expect(edits.at(-1)).toBe("post-1 Ticket filed: " + issue + "\n" + pr);
    await transport.send("another", "implementation-start-v1", "Running");
    await transport.send("another", "implementation-blocked-reason", "Blocked");
    expect(edits.at(-1)).toBe("post-2 Blocked");
  } finally {
    db.close();
  }
});

test("restored jobs keep the original notice without an anchor and preserve Linear ticket context", async () => {
  const db = new DatabaseSync(":memory:");
  const posts: string[] = [],
    edits: string[] = [];
  db.exec(`CREATE TABLE implementation_jobs(root TEXT PRIMARY KEY, issue_url TEXT);
    INSERT INTO implementation_jobs VALUES
      ('old','https://github.com/org/app/issues/12'),
      ('linear','https://github.com/org/app/issues/13')`);
  const transport = durableTransport(
    db,
    async (_root, text) => {
      posts.push(text);
      return { id: `post-${posts.length}`, timestamp: 100 };
    },
    () => 100,
    async (_root, _id, text) => {
      edits.push(text);
      return _id;
    },
  );
  try {
    const notice = "Ready https://github.com/org/app/pull/14";
    await transport.send("old", "implementation-pr-v1", notice);
    await transport.send("old", "implementation-pr-v1", notice);
    expect(posts).toEqual([notice]);
    await transport.send(
      "linear",
      "ticket-filed-event",
      "Ticket filed: https://linear.app/team/issue/ABC-1",
    );
    await transport.send("linear", "ticket-changed-event", "Review the modified ticket");
    expect(edits.pop()).toBe(
      "Ticket filed: https://linear.app/team/issue/ABC-1\nReview the modified ticket",
    );
    const renewed = "Ticket linked: https://linear.app/team/issue/ABC-1";
    await transport.send("linear", "ticket-filed-renewed", renewed);
    expect(edits.pop()).toBe(renewed);
    expect(posts).toHaveLength(2);
    await transport.send("linear", "implementation-pr-v1", notice);
    expect(edits).toEqual([
      "Ticket linked: https://linear.app/team/issue/ABC-1\nhttps://github.com/org/app/issues/13\n" +
        notice,
    ]);
  } finally {
    db.close();
  }
});

test("only a definite edit refusal permits a new progress post", async () => {
  for (const refused of [true, false]) {
    const db = new DatabaseSync(":memory:");
    let calls = 0,
      edits = 0;
    const connect = () =>
      durableTransport(
        db,
        async () => ({ id: String(++calls), timestamp: 5 }),
        () => 10,
        async () => {
          edits++;
          if (!refused) throw new Error("lost response");
          return null;
        },
      );
    try {
      const t = connect();
      await t.send("root", "implementation-start-v1", "Started");
      await t.send("root", "implementation-pr-v1", "Verified");
      const repeat = await connect().send("root", "implementation-pr-v1", "Verified");
      expect(repeat.state).toBe(refused ? "sent" : "pending");
      expect(edits).toBe(1);
      expect(calls).toBe(refused ? 2 : 1);
    } finally {
      db.close();
    }
  }
});
