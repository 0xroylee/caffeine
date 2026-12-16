import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { createDeliveryQueue, type DeliveryBackend } from "../lark/delivery-queue.ts";
import {
  isCombinedConfirmation,
  isIssueConfirmation,
  issueReference,
  issueTitle,
  type Receipt,
  type Tracker,
} from "../lark/github.ts";
import { openDeliveryClaims } from "./claims.ts";
import type {
  ChatTransport,
  PluginMessage,
  PluginSettings,
  Ticket,
  TicketTracker,
} from "./contracts.ts";

type Row = {
  root: string;
  requester: string;
  title: string;
  request: string;
  accepted: string | null;
  summary_event: string | null;
  summary_input_at: number | null;
  summary_id: string | null;
  summary_at: number | null;
  confirmed: number;
  preapproved: number;
  approval_rules: string | null;
  start_authorized: number;
  confirmation_mode: string;
  github_snapshot: string | null;
  linked_existing: number;
  snapshot_body: string | null;
  ticket_id: string | null;
  ticket_url: string | null;
  ticket_claimed: number;
  github_url: string | null;
  github_claimed: number;
  link_claimed: number;
  linked: number;
  guide_id: string | null;
  guide_at: number | null;
};
const digest = (...items: unknown[]) =>
  createHash("sha256").update(JSON.stringify(items)).digest("hex");
class ChangedTicket extends Error {}
const confirm = (text: string) => /^confirm[.。!！]?$/iu.test(text) || isIssueConfirmation(text);
const start = (text: string) => /^(?:start delivery|開始實作)[.。!！]?$/iu.test(text);
const closed = (t: Ticket) =>
  /^(?:closed|canceled|cancelled|done|completed)$/i.test(t.state) ||
  /^(?:canceled|cancelled|completed)$/i.test(t.stateType ?? "");
const statusCommand = (text: string) => /^(?:status|進度)[.。!！]?$/iu.test(text);
const githubLinks = (text: string) => [
  ...new Set(
    (text.match(/https:\/\/github\.com\/[^\s<>/]+\/[^\s<>/]+\/issues\/[^\s<>)]+/gi) ?? []).map(
      (url) => url.replace(/[.,!;:]+$/u, ""),
    ),
  ),
];

export function createPluginFlow(options: {
  db: DatabaseSync;
  settings: PluginSettings;
  tracker: TicketTracker;
  github: Tracker;
  transport: ChatTransport;
  stateDir?: string;
  backend?: DeliveryBackend;
  receipt: (root: string, event: string) => string | null;
}) {
  const { db, settings, tracker, github, transport } = options;
  if (
    !settings.requester?.trim() ||
    !settings.namespace?.trim() ||
    !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(settings.githubRepo) ||
    github.repo.toLowerCase() !== settings.githubRepo.toLowerCase() ||
    !github.read ||
    (options.backend && options.backend.repo !== settings.githubRepo)
  )
    throw new Error(
      "Plugin requires an allowlisted requester and a matching readable GitHub repository.",
    );
  if (
    tracker.kind === "github" &&
    tracker.project.toLowerCase() !== settings.githubRepo.toLowerCase()
  )
    throw new Error("GitHub ticket and delivery repositories differ.");
  if (settings.autoStartReady && !(settings.readyStates?.length || settings.readyLabels?.length))
    throw new Error("Ready polling requires explicit states or labels.");
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_identity(id INTEGER PRIMARY KEY CHECK(id=1), identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plugin_threads(root TEXT PRIMARY KEY, requester TEXT NOT NULL, title TEXT NOT NULL, request TEXT NOT NULL, accepted TEXT, summary_event TEXT, summary_input_at INTEGER, summary_id TEXT, summary_at INTEGER, confirmed INTEGER NOT NULL DEFAULT 0, preapproved INTEGER NOT NULL DEFAULT 0, approval_rules TEXT, start_authorized INTEGER NOT NULL DEFAULT 0, linked_existing INTEGER NOT NULL DEFAULT 0, snapshot_body TEXT, ticket_id TEXT, ticket_url TEXT, ticket_claimed INTEGER NOT NULL DEFAULT 0, github_url TEXT, github_claimed INTEGER NOT NULL DEFAULT 0, link_claimed INTEGER NOT NULL DEFAULT 0, linked INTEGER NOT NULL DEFAULT 0, guide_id TEXT, guide_at INTEGER);
    CREATE TABLE IF NOT EXISTS plugin_events(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS plugin_summary_policies(root TEXT NOT NULL, event TEXT NOT NULL, policy TEXT NOT NULL, PRIMARY KEY(root,event));
    CREATE TABLE IF NOT EXISTS intake_questions(root TEXT PRIMARY KEY, kind TEXT NOT NULL, requester TEXT NOT NULL);`);
  const columns = db.prepare("PRAGMA table_info(plugin_threads)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "confirmation_mode"))
    db.exec("ALTER TABLE plugin_threads ADD COLUMN confirmation_mode TEXT NOT NULL DEFAULT ''");
  if (!columns.some((column) => column.name === "github_snapshot"))
    db.exec("ALTER TABLE plugin_threads ADD COLUMN github_snapshot TEXT");
  const identity = JSON.stringify([
    settings.namespace,
    settings.requester,
    settings.githubRepo.toLowerCase(),
    tracker.kind,
    tracker.project,
  ]);
  db.prepare("INSERT OR IGNORE INTO plugin_identity(id,identity) VALUES(1,?)").run(identity);
  if (
    (db.prepare("SELECT identity FROM plugin_identity WHERE id=1").get() as { identity: string })
      .identity !== identity
  )
    throw new Error("Plugin identity changed for this chat state.");
  const rules = () => JSON.stringify([settings.readyStates ?? [], settings.readyLabels ?? []]);
  const summaryPolicy = (root: string, event: string) => {
    const saved = db
      .prepare("SELECT policy FROM plugin_summary_policies WHERE root=? AND event=?")
      .get(root, event) as { policy: string } | undefined;
    if (!saved) return undefined;
    const value = JSON.parse(saved.policy) as {
      enabled?: unknown;
      rules?: unknown;
      manualCombined?: unknown;
    };
    if (typeof value.enabled !== "boolean" || typeof value.rules !== "string")
      throw new Error("Invalid presented ready policy.");
    const parsed = JSON.parse(value.rules) as unknown;
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      parsed.some((list) => !Array.isArray(list) || list.some((item) => typeof item !== "string"))
    )
      throw new Error("Invalid presented ready rules.");
    return {
      enabled: value.enabled,
      rules: value.rules,
      lists: parsed as [string[], string[]],
      manualCombined: value.manualCombined === true,
    };
  };
  const row = (root: string) =>
    db.prepare("SELECT * FROM plugin_threads WHERE root=?").get(root) as Row | undefined;
  function summaryText(
    r: Row,
    acceptance: string,
    presented: NonNullable<ReturnType<typeof summaryPolicy>>,
  ) {
    if (presented.manualCombined) {
      const readiness = presented.enabled
        ? ` “confirm” also authorizes automatic delivery at states ${JSON.stringify(presented.lists[0])} or labels ${JSON.stringify(presented.lists[1])}.`
        : " “confirm” files the ticket without starting delivery.";
      return `Brief: ${r.request}\nAcceptance: ${acceptance}\nReply “confirm and start” or “確認並開始” to file the ${tracker.kind} ticket and start delivery.${readiness} Reply “issue only” or “確認，只建 Issue” to file only.`;
    }
    const readiness = presented.enabled
      ? ` The team preapproved starting at states ${JSON.stringify(presented.lists[0])} or labels ${JSON.stringify(presented.lists[1])}.`
      : " This does not start delivery.";
    return `Brief: ${r.request}\nAcceptance: ${acceptance}\nReply “confirm” to file the ${tracker.kind} ticket.${readiness}`;
  }
  const marker = (root: string, type: string) =>
    `<!-- coffee-bean-${type} ${digest(settings.namespace, root, settings.githubRepo)} -->`;
  const issueBody = (r: Row) =>
    `${r.request}\n\n## Acceptance\n\n${r.accepted}\n\n${marker(r.root, "ticket")}`;
  const deliveryBody = (r: Row) =>
    `${r.request}\n\n## Acceptance\n\n${r.accepted}\n\nSource: ${r.ticket_url}\n\n${marker(r.root, "delivery")}`;
  const send = (root: string, event: string, text: string) => transport.send(root, event, text);
  const issues = {
    enabledFor: (user: string) => user === settings.requester,
    row: (root: string) => {
      const r = row(root);
      return r
        ? {
            repo: settings.githubRepo,
            confirmed: r.confirmed,
            accepted: r.accepted,
            request: r.request,
            url: r.github_url,
          }
        : undefined;
    },
  };
  const queue =
    options.stateDir && options.backend
      ? createDeliveryQueue({
          db,
          issues,
          requester: settings.requester,
          send,
          receipt: options.receipt,
          stateDir: options.stateDir,
          backend: options.backend,
          verifyStart: verifyRetry,
        })
      : null;
  const claims = queue ? openDeliveryClaims(options.stateDir!) : null;
  const locks = new Map<string, Promise<unknown>>();
  const serial = <T>(root: string, action: () => Promise<T>): Promise<T> => {
    const previous = locks.get(root) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    locks.set(root, next);
    return next.finally(() => {
      if (locks.get(root) === next) locks.delete(root);
    });
  };
  function validReceipt(receipt: Receipt) {
    return (
      receipt.state === "sent" &&
      typeof receipt.messageId === "string" &&
      !!receipt.messageId &&
      Number.isSafeInteger(receipt.sentAt) &&
      Number(receipt.sentAt) > 0
    );
  }
  function validTicket(t: Ticket, r: Row) {
    return (
      t.title === r.title &&
      t.body.trim() === (r.linked_existing ? (r.snapshot_body ?? "") : issueBody(r)).trim() &&
      !!t.id &&
      !!t.url
    );
  }
  async function ticketFor(r: Row): Promise<Ticket | null> {
    if (r.ticket_id) return tracker.read(r.ticket_id);
    const mark = marker(r.root, "ticket");
    let found = await tracker.find(mark);
    if (!found && !r.ticket_claimed) {
      const claimed = db
        .prepare(
          "UPDATE plugin_threads SET ticket_claimed=1 WHERE root=? AND ticket_claimed=0 AND ticket_id IS NULL",
        )
        .run(r.root).changes;
      if (claimed) {
        try {
          found = await tracker.create(r.title, issueBody(r));
        } catch {
          found = await tracker.find(mark);
        }
      }
    }
    if (!found) return null;
    if (!validTicket(found, r))
      throw new ChangedTicket("Ticket does not match the confirmed brief.");
    if (tracker.kind === "github" && !issueReference(settings.githubRepo, found.url))
      throw new Error("Unexpected GitHub ticket URL.");
    db.prepare(
      "UPDATE plugin_threads SET ticket_id=?,ticket_url=?,github_url=CASE WHEN ?='github' THEN ? ELSE github_url END WHERE root=? AND ticket_id IS NULL",
    ).run(found.id, found.url, tracker.kind, found.url, r.root);
    const saved = row(r.root)!;
    if (saved.ticket_id !== found.id || saved.ticket_url !== found.url)
      throw new Error("Ticket identity conflict.");
    return found;
  }
  async function file(root: string) {
    const r = row(root);
    if (!r?.confirmed || !r.accepted) throw new Error("No confirmed brief.");
    const ticket = await ticketFor(r);
    if (!ticket) {
      await send(
        root,
        "ticket-pending",
        "Ticket creation is pending reconciliation; no delivery has started.",
      );
      return;
    }
    if (!validTicket(ticket, r) || (r.ticket_url && ticket.url !== r.ticket_url))
      throw new ChangedTicket("Ticket no longer matches the confirmed brief.");
    // The persisted mode keeps replayed ticket notices identical across config changes.
    const next =
      r.confirmation_mode === "combined"
        ? "Delivery is authorized. Preparing the ticket for delivery."
        : r.confirmation_mode === "preapproved"
          ? "Delivery may start automatically if the approved readiness rules still apply and match. To start manually, reply “start delivery”."
          : "To start delivery, reply “start delivery”.";
    const receipt = await send(
      root,
      "ticket-filed-" + r.summary_event,
      `${r.linked_existing ? "Ticket linked" : "Ticket filed"}: ${ticket.url}\n${next}`,
    );
    if (validReceipt(receipt))
      db.prepare(
        "UPDATE plugin_threads SET guide_id=?,guide_at=? WHERE root=? AND guide_id IS NULL",
      ).run(receipt.messageId!, receipt.sentAt!, root);
  }
  async function verifyDeliveryIssue(url: string, r: Row, bind = false) {
    const ref = issueReference(settings.githubRepo, url);
    if (!ref) throw new Error("Unexpected GitHub issue URL.");
    const existing = await github.read!(ref.number);
    if (
      !existing.open ||
      existing.title !== r.title ||
      (r.linked_existing && tracker.kind === "github"
        ? existing.body.trim() !== (r.snapshot_body ?? "").trim()
        : !existing.body.includes(r.accepted!))
    )
      throw new ChangedTicket(
        "Linked GitHub issue does not match the confirmed brief or is closed.",
      );
    if (tracker.kind === "linear") {
      const snapshot = digest(existing.title, existing.body);
      if (bind)
        db.prepare(
          "UPDATE plugin_threads SET github_snapshot=? WHERE root=? AND github_snapshot IS NULL",
        ).run(snapshot, r.root);
      const saved = row(r.root)!.github_snapshot;
      if (saved && saved !== snapshot) throw new ChangedTicket("Linked GitHub issue changed.");
    }
  }
  async function inspectDeliveryIssue(root: string, ticket: Ticket): Promise<string | null> {
    const r = row(root)!;
    if (r.github_url) {
      if (
        tracker.kind === "linear" &&
        githubLinks(ticket.body).some((link) => link.toLowerCase() !== r.github_url!.toLowerCase())
      )
        throw new Error("Conflicting GitHub delivery links.");
      await verifyDeliveryIssue(r.github_url, r, true);
      return r.github_url;
    }
    const mark = marker(root, "delivery");
    const links = githubLinks(ticket.body);
    const matching = links.filter((url) => issueReference(settings.githubRepo, url));
    if (links.length > 1 || matching.length !== links.length)
      throw new Error("Linear ticket links multiple or out-of-repository delivery issues.");
    const found = await github.find(mark);
    if (found && !issueReference(settings.githubRepo, found))
      throw new Error("Unexpected GitHub issue URL.");
    if (found && matching[0] && found.toLowerCase() !== matching[0].toLowerCase())
      throw new Error("Conflicting GitHub delivery links.");
    const url = matching[0] ?? found;
    if (url) await verifyDeliveryIssue(url, r, true);
    return url ?? null;
  }
  async function deliveryIssue(root: string, inspected: string | null): Promise<string | null> {
    let r = row(root)!;
    if (r.github_url) return r.github_url;
    const mark = marker(root, "delivery");
    let url = inspected;
    if (!url && !r.github_claimed) {
      // Bind the intended contents before the write, even if its response or first read is lost.
      const body = deliveryBody(r);
      const claim = db
        .prepare(
          "UPDATE plugin_threads SET github_claimed=1,github_snapshot=? WHERE root=? AND github_claimed=0 AND github_url IS NULL",
        )
        .run(digest(r.title, body), root).changes;
      if (claim) {
        try {
          url = await github.create(r.title, body);
        } catch {
          url = await github.find(mark);
        }
      }
    }
    if (!url) return null;
    if (!issueReference(settings.githubRepo, url)) throw new Error("Unexpected GitHub issue URL.");
    db.prepare("UPDATE plugin_threads SET github_url=? WHERE root=? AND github_url IS NULL").run(
      url,
      root,
    );
    r = row(root)!;
    if (r.github_url !== url) throw new Error("GitHub issue identity conflict.");
    return url;
  }
  function ready(r: Row, ticket: Ticket) {
    const presented = r.summary_event ? summaryPolicy(r.root, r.summary_event) : undefined;
    return (
      settings.autoStartReady &&
      r.preapproved &&
      presented?.enabled &&
      presented.rules === r.approval_rules &&
      r.approval_rules === rules() &&
      (settings.readyStates?.includes(ticket.state) ||
        ticket.labels.some((label) => settings.readyLabels?.includes(label)))
    );
  }
  function currentTicket(r: Row, ticket: Ticket) {
    return (
      ticket.id === r.ticket_id &&
      ticket.url === r.ticket_url &&
      !closed(ticket) &&
      validTicket(ticket, r)
    );
  }
  function requestRevision(r: Row) {
    return send(
      r.root,
      "ticket-changed-" + r.summary_event,
      "The ticket or linked GitHub issue changed or is closed. Restore the confirmed issue, or reply with revised acceptance checks to review a fresh brief before delivery.",
    );
  }
  async function verifyRetry(root: string) {
    const r = row(root);
    if (!r?.confirmed || !r.ticket_id || !r.github_url || !r.accepted || !r.guide_id)
      throw new Error("No confirmed delivery for this thread.");
    if (tracker.kind === "linear" && !r.github_snapshot) {
      if (r.github_claimed) {
        db.prepare(
          "UPDATE plugin_threads SET github_snapshot=? WHERE root=? AND github_snapshot IS NULL",
        ).run(digest(r.title, deliveryBody(r)), root);
      } else {
        await send(
          root,
          "retry-held-legacy-" + r.summary_event,
          "Delivery is on hold because the original GitHub issue snapshot is unavailable. Check both tickets before requesting a fresh manual start.",
        );
        throw new Error("Missing original GitHub issue snapshot.");
      }
    }
    try {
      await verifyDeliveryIssue(r.github_url, r);
    } catch (error) {
      if (error instanceof ChangedTicket) await requestRevision(r);
      throw error;
    }
    // Read the source last. For GitHub this snapshot verifies the body, state and labels together.
    const ticket = await tracker.read(r.ticket_id);
    if (!currentTicket(r, ticket)) {
      await requestRevision(r);
      throw new ChangedTicket("The confirmed ticket changed.");
    }
    if (!r.start_authorized && !ready(r, ticket)) {
      await send(
        root,
        "retry-held-" + r.summary_event,
        "Delivery is on hold. Restore the confirmed ticket and its readiness, or request a manual start on the unchanged open ticket.",
      );
      throw new Error("The queued delivery no longer has a valid ticket and approval.");
    }
  }
  async function launch(root: string, preapproved: boolean) {
    if (!queue) {
      await send(root, "delivery-disabled", "Delivery is not configured; no work has started.");
      return;
    }
    const r = row(root);
    if (!r?.confirmed || !r.ticket_id || !r.accepted || (preapproved && !r.preapproved)) return;
    const ticket = await tracker.read(r.ticket_id);
    if (!currentTicket(r, ticket)) {
      await requestRevision(r);
      return;
    }
    if (preapproved && !ready(r, ticket)) return;
    // For an existing issue, finish every read-only validation before reserving the ticket.
    const inspected = await inspectDeliveryIssue(root, ticket);
    const linkMarker = marker(root, "github-link");
    let precheckedLink: boolean | undefined;
    async function checkTicketAgain() {
      const checkedAgain = await tracker.read(ticket.id);
      if (!currentTicket(r!, checkedAgain)) {
        throw new ChangedTicket("Ticket changed during delivery preparation.");
      }
      if (preapproved && !ready(r!, checkedAgain)) throw new Error("Ticket is no longer ready.");
    }
    if (inspected) {
      await verifyDeliveryIssue(inspected, r);
      if (tracker.kind === "linear" && !r.linked) {
        if (!tracker.findGithubLink || !tracker.linkGithub)
          throw new Error("Linear link operations unavailable.");
        precheckedLink = await tracker.findGithubLink(ticket, inspected, linkMarker);
      }
      await checkTicketAgain();
    }
    if (
      tracker.kind === "linear" &&
      !claims!.claim(`linear:${ticket.id.toLowerCase()}`, digest(settings.namespace, root))
    ) {
      db.prepare("UPDATE plugin_threads SET start_authorized=0 WHERE root=?").run(root);
      await send(
        root,
        "duplicate-linear-delivery",
        "This Linear ticket already has a delivery in another thread: " + ticket.url,
      );
      return;
    }
    const url = await deliveryIssue(root, inspected);
    if (!url) {
      await send(
        root,
        "github-pending",
        "GitHub issue creation is pending reconciliation; no delivery has started.",
      );
      return;
    }
    await verifyDeliveryIssue(url, r, true);
    const fresh = row(root)!;
    if (tracker.kind === "linear" && !fresh.linked) {
      if (!tracker.findGithubLink || !tracker.linkGithub)
        throw new Error("Linear link operations unavailable.");
      let linked = precheckedLink ?? (await tracker.findGithubLink(ticket, url, linkMarker));
      if (!linked && !fresh.link_claimed) {
        const claimed = db
          .prepare(
            "UPDATE plugin_threads SET link_claimed=1 WHERE root=? AND link_claimed=0 AND linked=0",
          )
          .run(root).changes;
        if (claimed) {
          try {
            await tracker.linkGithub(ticket, url, linkMarker);
          } catch {
            /* reconcile the marker below */
          }
          linked = await tracker.findGithubLink(ticket, url, linkMarker);
        }
      }
      if (!linked) {
        await send(
          root,
          "linear-link-pending",
          "The Linear-to-GitHub link is pending reconciliation; no delivery has started.",
        );
        return;
      }
      db.prepare("UPDATE plugin_threads SET linked=1 WHERE root=?").run(root);
    }
    const afterEffects = row(root)!;
    if (tracker.kind === "linear" || afterEffects.github_claimed || afterEffects.link_claimed) {
      // A write may have landed in this attempt or been recovered after interruption.
      await checkTicketAgain();
      await verifyDeliveryIssue(url, r);
    } else if (!inspected) await checkTicketAgain();
    if (!claims!.claim(url, digest(settings.namespace, root))) {
      db.prepare("UPDATE plugin_threads SET start_authorized=0 WHERE root=?").run(root);
      await send(
        root,
        "duplicate-delivery",
        "This GitHub issue already has a delivery in another thread: " + url,
      );
      return;
    }
    const job = queue.enqueue(root);
    // Keep the explicit start distinct from policy approval across restarts.
    if (job?.root === root) await queue.reconcile(root);
    else if (job)
      await send(root, "duplicate-delivery", "This GitHub issue already has a delivery: " + url);
  }
  async function handleMessage(msg: PluginMessage) {
    if (
      !msg.id ||
      !msg.root ||
      !msg.user ||
      !Number.isSafeInteger(msg.timestamp) ||
      msg.timestamp <= 0
    )
      return;
    const fingerprint = digest(msg),
      existing = db.prepare("SELECT fingerprint,done FROM plugin_events WHERE id=?").get(msg.id) as
        | { fingerprint: string; done: number }
        | undefined;
    if (existing && existing.fingerprint !== fingerprint)
      throw new Error("Message ID reused with different contents.");
    if (existing?.done) return;
    db.prepare("INSERT OR IGNORE INTO plugin_events(id,fingerprint) VALUES(?,?)").run(
      msg.id,
      fingerprint,
    );
    if (msg.user !== settings.requester) {
      db.prepare("UPDATE plugin_events SET done=1 WHERE id=?").run(msg.id);
      return;
    }
    let r = row(msg.root);
    const text = msg.text.trim();
    if (!r) {
      if (
        !msg.mention ||
        !text ||
        confirm(text) ||
        isCombinedConfirmation(text) ||
        start(text) ||
        statusCommand(text)
      ) {
        db.prepare("UPDATE plugin_events SET done=1 WHERE id=?").run(msg.id);
        return;
      }
      const refs =
        tracker.kind === "github"
          ? githubLinks(text)
          : [
              ...new Set(
                text.match(
                  /https:\/\/linear\.app\/[^\s/]+\/issue\/[A-Za-z0-9-]+(?:\/[^\s<>]*)?/gi,
                ) ?? [],
              ),
            ];
      const reference =
        tracker.kind === "github" && /^#[1-9]\d*$/.test(text)
          ? text
          : tracker.kind === "linear" && /^[A-Z][A-Z0-9]*-[1-9]\d*$/.test(text)
            ? text
            : refs[0];
      if (
        refs.length > 1 ||
        (tracker.kind === "github" && reference && !issueReference(settings.githubRepo, reference))
      )
        throw new Error("Supply one issue in the configured tracker.");
      if (reference) {
        const ghRef =
          tracker.kind === "github" ? issueReference(settings.githubRepo, reference)! : null;
        const linearId =
          tracker.kind === "linear"
            ? (/^https:\/\/linear\.app\/[^/]+\/issue\/([^/]+)/i.exec(reference)?.[1] ?? reference)
            : undefined;
        const ticket = await tracker.read(ghRef?.number ?? linearId!);
        if ((ghRef && ticket.url !== ghRef.url) || closed(ticket))
          throw new Error("The issue is unavailable or closed.");
        if (tracker.kind === "linear") {
          const actual = new URL(ticket.url).pathname.split("/");
          if (actual[3]?.toLowerCase() !== linearId!.toLowerCase())
            throw new Error("Unexpected Linear issue.");
          if (/^https:\/\//i.test(reference)) {
            const requested = new URL(reference).pathname.split("/");
            if (requested[1]?.toLowerCase() !== actual[1]?.toLowerCase())
              throw new Error("Unexpected Linear workspace.");
          }
        }
        db.prepare(
          "INSERT OR IGNORE INTO plugin_threads(root,requester,title,request,linked_existing,snapshot_body,ticket_id,ticket_url,github_url) VALUES(?,?,?,?,1,?,?,?,?)",
        ).run(
          msg.root,
          msg.user,
          ticket.title,
          `${ticket.title}\n\n${ticket.body}`,
          ticket.body,
          ticket.id,
          ticket.url,
          ghRef ? ticket.url : null,
        );
      } else
        db.prepare(
          "INSERT OR IGNORE INTO plugin_threads(root,requester,title,request) VALUES(?,?,?,?)",
        ).run(msg.root, msg.user, issueTitle(text), text);
      db.prepare(
        "INSERT OR IGNORE INTO intake_questions(root,kind,requester) VALUES(?,'github',?)",
      ).run(msg.root, msg.user);
      await send(
        msg.root,
        "brief-question",
        reference
          ? `Issue: ${reference}\n${row(msg.root)!.request}\nWhat observable outcome and acceptance checks should this ticket have?`
          : "What observable outcome and acceptance checks should this ticket have? Reply in this thread.",
      );
    } else if (r.requester !== msg.user) {
      /* sender is not the owner */
    } else if (statusCommand(text)) {
      const job = queue?.status(msg.root);
      await send(
        msg.root,
        "status-" + msg.id,
        job
          ? JSON.stringify(job)
          : r.ticket_url
            ? `Ticket: ${r.ticket_url}; delivery has not started.`
            : "No ticket has been filed yet.",
      );
    } else if (start(text)) {
      if (
        r.confirmed &&
        r.guide_at &&
        r.guide_id &&
        msg.timestamp > r.guide_at &&
        (!msg.parent || msg.parent === msg.root || msg.parent === r.guide_id)
      ) {
        if (!queue)
          await send(
            msg.root,
            "delivery-disabled",
            "Delivery is not configured; no work has started.",
          );
        else {
          db.prepare("UPDATE plugin_threads SET start_authorized=1 WHERE root=?").run(msg.root);
          await launch(msg.root, false);
        }
      } else
        await send(
          msg.root,
          "start-too-early-" + msg.id,
          "Confirm the brief and wait for the ticket link before starting delivery.",
        );
    } else if (confirm(text) || isCombinedConfirmation(text)) {
      const presented = r.summary_event ? summaryPolicy(msg.root, r.summary_event) : undefined;
      if (
        !r.accepted ||
        !r.summary_id ||
        !r.summary_at ||
        !presented ||
        (isCombinedConfirmation(text) && (!presented.manualCombined || !queue)) ||
        msg.timestamp <= r.summary_at ||
        (msg.parent && msg.parent !== msg.root && msg.parent !== r.summary_id)
      )
        await send(
          msg.root,
          "confirm-too-early-" + msg.id,
          "Review the latest brief before confirming.",
        );
      else {
        const combined = isCombinedConfirmation(text);
        const automatic = !!queue && !combined && !isIssueConfirmation(text) && presented.enabled;
        const confirmed = db
          .prepare(
            "UPDATE plugin_threads SET confirmed=1,preapproved=?,approval_rules=?,start_authorized=?,confirmation_mode=? WHERE root=? AND confirmed=0 AND summary_event=? AND summary_id=? AND summary_at=?",
          )
          .run(
            Number(automatic),
            presented.rules,
            Number(combined),
            combined ? "combined" : automatic ? "preapproved" : "ticket",
            msg.root,
            r.summary_event,
            r.summary_id,
            r.summary_at,
          );
        if (confirmed.changes || row(msg.root)?.confirmed) {
          await file(msg.root);
          if (confirmed.changes && combined && row(msg.root)?.guide_id)
            await launch(msg.root, false);
        } else
          await send(
            msg.root,
            "confirm-stale-" + msg.id,
            "The brief changed; review the latest summary before confirming.",
          );
      }
    } else if (text) {
      if (
        r.confirmed &&
        r.ticket_id &&
        !queue?.status(msg.root) &&
        msg.timestamp > (r.guide_at ?? r.summary_at ?? 0)
      ) {
        // Refresh only the approved snapshot. Keep ownership and all external write receipts.
        const ticket = await tracker.read(r.ticket_id);
        if (
          ticket.id === r.ticket_id &&
          ticket.url === r.ticket_url &&
          !closed(ticket) &&
          !validTicket(ticket, r)
        ) {
          db.prepare(
            `UPDATE plugin_threads SET title=?,request=?,snapshot_body=?,linked_existing=1,
              confirmed=0,preapproved=0,approval_rules=NULL,start_authorized=0,confirmation_mode='',github_snapshot=NULL,
              guide_id=NULL,guide_at=NULL,accepted=NULL,summary_id=NULL,summary_at=NULL
              WHERE root=? AND confirmed=1 AND summary_event=?`,
          ).run(
            ticket.title,
            ticket.title + "\n\n" + ticket.body,
            ticket.body,
            msg.root,
            r.summary_event,
          );
          r = row(msg.root)!;
        }
      }
      const changed = db
        .prepare(
          "UPDATE plugin_threads SET accepted=?,summary_event=?,summary_input_at=?,summary_id=NULL,summary_at=NULL WHERE root=? AND confirmed=0 AND (summary_input_at IS NULL OR summary_input_at<? OR (summary_input_at=? AND summary_event<=?))",
        )
        .run(text, msg.id, msg.timestamp, msg.root, msg.timestamp, msg.timestamp, msg.id);
      if (changed.changes) {
        db.prepare(
          "INSERT OR IGNORE INTO plugin_summary_policies(root,event,policy) VALUES(?,?,?)",
        ).run(
          msg.root,
          msg.id,
          JSON.stringify({
            enabled: !!queue && settings.autoStartReady === true,
            rules: rules(),
            manualCombined: !!queue,
          }),
        );
        const presented = summaryPolicy(msg.root, msg.id)!;
        const receipt = await send(msg.root, "summary-" + msg.id, summaryText(r, text, presented));
        if (validReceipt(receipt))
          db.prepare(
            "UPDATE plugin_threads SET summary_id=?,summary_at=? WHERE root=? AND summary_event=? AND confirmed=0",
          ).run(receipt.messageId!, receipt.sentAt!, msg.root, msg.id);
      }
    }
    db.prepare("UPDATE plugin_events SET done=1 WHERE id=?").run(msg.id);
  }
  return {
    handle: (msg: PluginMessage) =>
      serial(msg.root, async () => {
        try {
          await handleMessage(msg);
        } catch (error) {
          if (error instanceof ChangedTicket && row(msg.root))
            await requestRevision(row(msg.root)!);
          else if (msg.user === settings.requester)
            await send(
              msg.root,
              "operation-error-" + msg.id,
              "Could not complete this step. Check status before retrying.",
            );
          console.error("Plugin message handling failed:", (error as Error).message);
        }
      }),
    status: (root: string) => queue?.status(root) ?? null,
    issueUrl: (root: string) => row(root)?.ticket_url ?? null,
    resume(root: string) {
      if (!queue) throw new Error("Delivery is not configured.");
      return queue.resume(root);
    },
    retryOutbound: (root: string, event: string, retry: () => Promise<void>) =>
      serial(root, async () => {
        if (event === "implementation-pr-v1" || event.startsWith("implementation-blocked-"))
          return queue ? queue.retryRejectedNotice(root, event) : true;
        const current = row(root);
        if (
          !current ||
          (event.startsWith("summary-") &&
            (current.confirmed || event !== "summary-" + current.summary_event)) ||
          (event === "ticket-pending" && current.ticket_id) ||
          (event.startsWith("ticket-filed-") &&
            (!current.confirmed || event !== "ticket-filed-" + current.summary_event)) ||
          (event.startsWith("ticket-changed-") &&
            (!current.confirmed ||
              event !== "ticket-changed-" + current.summary_event ||
              !!queue?.status(root)?.runId)) ||
          (event.startsWith("retry-held-") &&
            (!current.confirmed ||
              (event !== "retry-held-" + current.summary_event &&
                event !== "retry-held-legacy-" + current.summary_event) ||
              !!queue?.status(root)?.runId)) ||
          (event === "brief-question" && current.accepted)
        )
          return false;
        if (event.startsWith("ticket-changed-") && current.ticket_id) {
          try {
            const ticket = await tracker.read(current.ticket_id);
            if (currentTicket(current, ticket)) {
              if (current.github_url) await verifyDeliveryIssue(current.github_url, current);
              return false;
            }
          } catch {
            // Keep the blocker retryable when its current state cannot be verified.
          }
        }
        await retry();
        return true;
      }),
    async reconcile() {
      for (const r of db
        .prepare(
          "SELECT * FROM plugin_threads WHERE confirmed=0 AND accepted IS NOT NULL AND summary_event IS NOT NULL AND summary_id IS NULL",
        )
        .all() as Row[]) {
        try {
          await serial(r.root, async () => {
            const current = row(r.root)!;
            if (
              current.confirmed ||
              current.summary_id ||
              !current.summary_event ||
              !current.accepted
            )
              return;
            const presented = summaryPolicy(current.root, current.summary_event);
            if (!presented) return;
            const receipt = await send(
              current.root,
              "summary-" + current.summary_event,
              summaryText(current, current.accepted, presented),
            );
            if (validReceipt(receipt))
              db.prepare(
                "UPDATE plugin_threads SET summary_id=?,summary_at=? WHERE root=? AND summary_event=? AND confirmed=0",
              ).run(receipt.messageId!, receipt.sentAt!, current.root, current.summary_event);
          });
        } catch (error) {
          console.error("Plugin summary reconciliation failed:", (error as Error).message);
        }
      }
      for (const r of db.prepare("SELECT * FROM plugin_threads WHERE confirmed=1").all() as Row[]) {
        try {
          await serial(r.root, async () => {
            if (!r.ticket_id || !r.guide_id) await file(r.root);
            const current = row(r.root)!;
            if (queue?.status(r.root)) return;
            if (current.start_authorized && current.ticket_id && current.guide_id)
              await launch(r.root, false);
            else if (
              settings.autoStartReady &&
              current.preapproved &&
              current.ticket_id &&
              current.guide_id
            )
              await launch(r.root, true);
          });
        } catch (error) {
          const reason = (error as Error).message;
          console.error("Plugin thread reconciliation failed:", reason);
          try {
            if (error instanceof ChangedTicket) {
              const current = row(r.root);
              if (current) await requestRevision(current);
              continue;
            }
            await send(
              r.root,
              "reconcile-error-" + digest(reason).slice(0, 16),
              "Unable to reconcile this ticket or delivery. Check its state and retry; no new delivery was started by this attempt.",
            );
          } catch {
            /* A later tick can retry a definitely-unsent status. */
          }
        }
      }
      await queue?.reconcile();
    },
    async close() {
      await Promise.allSettled(locks.values());
      await queue?.close();
      claims?.close();
    },
  };
}
