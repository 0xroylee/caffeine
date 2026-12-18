// Opt-in host check. Keep it outside *.test.ts and never start a second listener.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createLarkChannel } from "@larksuite/channel";
import { groupDirectory } from "../../../plugins/lark/src/state-paths.ts";

type Job = { root: string; issue_url: string; pr_url: string; run_id: string };
const pkg = join(import.meta.dirname, "../../..");
const {
  LARK_APP_ID: app,
  LARK_APP_SECRET: secret,
  CAFFEINE_LARK_CHAT_ID: chat,
  CAFFEINE_LARK_STATE: state,
} = process.env;
if (!app || !secret || !chat || !state || process.argv[2] !== "--live") {
  throw new Error("Run with --live and the listener's environment file on the configured host.");
}

const scope = groupDirectory(state, app, chat);
const db = new DatabaseSync(join(scope, "receipts.sqlite"), { readOnly: true });
const cases = (() => {
  try {
    const jobs = db
      .prepare(
        "SELECT root, issue_url, pr_url, run_id FROM implementation_jobs WHERE state='review-ready' AND notified=1 ORDER BY rowid DESC LIMIT 4",
      )
      .all() as Job[];
    const delivery = db.prepare("SELECT receipt FROM deliveries WHERE id=?");
    return jobs.map((job) => {
      const key = createHash("sha256")
        .update(JSON.stringify(["status", app, chat, job.root, "implementation-pr-v1"]))
        .digest("hex");
      const receipt = delivery.get(key)?.receipt;
      if (typeof receipt !== "string" || !receipt)
        throw new Error("A completed job lacks its PR reply receipt.");
      return { ...job, receipt };
    });
  } finally {
    db.close();
  }
})();
if (!cases.length) throw new Error("No completed PR deliveries to verify in this group.");

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    encoding: "utf8",
    timeout: 15000,
  });
  if (result.status !== 0)
    throw new Error("Board or job command failed. Check the full build and group records.");
  return result.stdout;
}

const caffeine = join(pkg, "scripts/caffeine");
const { managed } = JSON.parse(run(caffeine, ["job", "list", "--scope", scope, "--json"])) as {
  managed: { issue: string; target: string; status: string; owner: string }[];
};
const channel = createLarkChannel({
  appId: app,
  appSecret: secret,
  domain: "https://open.larksuite.com",
  logger: { error() {}, warn() {}, info() {}, debug() {}, trace() {} },
});

async function read(id: string) {
  const [message] = await channel.fetchRawMessage(id, { cardContentType: null }).catch(() => {
    throw new Error("Lark read failed. Check network and message read access.");
  });
  if (
    !message ||
    message.message_id !== id ||
    !("chat_id" in message) ||
    message.chat_id !== chat ||
    ("deleted" in message && message.deleted)
  )
    throw new Error("Live message unavailable or outside the configured group.");
  return message;
}

for (const job of cases) {
  const flags = ["--scope", scope, "--thread", job.root, "--view", "threads", "--snapshot"];
  const board = run(caffeine, ["board", ...flags]);
  const lines = board.split("\n");
  if (
    board !== run(process.execPath, [join(pkg, "runtime/lark/board.mjs"), ...flags]) ||
    !board.includes("Thread  " + job.root) ||
    !lines.includes("Saved state  review-ready") ||
    !lines.includes("Issue  " + job.issue_url) ||
    !lines.includes("PR  " + job.pr_url)
  ) {
    throw new Error("Board entry points disagree with the saved delivery.");
  }
  if (
    !managed.some(
      (row) =>
        row.issue === job.issue_url &&
        row.target === job.run_id &&
        row.status === "review-ready" &&
        row.owner === "paseo",
    )
  )
    throw new Error("Managed job does not match the saved delivery.");
  await read(job.root);
  const reply = await read(job.receipt);
  let text: unknown;
  try {
    text = JSON.parse(reply.body?.content ?? "{}").text;
  } catch {
    throw new Error("Lark returned an unreadable PR reply.");
  }
  if (
    !("root_id" in reply) ||
    reply.root_id !== job.root ||
    reply.sender?.sender_type !== "app" ||
    reply.sender.id !== app ||
    typeof text !== "string" ||
    !text.trimEnd().endsWith(job.pr_url)
  ) {
    throw new Error("Live PR reply does not match its saved thread and PR.");
  }
}
console.log(
  "PASS: verified both board entry points, managed jobs and live PR replies for " +
    cases.length +
    " deliveries.",
);
