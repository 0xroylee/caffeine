import { readWorkflow, type Workflow } from "../workflow/engine.ts";
import { latestProgress } from "../checkpoints.ts";
import { runDirName, runsRoot } from "./run-paths.ts";
import {
  readReports,
  reportVerdict,
  validPlan,
  type ReviewPlan,
} from "../intake-task/checkpoint-review.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { piSessionPath, type HerdrView } from "./board-herdr.ts";
import type { JobView } from "../workers/store.ts";
import type { Sample } from "../performance/store.ts";

export type Thread = {
  root: string;
  boardId: string;
  title: string | null;
  issue: string | null;
  confirmed: number | null;
  briefSent: number | null;
  boardConfirmed: number;
  state: string | null;
  runId: string | null;
  pr: string | null;
  reason: string | null;
};
type Agent = {
  title: string;
  id: string;
  provider: string;
  status: string;
  piSession?: { path: string; checkout: string };
};
type Event = { time: number; text: string; source: string };
export type BoardView = {
  threads: Thread[];
  selected?: Thread;
  localRun?: boolean;
  workflow?: Workflow | undefined;
  progress?: ReturnType<typeof latestProgress>;
  progressNotice?: string;
  events: Event[];
  workers: { role: string; id: string; details?: string }[];
  agents: Agent[];
  herdr?: HerdrView;
  localJobs?: JobView[];
  notices: string[];
  performance?: { samples: Sample[]; recommendationSamples?: Sample[]; filters: string; notice?: string };
};
export const emptyBoard = (): BoardView => ({
  threads: [],
  events: [],
  workers: [],
  agents: [],
  notices: [],
});

export function stage(thread: Thread) {
  if (thread.state) return thread.state;
  if (thread.confirmed) return thread.issue ? "ready for kickoff" : "issue filing pending";
  if (thread.boardConfirmed) return "brief saved on Board";
  if (thread.briefSent) return "awaiting confirmation";
  return "intake";
}

function objectFile(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid record");
  return value as Record<string, unknown>;
}

type SavedRecord = { name: string; data: Record<string, unknown> };
function agentRecords(dir: string): SavedRecord[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({
      name,
      data: objectFile(join(dir, name)),
    }));
}

function uniqueSessionPaths(
  dirs: string[],
  primary: string,
  records: SavedRecord[],
  scope: { checkout: string; workspaceId: string; coordinator: string },
  candidates: Map<string, string>,
) {
  const ids = new Map<string, number>();
  const claims = new Map<string, number>();
  try {
    for (const dir of dirs) {
      for (const { name, data } of dir === primary ? records : agentRecords(dir)) {
        const fileId = name.slice(0, -5);
        ids.set(fileId, (ids.get(fileId) ?? 0) + 1);
        if (typeof data.id === "string" && data.id !== fileId)
          ids.set(data.id, (ids.get(data.id) ?? 0) + 1);

        if (typeof data.cwd === "string" && data.cwd !== scope.checkout) continue;
        if (typeof data.workspaceId === "string" && data.workspaceId !== scope.workspaceId)
          continue;
        // Even a stale or duplicated run can contest the path of an otherwise eligible worker.
        const saved = data.persistence;
        if (
          saved &&
          typeof saved === "object" &&
          "nativeHandle" in saved &&
          typeof saved.nativeHandle === "string"
        )
          claims.set(saved.nativeHandle, (claims.get(saved.nativeHandle) ?? 0) + 1);
      }
    }
  } catch {
    // Incomplete metadata cannot establish unique ownership.
    return new Map<string, string>();
  }
  if (ids.get(scope.coordinator) !== 1) return new Map<string, string>();
  return new Map(
    [...candidates].filter(([id, path]) => ids.get(id) === 1 && claims.get(path) === 1),
  );
}

// The saved Paseo agent files are grouped by checkout. Locate the display rows through
// the recorded coordinator. Only the opt-in Herdr lookup needs to verify sibling claims.
function workspaceAgents(
  root: string,
  checkout: string,
  coordinator: string,
  sessionWorkerIds?: Set<string>,
): Agent[] {
  if (!/^[\w-]+$/.test(coordinator) || !existsSync(root)) return [];
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name));
  for (const dir of dirs) {
    const anchor = join(dir, coordinator + ".json");
    if (!existsSync(anchor)) continue;
    const leader = objectFile(anchor);
    if (
      leader.id !== coordinator ||
      leader.cwd !== checkout ||
      typeof leader.workspaceId !== "string" ||
      !leader.workspaceId
    )
      continue;
    const records = agentRecords(dir);
    const candidates = new Map<string, string>();
    const agents: Agent[] = [];
    for (const { name, data: agent } of records) {
      if (
        agent.cwd !== checkout ||
        agent.workspaceId !== leader.workspaceId ||
        typeof agent.id !== "string" ||
        name !== agent.id + ".json"
      )
        continue;
      if (sessionWorkerIds?.has(agent.id)) {
        const path = piSessionPath(agent);
        if (path) candidates.set(agent.id, path);
      }
      agents.push({
        id: agent.id,
        title: typeof agent.title === "string" ? agent.title : "?",
        provider: typeof agent.provider === "string" ? agent.provider : "?",
        status: typeof agent.lastStatus === "string" ? agent.lastStatus : "?",
      });
    }
    if (candidates.size) {
      const paths = uniqueSessionPaths(
        dirs,
        dir,
        records,
        { checkout, workspaceId: leader.workspaceId, coordinator },
        candidates,
      );
      for (const agent of agents) {
        const path = paths.get(agent.id);
        if (path) agent.piSession = { path, checkout };
      }
    }
    return agents.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }
  return [];
}

export function issuePath(deliveryDir: string, url: string) {
  const ref =
    /^https:\/\/github\.com\/([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)\/issues\/([1-9]\d*)$/i.exec(url);
  const [, owner, name, number] = ref ?? [];
  if (!owner || !name || !number || name === "." || name === "..") return;
  // GitHub preserves URL casing while delivery uses the configured repository spelling.
  const matches = (parent: string, part: string) =>
    readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.toLowerCase() === part.toLowerCase())
      .map((entry) => join(parent, entry.name));
  const dirs = (existsSync(deliveryDir) ? matches(deliveryDir, owner) : [])
    .flatMap((path) => matches(path, name))
    .map((path) => join(path, number))
    .filter((path) => existsSync(path));
  if (dirs.length > 1) throw new Error("Ambiguous delivery directory");
  // Historical worker records can outlive their checkout.
  const dir = dirs[0] ?? join(deliveryDir, owner, name, number);
  return { dir, repo: owner + "/" + name, number };
}

export function loadProgress(
  view: BoardView,
  run?: string,
  deliveryDir?: string,
  root = runsRoot(),
) {
  try {
    if (run) {
      view.progress = latestProgress(run);
      view.workflow = readWorkflow(run);
      return;
    }
    const t = view.selected;
    if (!t?.runId || !t.issue) return;
    if (!deliveryDir) {
      view.progressNotice = "Set COFFEE_DELIVERY_STATE to locate this run.";
      return;
    }
    const issue = issuePath(deliveryDir, t.issue);
    if (!issue) return;
    const handoffs = join(issue.dir, "handoffs");
    if (!existsSync(handoffs)) return;
    const attempts = [];
    for (const file of readdirSync(handoffs)) {
      if (!file.endsWith(".receipt.json")) continue;
      const receipt = objectFile(join(handoffs, file));
      if (receipt.runId !== t.runId) continue;
      if (typeof receipt.attempt !== "string" || !/^[0-9a-f-]{36}$/.test(receipt.attempt))
        throw new Error("Invalid handoff attempt");
      attempts.push(receipt.attempt);
    }
    if (!attempts.length) return;
    if (attempts.length !== 1) throw new Error("Ambiguous handoff");
    const dir = join(root, runDirName(issue.repo, issue.number, attempts[0]!));
    if (!existsSync(dir)) return;
    const latest = latestProgress(dir);
    if (latest && (latest.data.coordinatorId !== t.runId || latest.data.issue !== t.issue))
      throw new Error("Unmatched run");
    view.progress = latest;
    view.workflow = readWorkflow(dir);
  } catch {
    view.progressNotice =
      "Progress unavailable. Check the run directory and latest saved revision.";
  }
}

function workerEvidence(
  view: BoardView,
  deliveryDir: string,
  agentRoot: string,
  includeSessions: boolean,
) {
  const t = view.selected;
  if (!t?.runId || !t.issue) return;
  const issue = issuePath(deliveryDir, t.issue);
  if (!issue) return;
  const { dir } = issue;
  const release = join(dir, "release.json");
  if (t.state === "review-ready" && t.pr && existsSync(release)) {
    try {
      const r = objectFile(release);
      const planFile = join(dir, "review-plan.json");
      if (existsSync(planFile)) {
        const plan: ReviewPlan = JSON.parse(readFileSync(planFile, "utf8"));
        const reports = readReports(readFileSync(join(dir, "review.txt"), "utf8"));
        if (
          r.prUrl !== t.pr ||
          !validPlan(plan, []) ||
          plan.tree !== r.tree ||
          plan.implementerRunId !== r.implementerRunId ||
          plan.assignments.some((a) => a.reviewerRunId === t.runId)
        )
          throw new Error("Invalid review assignments");
        view.workers.push({ role: "Implementer", id: plan.implementerRunId });
        for (const a of plan.assignments) {
          const verdict = reportVerdict(plan.tree, reports?.[a.attempt], a, plan) ?? "missing";
          const scopes = a.scopes.map((s) => s.id).join(", ");
          view.workers.push({
            role: "Reviewer",
            id: a.reviewerRunId,
            details: [plan.checkpoint, a.mode, scopes, verdict].join(" · "),
          });
        }
      } else if (
        r.prUrl === t.pr &&
        typeof r.implementerRunId === "string" &&
        r.implementerRunId &&
        typeof r.reviewerRunId === "string" &&
        r.reviewerRunId &&
        r.reviewerRunId !== r.implementerRunId &&
        r.reviewerRunId !== t.runId
      ) {
        view.workers.push(
          { role: "Implementer", id: r.implementerRunId },
          { role: "Reviewer", id: r.reviewerRunId },
        );
      } else view.notices.push("Release identities do not match the saved delivery.");
    } catch {
      view.notices.push("Could not read the release identities.");
    }
  }
  view.agents = workspaceAgents(
    agentRoot,
    resolve(dir, "checkout"),
    t.runId,
    includeSessions ? new Set(view.workers.map((w) => w.id)) : undefined,
  );
}

function readMessages(view: BoardView, scope: string) {
  if (!view.selected) return;
  // The local SDK backend starts a scheduler. Query its pinned 0.57 read model
  // directly, so opening this terminal cannot deliver a pending Board action.
  const db = new DatabaseSync(join(scope, "board", "local.db"), { readOnly: true });
  try {
    const untitled = view.threads.filter((thread) => !thread.title);
    if (untitled.length) {
      const titles = db
        .prepare(`SELECT id, substr(json_extract(data,'$.text'),1,96) AS title
        FROM board_messages WHERE id IN (SELECT value FROM json_each(?))
        AND channel='requests' AND re IS NULL AND deleted=0`)
        .all(JSON.stringify(untitled.map((thread) => thread.boardId)));
      const byId = new Map(titles.map((row) => [String(row.id), row.title]));
      for (const thread of untitled) {
        const title = byId.get(String(thread.boardId));
        if (typeof title === "string") thread.title = title;
      }
    }
    const rows = db
      .prepare(`SELECT created_at AS time, substr(json_extract(data,'$.text'),1,220) AS text
      FROM board_messages WHERE channel='requests' AND deleted=0 AND (id=? OR re=?)
      ORDER BY created_at DESC,id DESC LIMIT 30`)
      .all(view.selected.boardId, view.selected.boardId);
    for (const row of rows)
      view.events.push({ time: Number(row.time), text: String(row.text), source: "Board" });
  } finally {
    db.close();
  }
}

export function readBoard(
  scope: string,
  root?: string,
  deliveryDir?: string,
  agentRoot = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "agents"),
  includeSessions = false,
) {
  const view = emptyBoard();
  const path = join(scope, "receipts.sqlite");
  if (!existsSync(path)) throw new Error("No Coffee Bean receipts at " + path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("BEGIN");
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
        .all()
        .map((r) => r.name),
    );
    // Delivery, GitHub intake and the interview can be absent in older or Board-only groups.
    const issues = tables.has("github_intake")
      ? "github_intake"
      : "(SELECT NULL AS root, NULL AS title, NULL AS confirmed, NULL AS summary_sent, NULL AS url WHERE 0)";
    const jobs = tables.has("implementation_jobs")
      ? "implementation_jobs"
      : "(SELECT NULL AS root, NULL AS issue_url, NULL AS state, NULL AS run_id, NULL AS pr_url, NULL AS reason WHERE 0)";
    const confirmed =
      tables.has("grill_board_confirmations") && tables.has("grill_turns")
        ? `EXISTS(SELECT 1 FROM grill_board_confirmations c WHERE c.root=t.root AND c.turn_id=(
          SELECT id FROM grill_turns WHERE root=t.root ORDER BY stamp DESC,id DESC LIMIT 1))`
        : "0";
    view.threads = db
      .prepare(`SELECT t.root, t.board_id AS boardId, g.title, g.confirmed,
      g.summary_sent AS briefSent, coalesce(j.issue_url,g.url) AS issue,
      j.state, j.run_id AS runId, j.pr_url AS pr, j.reason, ${confirmed} AS boardConfirmed
      FROM threads t LEFT JOIN ${issues} g ON g.root=t.root LEFT JOIN ${jobs} j ON j.root=t.root
      ORDER BY t.rowid DESC`)
      .all() as Thread[];
    const selected =
      root === undefined ? view.threads[0] : view.threads.find((t) => t.root === root);
    if (selected) view.selected = selected;
    if (selected?.issue && tables.has("issue_activity")) {
      const rows = db
        .prepare(`SELECT occurred_at,kind FROM issue_activity WHERE issue_url=? COLLATE NOCASE
        ORDER BY occurred_at DESC,id DESC LIMIT 30`)
        .all(selected.issue);
      for (const row of rows)
        view.events.push({
          time: Number(row.occurred_at),
          text: String(row.kind),
          source: "Delivery",
        });
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  try {
    readMessages(view, scope);
  } catch {
    view.notices.push("Board messages unavailable. Check board/local.db and its schema.");
  }
  view.events.sort((a, b) => a.time - b.time);
  if (view.selected?.runId) view.workers.push({ role: "Coordinator", id: view.selected.runId });
  if (deliveryDir) {
    try {
      workerEvidence(view, deliveryDir, agentRoot, includeSessions);
    } catch {
      view.notices.push("Paseo run evidence unavailable.");
    }
  }
  return view;
}
