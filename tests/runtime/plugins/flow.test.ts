import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPluginFlow } from "../../../packages/messaging/src/flow.ts";
import type { PluginMessage, Ticket, TicketTracker } from "../../../packages/messaging/src/contracts.ts";
import type { Tracker } from "../../../packages/messaging/src/github.ts";

function fixture(ready = false) {
  const stateDir = mkdtempSync(join(tmpdir(), "plugin-claims-"));
  const db = new DatabaseSync(":memory:"),
    sent: Array<{ root: string; event: string; text: string; id: string; at: number }> = [],
    attempts: Array<{ event: string; text: string }> = [];
  let time = 1000,
    ticket: Ticket | undefined,
    gh: { title: string; body: string; url: string } | undefined,
    linked = false,
    ticketCreates = 0,
    ghCreates = 0,
    linkCreates = 0,
    advances = 0;
  let failStart = false,
    reviseOnLink = false,
    loseTicket = false,
    loseGithub = false,
    loseLink = false,
    hiddenTicket = false,
    hiddenGithub = false,
    hiddenLink = false,
    closeOnLink = false,
    loseReadyOnLink = false,
    closeGithubOnLink = false,
    reviseGithubOnLink = false,
    githubOpen = true,
    ticketReads = 0,
    githubReads = 0,
    createdReady = false;
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async find(marker) {
      return ticket?.body.includes(marker) && !hiddenTicket ? ticket : null;
    },
    async create(title, body) {
      ticketCreates++;
      if (!hiddenTicket)
        ticket = {
          id: "lin-1",
          url: "https://linear.app/acme/issue/ABC-1/a",
          title,
          body,
          state: "Todo",
          labels: createdReady ? ["Ready"] : [],
        };
      if (loseTicket || hiddenTicket) throw new Error("unknown write outcome");
      return ticket!;
    },
    async read(id) {
      ticketReads++;
      if (!ticket || (ticket.id !== id && id !== "ABC-1")) throw new Error("missing");
      return structuredClone(ticket);
    },
    async findGithubLink(_t, _url, _m) {
      return linked && !hiddenLink;
    },
    async linkGithub() {
      linkCreates++;
      if (!hiddenLink) linked = true;
      if (ticket && reviseOnLink) ticket = { ...ticket, body: "Revised dashboard details" };
      if (ticket && closeOnLink) ticket = { ...ticket, state: "Done", stateType: "completed" };
      if (ticket && loseReadyOnLink) ticket = { ...ticket, labels: [] };
      if (closeGithubOnLink) githubOpen = false;
      if (gh && reviseGithubOnLink) gh = { ...gh, body: gh.body + " edited" };
      if (loseLink || hiddenLink) throw new Error("unknown link outcome");
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find(marker) {
      return gh?.body.includes(marker) && !hiddenGithub ? gh.url : null;
    },
    async create(title, body) {
      ghCreates++;
      if (!hiddenGithub) gh = { title, body, url: "https://github.com/acme/app/issues/12" };
      if (loseGithub || hiddenGithub) throw new Error("unknown write outcome");
      return gh!.url;
    },
    async read(id) {
      githubReads++;
      if (id !== "12" || !gh) throw new Error("missing");
      return { title: gh.title, body: gh.body, open: githubOpen };
    },
  };
  const transport = {
    async send(root: string, event: string, text: string) {
      attempts.push({ event, text });
      const old = sent.find((x) => x.root === root && x.event === event);
      if (old) return { state: "sent", messageId: old.id, sentAt: old.at };
      const item = { root, event, text, id: `sent-${sent.length}`, at: ++time };
      sent.push(item);
      return { state: "sent", messageId: item.id, sentAt: item.at };
    },
  };
  const settings = {
    requester: "user",
    namespace: "slack:C1",
    githubRepo: "acme/app",
    autoStartReady: ready,
    readyLabels: ["Ready"],
  };
  const create = (deliveryEnabled = true) =>
    createPluginFlow({
      db,
      settings,
      tracker,
      github,
      transport,
      receipt: (root, event) =>
        sent.some((x) => x.root === root && x.event === event) ? "sent" : null,
      stateDir,
      ...(deliveryEnabled
        ? {
            backend: {
              repo: "acme/app",
              async advance() {
                advances++;
                if (failStart) throw new Error("Unavailable before launch");
                return { state: "running", runId: "run-1" };
              },
            },
          }
        : {}),
    });
  const msg = (id: string, text: string, user = "user", timestamp = ++time): PluginMessage => ({
    root: "thread",
    id,
    text,
    user,
    timestamp,
    mention: true,
  });
  return {
    db,
    stateDir,
    settings,
    sent,
    attempts,
    github,
    create,
    msg,
    counters: () => ({ ticketCreates, ghCreates, linkCreates, advances }),
    setTicket: (x: Ticket) => {
      ticket = x;
    },
    getTicket: () => ticket!,
    setGh: (x: typeof gh) => {
      gh = x;
    },
    getGh: () => gh!,
    setLink: (x: boolean) => {
      linked = x;
    },
    reads: () => ({ ticketReads, githubReads }),
    resetReads: () => {
      ticketReads = 0;
      githubReads = 0;
    },
    setCreatedReady: (value: boolean) => {
      createdReady = value;
    },
    set: (
      x: Partial<{
        failStart: boolean;
        reviseOnLink: boolean;
        loseTicket: boolean;
        loseGithub: boolean;
        loseLink: boolean;
        hiddenTicket: boolean;
        hiddenGithub: boolean;
        hiddenLink: boolean;
        closeOnLink: boolean;
        loseReadyOnLink: boolean;
        closeGithubOnLink: boolean;
        reviseGithubOnLink: boolean;
      }>,
    ) => {
      if (x.failStart !== undefined) failStart = x.failStart;
      if (x.reviseOnLink !== undefined) reviseOnLink = x.reviseOnLink;
      if (x.closeOnLink !== undefined) closeOnLink = x.closeOnLink;
      if (x.loseReadyOnLink !== undefined) loseReadyOnLink = x.loseReadyOnLink;
      if (x.closeGithubOnLink !== undefined) closeGithubOnLink = x.closeGithubOnLink;
      if (x.reviseGithubOnLink !== undefined) reviseGithubOnLink = x.reviseGithubOnLink;
      if (x.loseTicket !== undefined) loseTicket = x.loseTicket;
      if (x.loseGithub !== undefined) loseGithub = x.loseGithub;
      if (x.loseLink !== undefined) loseLink = x.loseLink;
      if (x.hiddenTicket !== undefined) hiddenTicket = x.hiddenTicket;
      if (x.hiddenGithub !== undefined) hiddenGithub = x.hiddenGithub;
      if (x.hiddenLink !== undefined) hiddenLink = x.hiddenLink;
    },
  };
}

test("a deferred PR retry waits when delivery is disabled", async () => {
  const f = fixture();
  const flow = f.create(false);
  let retries = 0;
  try {
    expect(
      await flow.retryOutbound("thread", "implementation-pr-v1", async () => {
        retries++;
      }),
    ).toBe(true);
    expect(retries).toBe(0);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("disabled delivery grants no new start or preapproval across restarts", async () => {
  for (const choice of ["confirm", "issue only"]) {
    const f = fixture(true);
    f.setCreatedReady(true);
    let flow = f.create();
    try {
      await flow.handle(f.msg("root", "Fix dashboard"));
      await flow.handle(f.msg("criteria", "Dashboard works"));
      await flow.close();
      flow = f.create(false);
      await flow.handle(f.msg("choice", choice));
      await flow.handle(f.msg("start", "start delivery"));
      expect(
        f.db
          .prepare("SELECT preapproved,start_authorized FROM plugin_threads WHERE root='thread'")
          .get(),
      ).toEqual({ preapproved: 0, start_authorized: 0 });
      await flow.close();
      flow = f.create();
      await flow.reconcile();
      await flow.close();
      flow = f.create();
      await flow.reconcile();
      expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 0, linkCreates: 0, advances: 0 });
      await flow.handle(f.msg("fresh-start", "start delivery"));
      expect(f.counters().advances).toBe(1);
    } finally {
      await flow.close();
      f.db.close();
      rmSync(f.stateDir, { recursive: true, force: true });
    }
  }
});

test("temporarily disabled delivery preserves an already authorized queued job", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    f.set({ failStart: true });
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("combined", "confirm and start"));
    expect(f.counters().advances).toBe(1);
    await flow.close();
    flow = f.create(false);
    await flow.handle(f.msg("disabled-start", "start delivery"));
    await flow.close();
    f.set({ failStart: false });
    flow = f.create();
    flow.resume("thread");
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 2 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("changed linked GitHub content during link blocks dispatch with one actionable notice", async () => {
  for (const change of ["source", "github"]) {
    const f = fixture();
    let flow = f.create();
    try {
      f.set(change === "source" ? { reviseOnLink: true } : { reviseGithubOnLink: true });
      await flow.handle(f.msg("root", "Fix dashboard"));
      await flow.handle(f.msg("criteria", "Dashboard works"));
      await flow.handle(f.msg("combined", "confirm and start"));
      expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 0 });
      expect(
        f.sent.filter((x) => x.event.startsWith("ticket-changed-")).map((x) => x.event),
      ).toEqual(["ticket-changed-criteria"]);
      expect(
        f.sent.filter((x) => /^(operation-error-|reconcile-error-)/.test(x.event)),
      ).toHaveLength(0);
      await flow.close();
      flow = f.create();
      await flow.reconcile();
      expect(f.counters().advances).toBe(0);
      expect(
        f.sent.filter((x) => /^(ticket-changed-|operation-error-|reconcile-error-)/.test(x.event)),
      ).toHaveLength(1);
      expect(f.counters().linkCreates).toBe(1);
    } finally {
      await flow.close();
      f.db.close();
      rmSync(f.stateDir, { recursive: true, force: true });
    }
  }
});

test("outbound retry drops a restored or superseded changed-ticket notice", async () => {
  const f = fixture();
  const flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria-with-hyphens", "Dashboard works"));
    await flow.handle(f.msg("only", "issue only"));
    const original = f.getTicket();
    f.set({ reviseOnLink: true });
    await flow.handle(f.msg("start", "start delivery"));
    let retries = 0;
    expect(
      await flow.retryOutbound("thread", "ticket-changed-criteria-with-hyphens", async () => {
        retries++;
      }),
    ).toBe(true);
    f.setTicket(original);
    expect(
      await flow.retryOutbound("thread", "ticket-changed-criteria-with-hyphens", async () => {
        retries++;
      }),
    ).toBe(false);
    expect(
      await flow.retryOutbound("thread", "ticket-changed-obsolete", async () => {
        retries++;
      }),
    ).toBe(false);
    expect(retries).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("an interrupted first GitHub read cannot approve an edit to a newly created issue", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    const read = f.github.read!;
    f.github.read = async () => {
      throw new Error("interrupted first read");
    };
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("combined", "confirm and start"));
    await flow.close();
    const original = f.getGh();
    f.github.read = read;
    f.setGh({ ...original, body: original.body + " changed" });
    flow = f.create();
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 0, advances: 0 });
    f.setGh(original);
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("retry requires the exact linked GitHub snapshot even if the acceptance text remains", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    f.set({ failStart: true });
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("combined", "confirm and start"));
    const original = f.getGh();
    expect(f.counters().advances).toBe(1);
    await flow.close();
    f.set({ failStart: false });
    flow = f.create();
    for (const updated of [
      { ...original, body: original.body + " changed" },
      { ...original, title: "Changed title" },
    ]) {
      f.setGh(updated);
      flow.resume("thread");
      await flow.reconcile();
      expect(f.counters().advances).toBe(1);
      await flow.close();
      flow = f.create();
    }
    f.setGh(original);
    flow.resume("thread");
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 2 });
    expect(f.sent.filter((x) => x.event.startsWith("ticket-changed-"))).toHaveLength(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("legacy queued generated issue recovers its exact known snapshot without another write", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    f.set({ failStart: true });
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("combined", "confirm and start"));
    f.db.prepare("UPDATE plugin_threads SET github_snapshot=NULL WHERE root='thread'").run();
    const original = f.getGh();
    f.setGh({ ...original, body: original.body + " changed" });
    await flow.close();
    f.set({ failStart: false });
    flow = f.create();
    flow.resume("thread");
    await flow.reconcile();
    expect(f.counters().advances).toBe(1);
    f.setGh(original);
    await flow.close();
    flow = f.create();
    flow.resume("thread");
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 2 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("combined confirmation starts a ready Linear delivery once across replay and recovery", async () => {
  const f = fixture(true);
  f.setCreatedReady(true);
  f.set({ loseTicket: true, loseGithub: true, loseLink: true });
  let flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    expect(f.sent.find((x) => x.event === "summary-criteria")?.text).toContain("confirm and start");
    const click = f.msg("combined", "確認並開始");
    await flow.handle(click);
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
    expect(f.sent.find((x) => x.event === "ticket-filed-criteria")?.text).toContain(
      "Delivery is authorized",
    );
    await flow.handle(click);
    await flow.close();
    flow = f.create();
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("issue-only remains manual under preapproval and a later combined reply cannot escalate it", async () => {
  const f = fixture(true);
  f.setCreatedReady(true);
  const flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("only", "確認，只建 Issue"));
    await flow.handle(f.msg("late", "confirm and start"));
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 0, linkCreates: 0, advances: 0 });
    expect(f.sent.find((x) => x.event === "ticket-filed-criteria")?.text).toContain(
      "start delivery",
    );
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("combined approval survives an ambiguous ticket write and rejects a changed ticket after linking", async () => {
  const f = fixture(true);
  f.setCreatedReady(true);
  f.set({ hiddenTicket: true });
  let flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    const click = f.msg("combined", "confirm and start");
    await flow.handle(click);
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 0, linkCreates: 0, advances: 0 });
    const saved = f.db
      .prepare("SELECT title,request,accepted FROM plugin_threads WHERE root='thread'")
      .get() as { title: string; request: string; accepted: string };
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256")
      .update(JSON.stringify(["slack:C1", "thread", "acme/app"]))
      .digest("hex");
    f.setTicket({
      id: "lin-1",
      url: "https://linear.app/acme/issue/ABC-1/a",
      title: saved.title,
      body: `${saved.request}\n\n## Acceptance\n\n${saved.accepted}\n\n<!-- coffee-bean-ticket ${hash} -->`,
      state: "Todo",
      labels: ["Ready"],
    });
    const original = f.getTicket();
    f.set({ hiddenTicket: false, reviseOnLink: true });
    await flow.close();
    flow = f.create();
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 0 });
    await flow.handle(click);
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    f.setTicket({ ...original, labels: [] });
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("combined approval starts an existing GitHub issue through the shared Lark flow once", async () => {
  const { githubTicketTracker } = await import("../../../packages/messaging/src/github.ts");
  const dir = mkdtempSync(join(tmpdir(), "plugin-combined-github-")),
    db = new DatabaseSync(":memory:");
  let time = 1000,
    advances = 0,
    creates = 0;
  const gh: Tracker = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      creates++;
      throw new Error("unexpected create");
    },
    async read() {
      return { title: "Existing", body: "Original body", open: true, labels: ["Ready"] };
    },
  };
  const flow = createPluginFlow({
    db,
    settings: {
      requester: "user",
      namespace: "lark:group",
      githubRepo: "acme/app",
      autoStartReady: true,
      readyLabels: ["Ready"],
    },
    tracker: githubTicketTracker("acme/app", gh),
    github: gh,
    transport: {
      async send() {
        return { state: "sent", messageId: `s${++time}`, sentAt: time };
      },
    },
    receipt: () => null,
    stateDir: dir,
    backend: {
      repo: "acme/app",
      async advance() {
        advances++;
        return { state: "running", runId: "run" };
      },
    },
  });
  const send = (id: string, text: string) =>
    flow.handle({ root: "thread", id, text, user: "user", timestamp: ++time, mention: true });
  try {
    await send("root", "#12");
    await send("criteria", "Works for users");
    const click = {
      root: "thread",
      id: "combined",
      text: "confirm and start",
      user: "user",
      timestamp: ++time,
      mention: true,
    };
    await flow.handle(click);
    await flow.handle(click);
    await flow.reconcile();
    expect({ creates, advances }).toEqual({ creates: 0, advances: 1 });
  } finally {
    await flow.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("combined approval works without a readiness policy or ready label", async () => {
  const f = fixture();
  f.settings.readyLabels = [];
  const flow = f.create();
  try {
    const request = "Fix dashboard. Keep all filters when switching teams.";
    await flow.handle(f.msg("root", request));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    expect(f.sent.find((x) => x.event === "summary-criteria")?.text).toContain("confirm and start");
    await flow.handle(f.msg("combined", "confirm and start"));
    expect(f.getTicket().title).toBe("Fix dashboard");
    expect(f.getTicket().body).toContain(request);
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("ticket notice remains identical on retries after readiness and authorization change", async () => {
  for (const choice of ["confirm", "確認，只建 Issue", "confirm and start"]) {
    const f = fixture(true);
    let flow = f.create();
    try {
      await flow.handle(f.msg("root", "Fix dashboard"));
      await flow.handle(f.msg("criteria", "Dashboard works"));
      await flow.handle(f.msg("choice", choice));
      f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
      f.db
        .prepare("UPDATE plugin_threads SET guide_id=NULL,guide_at=NULL WHERE root='thread'")
        .run();
      await flow.close();
      flow = f.create();
      await flow.reconcile();
      const notices = f.attempts.filter((x) => x.event === "ticket-filed-criteria");
      expect(notices.length).toBeGreaterThanOrEqual(2);
      expect(new Set(notices.map((x) => x.text)).size).toBe(1);
    } finally {
      await flow.close();
      f.db.close();
      rmSync(f.stateDir, { recursive: true, force: true });
    }
  }
});

test("enabling readiness after ordinary confirmation does not grant implicit approval", async () => {
  const f = fixture();
  const flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("confirm", "confirm"));
    f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
    f.settings.autoStartReady = true;
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("enabling delivery cannot make an older summary offer combined confirmation", async () => {
  const f = fixture();
  let flow = f.create(false);
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    expect(f.sent.find((x) => x.event === "summary-criteria")?.text).not.toContain(
      "confirm and start",
    );
    await flow.close();
    flow = f.create();
    await flow.handle(f.msg("combined", "confirm and start"));
    await flow.reconcile();
    expect(f.counters().ticketCreates).toBe(0);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("combined confirmation rejects wrong user, stale summary and old policy", async () => {
  const f = fixture(true);
  const flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    const old = f.sent.find((x) => x.event === "summary-criteria")!.id;
    await flow.handle(f.msg("intruder", "confirm and start", "other"));
    await flow.handle(f.msg("criteria2", "Dashboard works reliably"));
    await flow.handle({ ...f.msg("stale", "confirm and start"), parent: old });
    f.settings.readyLabels = ["Changed"];
    await flow.reconcile();
    expect(f.counters().ticketCreates).toBe(0);
    f.settings.readyLabels = ["Ready"];
    f.db
      .prepare("UPDATE plugin_summary_policies SET policy=? WHERE root=? AND event=?")
      .run(
        JSON.stringify({ enabled: true, rules: JSON.stringify([[], ["Ready"]]), combined: true }),
        "thread",
        "criteria2",
      );
    await flow.handle(f.msg("legacy", "confirm and start"));
    expect(f.counters().ticketCreates).toBe(0);
    await flow.handle(f.msg("ordinary", "confirm"));
    expect(f.counters().ticketCreates).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("explicit combined confirmation remains valid after the readiness policy changes", async () => {
  const f = fixture(true);
  const flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    f.settings.readyLabels = ["Changed"];
    await flow.handle(f.msg("combined", "confirm and start"));
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("authorized Linear brief files only a ticket; explicit start reconciles lost writes once", async () => {
  const f = fixture(),
    flow = f.create();
  try {
    await flow.handle(f.msg("intruder", "Make a change", "other"));
    expect(f.sent).toHaveLength(0);
    await flow.handle(f.msg("root", "Make a change"));
    const early = f.msg("early", "confirm");
    await flow.handle(early);
    expect(f.counters().ticketCreates).toBe(0);
    await flow.handle(f.msg("criteria", "The user sees success"));
    await flow.handle(early);
    expect(f.counters().ticketCreates).toBe(0);
    f.set({ loseTicket: true, loseGithub: true, loseLink: true });
    await flow.handle(f.msg("confirm", "confirm"));
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 0, linkCreates: 0, advances: 0 });
    expect(flow.issueUrl("thread")).toContain("linear.app");
    f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    await flow.handle(f.msg("bad-start", "start delivery", "other"));
    expect(f.counters().advances).toBe(0);
    const kickoff = f.msg("start", "start delivery");
    await flow.handle(kickoff);
    await flow.handle(kickoff);
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
    expect(flow.status("thread")?.issueUrl).toBe("https://github.com/acme/app/issues/12");
    expect(f.sent.some((x) => x.root === "thread" && x.event === "implementation-start-v1")).toBe(
      true,
    );
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("unknown writes stay pending across restart; preapproved readiness starts only the matching confirmed thread", async () => {
  const f = fixture(true);
  let flow = f.create();
  try {
    f.set({ hiddenTicket: true });
    await flow.handle(f.msg("root", "Fix dashboard"));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("confirm", "confirm"));
    expect(f.counters().ticketCreates).toBe(1);
    await flow.reconcile();
    expect(f.counters().ticketCreates).toBe(1);
    expect(f.counters().advances).toBe(0);
    const saved = f.db
      .prepare("SELECT title,request,accepted FROM plugin_threads WHERE root='thread'")
      .get() as { title: string; request: string; accepted: string };
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256")
      .update(JSON.stringify(["slack:C1", "thread", "acme/app"]))
      .digest("hex");
    f.setTicket({
      id: "lin-1",
      url: "https://linear.app/acme/issue/ABC-1/a",
      title: saved.title,
      body: `${saved.request}\n\n## Acceptance\n\n${saved.accepted}\n\n<!-- coffee-bean-ticket ${hash} -->`,
      state: "Todo",
      labels: [],
    });
    f.set({ hiddenTicket: false });
    await flow.close();
    flow = f.create();
    await flow.reconcile();
    expect(flow.issueUrl("thread")).toContain("linear.app");
    expect(f.counters().advances).toBe(0);
    const changed = f.getTicket();
    f.setTicket({ ...changed, body: changed.body + " changed", labels: ["Ready"] });
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    f.setTicket({ ...changed, labels: ["Ready"] });
    f.settings.readyLabels = ["Other"];
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    f.settings.readyLabels = ["Ready"];
    await flow.reconcile();
    expect(f.counters().advances).toBe(1);
    expect(f.counters().ghCreates).toBe(1);
    await flow.reconcile();
    expect(f.counters().ghCreates).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

for (const mode of [
  "unchanged",
  "closed",
  "lost-ready",
  "github-closed",
  "closed-lost-response",
] as const)
  test(`prelinked delivery rechecks after link: ${mode}`, async () => {
    const f = fixture(true);
    let flow = f.create();
    try {
      f.setGh({
        title: "Fix dashboard",
        body: "Dashboard works",
        url: "https://github.com/acme/app/issues/12",
      });
      await flow.handle(f.msg("r", "Fix dashboard\nhttps://github.com/acme/app/issues/12"));
      await flow.handle(f.msg("a", "Dashboard works"));
      await flow.handle(f.msg("c", "confirm"));
      f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
      f.set({
        closeOnLink: mode === "closed" || mode === "closed-lost-response",
        loseReadyOnLink: mode === "lost-ready",
        closeGithubOnLink: mode === "github-closed",
        loseLink: mode === "closed-lost-response",
      });
      await flow.reconcile();
      expect(f.counters().ghCreates).toBe(0);
      expect(f.counters().linkCreates).toBe(1);
      expect(f.counters().advances).toBe(mode === "unchanged" ? 1 : 0);
      const claims = new DatabaseSync(join(f.stateDir, "plugin-claims/claims.sqlite"), {
        readOnly: true,
      });
      try {
        expect(
          claims.prepare("SELECT owner FROM claims WHERE issue=?").get("linear:lin-1"),
        ).toBeDefined();
      } finally {
        claims.close();
      }
      await flow.close();
      flow = f.create();
      await flow.reconcile();
      expect(f.counters().linkCreates).toBe(1);
      expect(f.counters().advances).toBe(mode === "unchanged" ? 1 : 0);
    } finally {
      await flow.close();
      f.db.close();
      rmSync(f.stateDir, { recursive: true, force: true });
    }
  });

test("an ambiguous GitHub create waits across restart", async () => {
  const uncertain = fixture();
  let flow = uncertain.create();
  try {
    await flow.handle(uncertain.msg("r", "Fix dashboard"));
    await flow.handle(uncertain.msg("a", "Dashboard works"));
    await flow.handle(uncertain.msg("c", "confirm"));
    uncertain.set({ hiddenGithub: true });
    await flow.handle(uncertain.msg("s", "start delivery"));
    expect(uncertain.counters().ghCreates).toBe(1);
    expect(uncertain.counters().advances).toBe(0);
    await flow.close();
    flow = uncertain.create();
    await flow.reconcile();
    expect(uncertain.counters().ghCreates).toBe(1);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256")
      .update(JSON.stringify(["slack:C1", "thread", "acme/app"]))
      .digest("hex");
    uncertain.setGh({
      title: "Fix dashboard",
      body: `Dashboard works\n<!-- coffee-bean-delivery ${hash} -->`,
      url: "https://github.com/acme/app/issues/12",
    });
    uncertain.set({ hiddenGithub: false });
    await flow.reconcile();
    // The marker and acceptance alone do not prove the original write is intact.
    expect(uncertain.counters().advances).toBe(0);
    uncertain.setGh({
      ...uncertain.getGh(),
      body: `Fix dashboard\n\n## Acceptance\n\nDashboard works\n\nSource: ${uncertain.getTicket().url}\n\n<!-- coffee-bean-delivery ${hash} -->`,
    });
    await flow.reconcile();
    expect(uncertain.counters().ghCreates).toBe(1);
    expect(uncertain.counters().advances).toBe(1);
  } finally {
    await flow.close();
    uncertain.db.close();
    rmSync(uncertain.stateDir, { recursive: true, force: true });
  }
});

test("a legacy external issue without a saved snapshot needs a fresh manual start", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    const url = "https://github.com/acme/app/issues/12";
    f.setGh({ title: "Fix dashboard", body: "Dashboard works", url });
    f.setLink(true);
    f.set({ failStart: true });
    await flow.handle(f.msg("root", "Fix dashboard\n" + url));
    await flow.handle(f.msg("criteria", "Dashboard works"));
    await flow.handle(f.msg("combined", "confirm and start"));
    expect(f.counters().advances).toBe(1);
    await flow.close();
    f.db.prepare("UPDATE plugin_threads SET github_snapshot=NULL WHERE root='thread'").run();
    f.set({ failStart: false });
    flow = f.create();
    flow.resume("thread");
    await flow.reconcile();
    expect(f.counters().advances).toBe(1);
    expect(f.sent.at(-1)?.text).toContain("fresh manual start");
    await flow.handle(f.msg("approved", "start delivery"));
    flow.resume("thread");
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 0, linkCreates: 0, advances: 2 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("a pre-existing link is checked before dispatch without a duplicate link", async () => {
  const f = fixture();
  const flow = f.create();
  try {
    f.setGh({
      title: "Fix dashboard",
      body: "Dashboard works",
      url: "https://github.com/acme/app/issues/12",
    });
    await flow.handle(f.msg("r", "Fix dashboard\nhttps://github.com/acme/app/issues/12"));
    await flow.handle(f.msg("a", "Dashboard works"));
    await flow.handle(f.msg("c", "confirm"));
    f.setLink(true);
    f.resetReads();
    await flow.handle(f.msg("s", "start delivery"));
    expect(f.reads().ticketReads).toBeGreaterThanOrEqual(2);
    expect(f.reads().githubReads).toBeGreaterThanOrEqual(2);
    expect(f.counters().linkCreates).toBe(0);
    expect(f.counters().advances).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("existing GitHub ticket is reviewed and shared delivery claims prevent a second chat launch", async () => {
  const { githubTicketTracker } = await import("../../../packages/messaging/src/github.ts");
  const stateDir = mkdtempSync(join(tmpdir(), "plugin-shared-")),
    firstDb = new DatabaseSync(":memory:"),
    secondDb = new DatabaseSync(":memory:");
  let stamp = 5000,
    creates = 0,
    launches = 0;
  const messages: string[] = [];
  const gh: Tracker = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      creates++;
      throw new Error("should not create");
    },
    async read() {
      return { title: "Existing", body: "Original body", open: true };
    },
  };
  const make = (db: DatabaseSync, namespace: string) =>
    createPluginFlow({
      db,
      settings: { requester: "user", namespace, githubRepo: "acme/app" },
      tracker: githubTicketTracker("acme/app", gh),
      github: gh,
      transport: {
        async send(_root, _event, text) {
          messages.push(text);
          return { state: "sent", messageId: `s${stamp}`, sentAt: ++stamp };
        },
      },
      receipt: () => null,
      stateDir,
      backend: {
        repo: "acme/app",
        async advance() {
          launches++;
          return { state: "running", runId: "run" };
        },
      },
    });
  const first = make(firstDb, "slack:C1"),
    second = make(secondDb, "lark:group");
  const send = async (flow: typeof first, root: string, id: string, text: string) =>
    flow.handle({ root, id, text, user: "user", timestamp: ++stamp, mention: true });
  try {
    for (const [flow, root] of [
      [first, "thread-1"],
      [second, "thread-2"],
    ] as const) {
      await send(flow, root, root + "-1", "#12");
      await send(flow, root, root + "-2", "Works for users");
      await send(flow, root, root + "-3", "confirm");
    }
    await send(first, "thread-1", "start-1", "start delivery");
    await send(second, "thread-2", "start-2", "start delivery");
    expect(creates).toBe(0);
    expect(launches).toBe(1);
    expect(messages.some((x) => x.includes("another thread"))).toBe(true);
  } finally {
    await first.close();
    await second.close();
    firstDb.close();
    secondDb.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("an uncertain Linear link is reconciled before the authorized delivery can start", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    await flow.handle(f.msg("r", "Fix catalog"));
    await flow.handle(f.msg("a", "Catalog works"));
    await flow.handle(f.msg("c", "confirm"));
    f.set({ hiddenLink: true });
    await flow.handle(f.msg("s", "start delivery"));
    expect(f.counters().linkCreates).toBe(1);
    expect(f.counters().advances).toBe(0);
    await flow.close();
    flow = f.create();
    await flow.reconcile();
    expect(f.counters().linkCreates).toBe(1);
    expect(f.counters().advances).toBe(0);
    f.setLink(true);
    f.set({ hiddenLink: false });
    await flow.reconcile();
    expect(f.counters().linkCreates).toBe(1);
    expect(f.counters().advances).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("an unacknowledged summary cannot authorize a ticket or delivery", async () => {
  const db = new DatabaseSync(":memory:");
  let writes = 0,
    now = 100;
  const gh: Tracker = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      writes++;
      return "https://github.com/acme/app/issues/1";
    },
    async read() {
      throw new Error("unused");
    },
  };
  const tracker: TicketTracker = {
    kind: "github",
    project: "acme/app",
    async find() {
      return null;
    },
    async create() {
      writes++;
      throw new Error("unused");
    },
    async read() {
      throw new Error("unused");
    },
  };
  const flow = createPluginFlow({
    db,
    settings: { requester: "user", namespace: "test", githubRepo: "acme/app" },
    github: gh,
    tracker,
    receipt: () => null,
    transport: {
      async send(_root, event) {
        return event.startsWith("summary-")
          ? { state: "pending" }
          : { state: "sent", messageId: event, sentAt: ++now };
      },
    },
  });
  const msg = (id: string, text: string) => ({
    root: "root",
    id,
    text,
    user: "user",
    timestamp: ++now,
    mention: true,
  });
  try {
    await flow.handle(msg("r", "Build"));
    await flow.handle(msg("a", "Works"));
    await flow.handle(msg("c", "confirm"));
    await flow.handle(msg("s", "start delivery"));
    expect(writes).toBe(0);
    expect(flow.issueUrl("root")).toBeNull();
  } finally {
    await flow.close();
    db.close();
  }
});

test("an existing Linear ticket is bound to its thread and only a preapproved ready state starts it", async () => {
  const f = fixture(true);
  const original: Ticket = {
    id: "lin-1",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Existing task",
    body: "Original details",
    state: "Ready",
    stateType: "completed",
    labels: ["Ready"],
  };
  f.setTicket(original);
  const flow = f.create();
  try {
    // Completed tickets cannot be attached or launched, even if they carry a ready label.
    await flow.handle(f.msg("r", "ABC-1"));
    expect(f.sent.some((x) => x.event === "operation-error-r")).toBe(true);
    expect(f.counters().ticketCreates).toBe(0);
    expect(f.counters().advances).toBe(0);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
  const g = fixture(true);
  g.setTicket({ ...original, stateType: "unstarted" });
  const live = g.create();
  try {
    await live.handle(g.msg("r", "ABC-1"));
    await live.handle(g.msg("a", "It works"));
    await live.handle(g.msg("c", "confirm"));
    expect(g.counters().ticketCreates).toBe(0);
    await live.reconcile();
    expect(g.counters().advances).toBe(1);
    expect(g.counters().ghCreates).toBe(1);
  } finally {
    await live.close();
    g.db.close();
    rmSync(g.stateDir, { recursive: true, force: true });
  }
});

test("out-of-order revisions cannot replace the latest brief and quoted stale confirmations are refused", async () => {
  const f = fixture();
  const flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix results"));
    const older = f.msg("older", "Old criteria"),
      newer = f.msg("newer", "New criteria");
    await flow.handle(newer);
    const summary = f.sent.at(-1)!.id;
    await flow.handle(older);
    const wrong = { ...f.msg("wrong", "confirm"), parent: "unrelated" };
    await flow.handle(wrong);
    expect(f.counters().ticketCreates).toBe(0);
    const correct = { ...f.msg("right", "confirm"), parent: summary };
    await flow.handle(correct);
    expect(f.counters().ticketCreates).toBe(1);
    expect(f.getTicket().body).toContain("New criteria");
    expect(f.getTicket().body).not.toContain("Old criteria");
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("a malformed GitHub issue reference cannot silently create a replacement", async () => {
  const f = fixture(),
    flow = f.create();
  try {
    await flow.handle(f.msg("r", "Fix catalog\nhttps://github.com/acme/app/issues/12?view=full"));
    await flow.handle(f.msg("a", "Works"));
    await flow.handle(f.msg("c", "confirm"));
    await flow.handle(f.msg("s", "start delivery"));
    expect(f.counters().ghCreates).toBe(0);
    expect(f.counters().advances).toBe(0);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("confirmation keeps the policy shown in the summary across a restart", async () => {
  const f = fixture(false);
  let flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix the page"));
    await flow.handle(f.msg("answer", "It works"));
    expect(f.sent.at(-1)!.text).toContain("“confirm” files the ticket without starting delivery");
    await flow.close();
    f.settings.autoStartReady = true;
    flow = f.create();
    await flow.handle(f.msg("confirm", "confirm"));
    f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    expect(f.counters().ghCreates).toBe(0);
    expect(
      (
        f.db.prepare("SELECT preapproved FROM plugin_threads WHERE root='thread'").get() as {
          preapproved: number;
        }
      ).preapproved,
    ).toBe(0);
    await flow.handle(f.msg("start", "start delivery"));
    expect(f.counters().advances).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("preapproval retains the exact states and labels displayed before confirmation", async () => {
  const f = fixture(true);
  let flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix page"));
    await flow.handle(f.msg("answer", "It works"));
    expect(f.sent.at(-1)!.text).toContain('labels ["Ready"]');
    await flow.close();
    f.settings.readyLabels = ["Other"];
    flow = f.create();
    await flow.handle(f.msg("confirm", "confirm"));
    f.setTicket({ ...f.getTicket(), labels: ["Other"] });
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    f.settings.readyLabels = ["Ready"];
    f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
    await flow.reconcile();
    expect(f.counters().advances).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("one canonical Linear ticket has one owner before any GitHub or link write, including concurrent retries", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "plugin-linear-claim-")),
    aDb = new DatabaseSync(":memory:"),
    bDb = new DatabaseSync(":memory:");
  let stamp = 1000,
    creates = 0,
    links = 0,
    launches = 0,
    release!: () => void,
    started!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    creating = new Promise<void>((resolve) => {
      started = resolve;
    });
  const ticket: Ticket = {
    id: "canonical-uuid",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Existing",
    body: "Description",
    state: "Todo",
    labels: [],
  };
  let issue: { title: string; body: string; url: string } | undefined,
    linked = false;
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async read() {
      return ticket;
    },
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async findGithubLink() {
      return linked;
    },
    async linkGithub() {
      links++;
      linked = true;
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find(marker) {
      return issue?.body.includes(marker) ? issue.url : null;
    },
    async create(title, body) {
      creates++;
      started();
      await gate;
      issue = { title, body, url: "https://github.com/acme/app/issues/12" };
      return issue.url;
    },
    async read() {
      return { title: issue!.title, body: issue!.body, open: true };
    },
  };
  const replies: string[] = [];
  const make = (db: DatabaseSync, namespace: string) =>
    createPluginFlow({
      db,
      settings: { requester: "user", namespace, githubRepo: "acme/app" },
      tracker,
      github,
      stateDir,
      receipt: () => null,
      transport: {
        async send(_root, _event, text) {
          replies.push(text);
          return { state: "sent", messageId: `msg-${++stamp}`, sentAt: stamp };
        },
      },
      backend: {
        repo: "acme/app",
        async advance() {
          launches++;
          return { state: "running", runId: "run" };
        },
      },
    });
  const a = make(aDb, "slack:C1");
  let b = make(bDb, "lark:group");
  const msg = (root: string, id: string, text: string): PluginMessage => ({
    root,
    id,
    text,
    timestamp: ++stamp,
    user: "user",
    mention: true,
  });
  try {
    for (const [flow, root] of [
      [a, "first"],
      [b, "second"],
    ] as const) {
      await flow.handle(msg(root, root + "-1", "ABC-1"));
      await flow.handle(msg(root, root + "-2", "Works"));
      await flow.handle(msg(root, root + "-3", "confirm"));
    }
    const first = a.handle(msg("first", "first-start", "start delivery"));
    await creating;
    await b.handle(msg("second", "second-start", "start delivery"));
    expect(creates).toBe(1);
    expect(links).toBe(0);
    expect(launches).toBe(0);
    expect(replies.some((text) => text.includes("Linear ticket already has a delivery"))).toBe(
      true,
    );
    release();
    await first;
    expect(creates).toBe(1);
    expect(links).toBe(1);
    expect(launches).toBe(1);
    await b.close();
    b = make(bDb, "lark:group");
    await b.handle(msg("second", "retry-start", "start delivery"));
    await b.reconcile();
    expect(creates).toBe(1);
    expect(links).toBe(1);
    expect(launches).toBe(1);
  } finally {
    release();
    await a.close();
    await b.close();
    aDb.close();
    bDb.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("legacy confirmations without a saved presentation policy cannot auto-start", async () => {
  const f = fixture(true);
  let flow = f.create();
  try {
    await flow.handle(f.msg("root", "Fix page"));
    await flow.handle(f.msg("answer", "It works"));
    await flow.handle(f.msg("confirm", "confirm"));
    f.db.exec("DELETE FROM plugin_summary_policies");
    f.setTicket({ ...f.getTicket(), labels: ["Ready"] });
    await flow.close();
    flow = f.create();
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    await flow.handle(f.msg("explicit", "start delivery"));
    expect(f.counters().advances).toBe(1);
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("interruption during a read-only GitHub lookup does not reserve the Linear ticket", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "linear-claim-recovery-")),
    aDb = new DatabaseSync(":memory:"),
    bDb = new DatabaseSync(":memory:");
  let stamp = 1000,
    searches = 0,
    creates = 0,
    links = 0,
    launches = 0;
  const ticket: Ticket = {
    id: "canonical-uuid",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Existing",
    body: "Details",
    state: "Todo",
    labels: [],
  };
  let issue: { title: string; body: string; url: string } | undefined,
    linked = false;
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async read() {
      return ticket;
    },
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async findGithubLink() {
      return linked;
    },
    async linkGithub() {
      links++;
      linked = true;
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find(marker) {
      searches++;
      if (searches === 1) throw new Error("interrupted before write");
      return issue?.body.includes(marker) ? issue.url : null;
    },
    async create(title, body) {
      creates++;
      issue = { title, body, url: "https://github.com/acme/app/issues/12" };
      return issue.url;
    },
    async read() {
      return { title: issue!.title, body: issue!.body, open: true };
    },
  };
  const make = (db: DatabaseSync, namespace: string) =>
    createPluginFlow({
      db,
      settings: { requester: "user", namespace, githubRepo: "acme/app" },
      tracker,
      github,
      stateDir,
      receipt: () => null,
      transport: {
        async send(_root, _event, _text) {
          return { state: "sent", messageId: `msg-${++stamp}`, sentAt: stamp };
        },
      },
      backend: {
        repo: "acme/app",
        async advance() {
          launches++;
          return { state: "running", runId: "run" };
        },
      },
    });
  let a = make(aDb, "slack:C1"),
    b = make(bDb, "lark:group");
  const msg = (root: string, id: string, text: string): PluginMessage => ({
    root,
    id,
    text,
    timestamp: ++stamp,
    user: "user",
    mention: true,
  });
  try {
    for (const [flow, root] of [
      [a, "first"],
      [b, "second"],
    ] as const) {
      await flow.handle(msg(root, root + "-1", "ABC-1"));
      await flow.handle(msg(root, root + "-2", "Works"));
      await flow.handle(msg(root, root + "-3", "confirm"));
    }
    await a.handle(msg("first", "first-start", "start delivery"));
    expect(creates).toBe(0);
    await a.close();
    a = make(aDb, "slack:C1");
    await b.handle(msg("second", "second-start", "start delivery"));
    expect(creates).toBe(1);
    expect(launches).toBe(1);
    await a.reconcile();
    expect(creates).toBe(1);
    expect(links).toBe(1);
    expect(launches).toBe(1);
    await a.reconcile();
    await b.reconcile();
    expect(creates).toBe(1);
    expect(links).toBe(1);
    expect(launches).toBe(1);
  } finally {
    await a.close();
    await b.close();
    aDb.close();
    bDb.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a rejected prelinked issue leaves the Linear ticket available to a corrected brief", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "linear-preflight-")),
    aDb = new DatabaseSync(":memory:"),
    bDb = new DatabaseSync(":memory:");
  let stamp = 1000,
    writes = 0,
    links = 0,
    launches = 0;
  const ticket: Ticket = {
    id: "same-id",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Existing",
    body: "Details\nhttps://github.com/acme/app/issues/12",
    state: "Todo",
    labels: [],
  };
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async read() {
      return ticket;
    },
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async findGithubLink() {
      return links > 0;
    },
    async linkGithub() {
      links++;
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      writes++;
      throw new Error("must reuse existing issue");
    },
    async read() {
      return { title: "Existing", body: "Correct acceptance", open: true };
    },
  };
  const make = (db: DatabaseSync, namespace: string) =>
    createPluginFlow({
      db,
      settings: { requester: "user", namespace, githubRepo: "acme/app" },
      tracker,
      github,
      stateDir,
      receipt: () => null,
      transport: {
        async send(_root, _event, _text) {
          return { state: "sent", messageId: `msg-${++stamp}`, sentAt: stamp };
        },
      },
      backend: {
        repo: "acme/app",
        async advance() {
          launches++;
          return { state: "running", runId: "run" };
        },
      },
    });
  const a = make(aDb, "slack:C1"),
    b = make(bDb, "lark:group");
  const send = (flow: typeof a, root: string, id: string, text: string) =>
    flow.handle({ root, id, text, user: "user", timestamp: ++stamp, mention: true });
  try {
    for (const [flow, root, acceptance] of [
      [a, "first", "Wrong acceptance"],
      [b, "second", "Correct acceptance"],
    ] as const) {
      await send(flow, root, root + "-1", "ABC-1");
      await send(flow, root, root + "-2", acceptance);
      await send(flow, root, root + "-3", "confirm");
    }
    await send(a, "first", "bad-start", "start delivery");
    expect(writes).toBe(0);
    expect(links).toBe(0);
    expect(launches).toBe(0);
    await send(b, "second", "good-start", "start delivery");
    expect(writes).toBe(0);
    expect(links).toBe(1);
    expect(launches).toBe(1);
    await a.reconcile();
    await b.reconcile();
    expect(writes).toBe(0);
    expect(links).toBe(1);
    expect(launches).toBe(1);
  } finally {
    await a.close();
    await b.close();
    aDb.close();
    bDb.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a prelinked GitHub issue changing between verification reads does not reserve the Linear ticket", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "linear-second-read-")),
    firstDb = new DatabaseSync(":memory:"),
    secondDb = new DatabaseSync(":memory:");
  let stamp = 1000,
    reads = 0,
    writes = 0,
    links = 0,
    launches = 0;
  const ticket: Ticket = {
    id: "same-linear-id",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Existing",
    body: "Details\nhttps://github.com/acme/app/issues/12",
    state: "Todo",
    labels: [],
  };
  let linked = false;
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async read() {
      return ticket;
    },
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async findGithubLink() {
      return linked;
    },
    async linkGithub() {
      links++;
      linked = true;
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      writes++;
      throw new Error("must reuse");
    },
    async read() {
      reads++;
      return { title: "Existing", body: "Correct acceptance", open: reads !== 2 };
    },
  };
  const make = (db: DatabaseSync, namespace: string) =>
    createPluginFlow({
      db,
      settings: { requester: "user", namespace, githubRepo: "acme/app" },
      tracker,
      github,
      stateDir,
      receipt: () => null,
      transport: {
        async send(_root, _event, _text) {
          return { state: "sent", messageId: `msg-${++stamp}`, sentAt: stamp };
        },
      },
      backend: {
        repo: "acme/app",
        async advance() {
          launches++;
          return { state: "running", runId: "run" };
        },
      },
    });
  const first = make(firstDb, "slack:C1"),
    second = make(secondDb, "lark:group");
  const send = (flow: typeof first, root: string, id: string, text: string) =>
    flow.handle({ root, id, text, user: "user", timestamp: ++stamp, mention: true });
  try {
    for (const [flow, root] of [
      [first, "first"],
      [second, "second"],
    ] as const) {
      await send(flow, root, root + "-1", "ABC-1");
      await send(flow, root, root + "-2", "Correct acceptance");
      await send(flow, root, root + "-3", "confirm");
    }
    await send(first, "first", "first-start", "start delivery");
    expect(reads).toBe(2);
    expect(writes).toBe(0);
    expect(links).toBe(0);
    expect(launches).toBe(0);
    await send(second, "second", "second-start", "start delivery");
    expect(writes).toBe(0);
    expect(links).toBe(1);
    expect(launches).toBe(1);
    await first.reconcile();
    await second.reconcile();
    expect(writes).toBe(0);
    expect(links).toBe(1);
    expect(launches).toBe(1);
  } finally {
    await first.close();
    await second.close();
    firstDb.close();
    secondDb.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a failed read-only Linear link lookup leaves the ticket available to another thread", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "linear-link-read-")),
    firstDb = new DatabaseSync(":memory:"),
    secondDb = new DatabaseSync(":memory:");
  let stamp = 1000,
    lookups = 0,
    links = 0,
    launches = 0;
  const ticket: Ticket = {
    id: "same-linear-id",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Existing",
    body: "Details\nhttps://github.com/acme/app/issues/12",
    state: "Todo",
    labels: [],
  };
  let linked = false;
  const tracker: TicketTracker = {
    kind: "linear",
    project: "team",
    async read() {
      return ticket;
    },
    async find() {
      return null;
    },
    async create() {
      throw new Error("unused");
    },
    async findGithubLink() {
      if (++lookups === 1) throw new Error("lookup unavailable");
      return linked;
    },
    async linkGithub() {
      links++;
      linked = true;
    },
  };
  const github: Tracker = {
    repo: "acme/app",
    async find() {
      return null;
    },
    async create() {
      throw new Error("must reuse");
    },
    async read() {
      return { title: "Existing", body: "Correct acceptance", open: true };
    },
  };
  const make = (db: DatabaseSync, namespace: string) =>
    createPluginFlow({
      db,
      settings: { requester: "user", namespace, githubRepo: "acme/app" },
      tracker,
      github,
      stateDir,
      receipt: () => null,
      transport: {
        async send(_root, _event, _text) {
          return { state: "sent", messageId: `msg-${++stamp}`, sentAt: stamp };
        },
      },
      backend: {
        repo: "acme/app",
        async advance() {
          launches++;
          return { state: "running", runId: "run" };
        },
      },
    });
  const first = make(firstDb, "slack:C1"),
    second = make(secondDb, "lark:group");
  const send = (flow: typeof first, root: string, id: string, text: string) =>
    flow.handle({ root, id, text, user: "user", timestamp: ++stamp, mention: true });
  try {
    for (const [flow, root] of [
      [first, "first"],
      [second, "second"],
    ] as const) {
      await send(flow, root, root + "-1", "ABC-1");
      await send(flow, root, root + "-2", "Correct acceptance");
      await send(flow, root, root + "-3", "confirm");
    }
    await send(first, "first", "first-start", "start delivery");
    expect(links).toBe(0);
    expect(launches).toBe(0);
    await send(second, "second", "second-start", "start delivery");
    expect(links).toBe(1);
    expect(launches).toBe(1);
    await first.reconcile();
    expect(links).toBe(1);
    expect(launches).toBe(1);
  } finally {
    await first.close();
    await second.close();
    firstDb.close();
    secondDb.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("retry checks live readiness and both tickets until the backend returns a run ID", async () => {
  const f = fixture(true);
  let flow = f.create();
  try {
    await flow.handle(f.msg("r", "Fix dashboard"));
    await flow.handle(f.msg("a", "Dashboard works"));
    await flow.handle(f.msg("c", "confirm"));
    const ready = { ...f.getTicket(), labels: ["Ready"] };
    f.setTicket(ready);
    f.set({ failStart: true });
    await flow.reconcile();
    expect(flow.status("thread")?.state).toBe("queued");
    expect(f.counters().advances).toBe(1);
    await flow.close();
    flow = f.create();
    f.set({ failStart: false });
    const retry = async () => {
      flow.resume("thread");
      await flow.reconcile();
    };
    for (const change of [{ labels: [] }, { state: "Done" }, { body: "Changed" }]) {
      f.setTicket({ ...ready, ...change });
      await retry();
      expect(f.counters().advances).toBe(1);
    }
    f.setTicket(ready);
    f.settings.autoStartReady = false;
    await retry();
    expect(f.counters().advances).toBe(1);
    f.settings.autoStartReady = true;
    const originalGh = f.getGh();
    const gh = { title: "Fix dashboard", url: "https://github.com/acme/app/issues/12" };
    f.setGh({ ...gh, body: "Edited" });
    await retry();
    expect(f.counters().advances).toBe(1);
    f.setGh(originalGh);
    await retry();
    expect(flow.status("thread")?.runId).toBe("run-1");
    f.setTicket({ ...ready, state: "Done" });
    f.resetReads();
    await retry();
    expect(f.counters().advances).toBe(3);
    expect(f.reads()).toEqual({ ticketReads: 0, githubReads: 0 });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

test("a changed Linear ticket can be confirmed again in its owning thread without a second link", async () => {
  const f = fixture();
  let flow = f.create();
  try {
    await flow.handle(f.msg("r", "Fix dashboard"));
    await flow.handle(f.msg("a", "Dashboard works"));
    const oldSummary = f.sent.at(-1)!.id;
    await flow.handle(f.msg("c", "confirm"));
    f.set({ reviseOnLink: true });
    await flow.handle(f.msg("s", "start delivery"));
    expect(flow.status("thread")).toBeNull();
    expect(f.counters().linkCreates).toBe(1);
    await flow.close();
    flow = f.create();
    await flow.handle(f.msg("revision", "New dashboard works"));
    expect(f.sent.at(-1)!.text).toContain("Revised dashboard details");
    expect(f.sent.at(-1)!.text).toContain("New dashboard works");
    await flow.handle({ ...f.msg("stale", "confirm"), parent: oldSummary });
    await flow.handle(f.msg("early", "start delivery"));
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    await flow.handle(f.msg("confirm2", "confirm"));
    await flow.reconcile();
    expect(f.counters().advances).toBe(0);
    await flow.handle(f.msg("start2", "start delivery"));
    expect(f.counters().advances).toBe(0);
    f.setGh({
      title: "Fix dashboard",
      body: "New dashboard works",
      url: "https://github.com/acme/app/issues/12",
    });
    await flow.reconcile();
    expect(f.counters()).toEqual({ ticketCreates: 1, ghCreates: 1, linkCreates: 1, advances: 1 });
    expect(f.db.prepare("SELECT request,accepted FROM implementation_jobs").get()).toMatchObject({
      request: "Fix dashboard\n\nRevised dashboard details",
      accepted: "New dashboard works",
    });
  } finally {
    await flow.close();
    f.db.close();
    rmSync(f.stateDir, { recursive: true, force: true });
  }
});

for (const mode of ["closed or unlabelled", "revoked on last read", "legacy listener"] as const)
  test(`a preapproved GitHub retry checks authorization: ${mode}`, async () => {
    const { githubTicketTracker } = await import("../../../packages/messaging/src/github.ts");
    const f = fixture(true);
    let calls = 0,
      removeAfterRead = false;
    const issue = { title: "Catalog", body: "Show all", open: true, labels: ["Ready"] };
    const github: Tracker = {
      repo: f.settings.githubRepo,
      async read() {
        const snapshot = structuredClone(issue);
        if (removeAfterRead) issue.labels = [];
        return snapshot;
      },
      async find() {
        return null;
      },
      async create() {
        throw new Error("existing issue only");
      },
    };
    let stamp = 1000;
    const flow = createPluginFlow({
      db: f.db,
      settings: f.settings,
      tracker: githubTicketTracker(github.repo, github),
      github,
      stateDir: f.stateDir,
      receipt: () => null,
      transport: {
        async send() {
          return { state: "sent", messageId: String(++stamp), sentAt: stamp };
        },
      },
      backend: {
        repo: github.repo,
        async advance() {
          if (++calls === 1) throw new Error("not launched");
          return { state: "running", runId: "run-2" };
        },
      },
    });
    try {
      for (const text of ["#12", "Show all", "confirm"])
        await flow.handle(f.msg(text, text, "user", ++stamp));
      await flow.reconcile();
      expect(calls).toBe(1);
      if (mode === "legacy listener") {
        const { createDeliveryQueue } = await import("../../../packages/messaging/src/delivery-queue.ts");
        const legacy = createDeliveryQueue({
          db: f.db,
          stateDir: f.stateDir,
          requester: "user",
          issues: { row: () => undefined, enabledFor: () => true },
          receipt: () => null,
          send: async () => ({ state: "sent" }),
          backend: {
            repo: github.repo,
            async advance() {
              calls++;
              return { state: "running", runId: "unauthorized" };
            },
          },
        })!;
        try {
          issue.open = false;
          legacy.resume("thread");
          await legacy.reconcile();
          expect(legacy.status("thread")?.state).toBe("queued");
          expect(calls).toBe(1);
          issue.open = true;
        } finally {
          await legacy.close();
        }
      } else if (mode === "revoked on last read") {
        removeAfterRead = true;
        flow.resume("thread");
        await flow.reconcile();
        expect(calls).toBe(1);
        removeAfterRead = false;
      }
      issue.open = false;
      flow.resume("thread");
      await flow.reconcile();
      issue.open = true;
      issue.labels = [];
      flow.resume("thread");
      await flow.reconcile();
      expect(calls).toBe(1);
      await flow.handle(f.msg("manual", "start delivery", "user", ++stamp));
      flow.resume("thread");
      await flow.reconcile();
      expect(flow.status("thread")?.runId).toBe("run-2");
      expect(calls).toBe(2);
    } finally {
      await flow.close();
      f.db.close();
      rmSync(f.stateDir, { recursive: true, force: true });
    }
  });
