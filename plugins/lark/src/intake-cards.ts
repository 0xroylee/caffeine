import { isCombinedConfirmation } from "@caffeine/messaging/github";
import { confirmProduct } from "./product-action.ts";
import { guideView, type Guide } from "./store-guide.ts";
import type { CardActionEvent } from "@larksuite/channel";
import type { DatabaseSync } from "node:sqlite";

export type Option = string | { title: string; detail: string };
export type Question = {
  question: string;
  options: Option[];
  recommended?: number;
  delegable?: boolean;
};
export type IntakeCard =
  | { turn: string; kind: "guide"; guide: Guide }
  | { turn: string; kind: "question"; question: Question }
  | { turn: string; kind: "board" | "linked" | "github"; brief: string; delivery?: boolean };

const title = (option: Option) => (typeof option === "string" ? option : option.title);
export function optionLine(q: Question, i: number) {
  const option = q.options[i]!;
  const label = (q.recommended === i ? "⭐ " : "") + title(option);
  return (
    String.fromCharCode(65 + i) +
    ". " +
    label +
    (typeof option === "string" ? "" : " — " + option.detail)
  );
}

function choices(card: IntakeCard) {
  if (card.kind === "guide")
    return guideView(card.guide).actions.map((label) => ({
      label,
      answer: label,
      primary: label === confirmProduct,
    }));
  if (card.kind !== "question")
    return [
      { label: "✅ Confirm brief", answer: "confirm brief", primary: !card.delivery },
      { label: "✏️ Request changes", answer: "request changes", primary: false },
      ...(card.kind !== "board" && card.delivery ? [{ label: "Confirm and start", answer: "confirm and start", primary: true }] : []),
    ];
  const q = card.question;
  const options = q.options.map((option, i) => ({
    label:
      (q.recommended === i ? "⭐ " : "") +
      (Array.from(title(option)).length > 12 ? "Choice " + String.fromCharCode(65 + i) : title(option)),
    answer: optionLine(q, i),
    primary: q.recommended === i,
  }));
  if (q.delegable)
    options.push({ label: "🤝 You decide", answer: "You can make this design choice", primary: false });
  return options;
}

const plain = (content: string) => ({ tag: "plain_text", content });
const paragraph = (content: string) => ({ tag: "div", text: plain(content) });
export function renderCard(card: IntakeCard, footer?: string) {
  const question = card.kind === "question" ? card.question : undefined;
  const view = card.kind === "guide" ? guideView(card.guide) : undefined;
  const heading =
    view?.heading ?? (question ? "💬 " + question.question : "✅ Review the brief");
  const elements: object[] =
    card.kind === "question"
      ? card.question.options.map((_, i) => paragraph(optionLine(card.question, i)))
      : card.kind === "guide"
        ? view!.lines.map(paragraph)
        : [paragraph(card.brief)];
  if (footer) {
    elements.push(paragraph(footer));
  } else {
    const buttons = choices(card).map(({ label, primary }, index) => ({
      tag: "button",
      name: "intake_" + index,
      text: plain(label),
      width: "fill",
      type: primary ? "primary_filled" : "default",
      behaviors: [{ type: "callback", value: { actionId: "coffee.intake", index } }],
    }));
    if (view?.link) {
      elements.push({
        tag: "button",
        text: plain(view.link.label),
        type: "primary_filled",
        width: "fill",
        behaviors: [
          {
            type: "open_url",
            default_url: view.link.url,
            pc_url: "",
            ios_url: "",
            android_url: "",
          },
        ],
      });
    }
    // Limit each row to two buttons on narrow clients.
    for (let i = 0; i < buttons.length; i += 2) {
      elements.push({
        tag: "column_set",
        flex_mode: "stretch",
        columns: buttons.slice(i, i + 2).map((button) => ({
          tag: "column",
          width: "weighted",
          weight: 1,
          elements: [button],
        })),
      });
    }
    if (view && card.kind === "guide") {
      if (card.guide.intent !== "product" || view.actions.length === 1)
        elements.push(paragraph("Mention me in this thread to add details."));
    } else
      elements.push(
        paragraph(
          card.kind === "github" && card.delivery
            ? "Tap “Confirm and start” to file the issue and start delivery. Reply “issue only” to file the issue separately."
            : card.kind === "linked" && card.delivery
              ? "Tap “Confirm and start” to approve the brief and start delivery."
          : card.kind === "github"
            ? "Tapping “Confirm brief” saves the brief. To file a GitHub issue, mention me in this thread and reply “issue only”."
            : question
              ? "You can also mention me in this thread with a choice letter or more details."
              : "You can also mention me in this thread and reply “confirm brief” or describe a change.",
        ),
      );
  }
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: { title: plain(heading), template: footer ? "grey" : "blue" },
    body: { elements },
  };
}

type Row = {
  id: string;
  root: string;
  spec: string;
  receipt: string;
  sent_at: number;
  requester: string;
  choice: number | null;
  stamp: number;
  state: string;
  closed: string | null;
};
export type Click = {
  id: string;
  root: string;
  card: IntakeCard;
  receipt: string;
  requester: string;
  answer: string;
  stamp: number;
  edit: boolean;
};
const warning = (content: string) => ({ toast: { type: "warning", content } });

// The receipt, not a root or command supplied in the callback, identifies the action.
export function createCards(db: DatabaseSync, chatId: string, now: () => number) {
  db.exec(`CREATE TABLE IF NOT EXISTS intake_cards(
    id TEXT PRIMARY KEY, root TEXT NOT NULL, spec TEXT NOT NULL,
    choice INTEGER, stamp INTEGER, state TEXT NOT NULL DEFAULT 'open');
    CREATE TABLE IF NOT EXISTS intake_product_results(id TEXT PRIMARY KEY, result TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS intake_card_root ON intake_cards(root,state);
    CREATE INDEX IF NOT EXISTS delivery_receipt ON deliveries(receipt);`);
  if (!db.prepare("PRAGMA table_info(intake_cards)").all().some((column) => column.name === "closed"))
    db.exec("ALTER TABLE intake_cards ADD COLUMN closed TEXT");
  const rows = `SELECT c.*,d.receipt,d.sent_at,q.requester FROM intake_cards c
    JOIN deliveries d ON d.id=c.id JOIN intake_questions q ON q.root=c.root WHERE `;
  function readClick(row: Row): Click {
    const card = JSON.parse(row.spec) as IntakeCard;
    const answer = choices(card)[row.choice!]!.answer;
    return {
      id: "card-" + row.id,
      root: row.root,
      receipt: row.receipt,
      requester: row.requester,
      stamp: row.stamp,
      card,
      answer,
      edit: card.kind !== "question" && card.kind !== "guide" && row.choice === 1,
    };
  }
  function current(root: string, card: IntakeCard) {
    const last = db
      .prepare("SELECT id FROM grill_turns WHERE root=? ORDER BY stamp DESC,id DESC LIMIT 1")
      .get(root);
    if (last?.id !== card.turn) return false;
    if (
      db
        .prepare("SELECT 1 FROM grill_board_confirmations WHERE root=? AND turn_id=?")
        .get(root, card.turn)
    )
      return false;
    const issue = db
      .prepare("SELECT confirmed,summary_sent,summary_key FROM github_intake WHERE root=?")
      .get(root);
    return (
      !issue?.confirmed &&
      ((card.kind !== "linked" && card.kind !== "github") ||
        (issue?.summary_sent === 1 && issue.summary_key === "github-summary-" + card.turn))
    );
  }
  function markClosed(id: string, outcome: "ok" | "failed") {
    db.prepare("UPDATE intake_cards SET closed=? WHERE id=? AND closed IS NULL").run(outcome, id);
  }
  return {
    async productResult(id: string, submit: () => Promise<string>) {
      const saved = db.prepare("SELECT result FROM intake_product_results WHERE id=?").get(id);
      if (saved) return String(saved.result);
      const result = await submit();
      db.prepare("INSERT INTO intake_product_results VALUES(?,?)").run(id, result);
      return result;
    },
    prepare(id: string, root: string, card: IntakeCard) {
      // Legacy fixed-question threads have no interview turn to bind to.
      if (!db.prepare("SELECT 1 FROM grill_turns WHERE root=? AND id=?").get(root, card.turn))
        return;
      db.prepare("INSERT OR IGNORE INTO intake_cards(id,root,spec) VALUES(?,?,?)").run(
        id,
        root,
        JSON.stringify(card),
      );
      const row = db.prepare("SELECT spec,state FROM intake_cards WHERE id=?").get(id)!;
      return row.state === "text" ? undefined : renderCard(JSON.parse(String(row.spec)));
    },
    toClose(root: string) {
      const candidates = db.prepare(rows + "c.root=? AND c.closed IS NULL AND d.receipt IS NOT NULL AND c.state IN ('open','pending','done')").all(root) as Row[];
      return candidates.flatMap((row) => {
        let card: IntakeCard;
        try {
          card = JSON.parse(row.spec) as IntakeCard;
        } catch {
          markClosed(row.id, "failed");
          return [];
        }
        if (row.state === "open" && current(root, card)) return [];
        const label = row.choice === null ? undefined : choices(card)[row.choice]?.label;
        if (row.choice !== null && !label) {
          markClosed(row.id, "failed");
          return [];
        }
        const footer = label ? "✅ Selected: " + label : "Closed · See the latest reply";
        return [{ id: row.id, receipt: row.receipt, content: renderCard(card, footer) }];
      });
    },
    markClosed,
    fallback(id: string) {
      db.prepare("UPDATE intake_cards SET state='text' WHERE id=?").run(id);
    },
    accept(evt: CardActionEvent, schedule: (click: Click) => void) {
      const value = evt.action.value as { actionId?: string; index?: number } | null;
      if (
        evt.chatId !== chatId ||
        evt.action.tag !== "button" ||
        value?.actionId !== "coffee.intake" ||
        !Number.isInteger(value.index)
      )
        return warning("This option is unavailable.");
      const row = db.prepare(rows + "d.receipt=?").get(evt.messageId) as Row | undefined;
      if (!row || row.requester !== evt.operator.openId) return warning("Only the original requester can answer.");
      const card = JSON.parse(row.spec) as IntakeCard;
      const option = choices(card)[value.index!];
      if (!option || !row.sent_at || row.state !== "open" || row.closed !== null || !current(row.root, card))
        return warning("This card is no longer active. See the latest reply.");
      if (
        card.kind === "guide" &&
        card.guide.intent === "product" &&
        card.guide.proposal &&
        option.answer === confirmProduct &&
        now() >= card.guide.proposal.expiresAt
      )
        return warning("This preview has expired. Mention me to refresh the product details.");
      const stamp = Math.max(now(), row.sent_at + 1);
      if (
        !db
          .prepare(
            "UPDATE intake_cards SET choice=?,stamp=?,state='pending' WHERE id=? AND state='open' AND closed IS NULL",
          )
          .run(value.index!, stamp, row.id).changes
      )
        return warning("Answer already received.");
      schedule(readClick({ ...row, choice: value.index!, stamp }));
      return {
        toast: { type: "success", content: "Answer received" },
        card: { type: "raw", data: renderCard(card, "✅ Selected: " + option.label) },
      };
    },
    pending: () =>
      (db.prepare(rows + "c.state='pending' ORDER BY c.stamp").all() as Row[]).map(readClick),
    canResume(click: Click) {
      if (current(click.root, click.card)) return true;
      // A crash can follow a persisted turn or confirmation but precede its reply.
      const last = db
        .prepare("SELECT id FROM grill_turns WHERE root=? ORDER BY stamp DESC,id DESC LIMIT 1")
        .get(click.root);
      if (last?.id === click.id) return true;
      if (last?.id !== click.card.turn) return false;
      if (isCombinedConfirmation(click.answer)) return !!db.prepare("SELECT 1 FROM github_combined_intents WHERE root=? AND event=?").get(click.root, click.id);
      // Never undo a typed confirmation that was queued just before a click.
      if (click.edit) {
        const issue = db
          .prepare("SELECT confirmed,summary_sent FROM github_intake WHERE root=?")
          .get(click.root);
        return issue?.confirmed === 0 && issue.summary_sent === 0;
      }
      return !!db
        .prepare("SELECT 1 FROM grill_board_confirmations WHERE root=? AND event=? AND turn_id=?")
        .get(click.root, click.id, click.card.turn);
    },
    finish(click: Click) {
      db.prepare("UPDATE intake_cards SET state='done' WHERE id=?").run(click.id.slice(5));
    },
  };
}
