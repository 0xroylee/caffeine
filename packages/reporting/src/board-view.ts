import { readWorkflow, type Workflow } from "@caffeine/core/workflow/engine";
import { decodeExecutionProgress, latestProgress, type ExecutionProgress } from "@caffeine/core/checkpoints";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReportingCapability } from "@caffeine/plugin-contract";
import type { LarkViews } from "@caffeine/core/shared/lark-views";
import type { Blueprint } from "./board-blueprint.ts";
import type { HerdrView } from "./board-herdr.ts";
import type { JobView } from "@caffeine/core/jobs/store";
import type { Sample } from "@caffeine/core/performance/store";
import type { RunIndex } from "./board-runs.ts";
export { piSessionPath } from "./board-herdr.ts";

export const readProgress: ReportingCapability["readProgress"] = latestProgress;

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
export type Agent = {
  title: string;
  id: string;
  provider: string;
  status: string;
  piSession?: { path: string; checkout: string };
};
type Event = { time: number; text: string; source: string };
export type BoardView = {
  sourceLabel?: string;
  statusSource?: string;
  threads: Thread[];
  selected?: Thread;
  localRun?: boolean;
  workflow?: Workflow | undefined;
  runs?: RunIndex;
  progress?: ReturnType<typeof readProgress>;
  progressNotice?: string;
  execution?: ExecutionProgress;
  events: Event[];
  workers: { role: string; id: string; details?: string }[];
  agents: Agent[];
  herdr?: HerdrView;
  localJobs?: JobView[];
  notices: string[];
  performance?: { samples: Sample[]; recommendationSamples?: Sample[]; filters: string; notice?: string };
};

export interface ScopedBoardViews extends LarkViews {
  readonly blueprint: Blueprint;
  groupDirectory(state: string, app: string, chat: string): string;
  readBoard(
    scope: string,
    root?: string,
    deliveryDir?: string,
    agentRoot?: string,
    includeSessions?: boolean,
  ): BoardView;
  loadProgress(view: BoardView, run?: string, deliveryDir?: string): void;
}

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

export function loadLocalProgress(view: BoardView, run: string) {
  view.localRun = true;
  try {
    view.progress = readProgress(run);
    view.workflow = readWorkflow(run);
    loadExecution(view, run);
    // Older Orca controllers saved the Herdr default; keep snapshots immutable.
    if (view.workflow?.runtime === "orca" && view.progress?.data.title === "Local Herdr delivery")
      view.progress = {
        ...view.progress,
        data: { ...view.progress.data, title: "Local Orca delivery" },
      };
  } catch {
    view.progressNotice = "Progress unavailable. Check the run directory and latest saved revision.";
  }
}

export function loadExecution(view: BoardView, run: string) {
  try { view.execution = decodeExecutionProgress(JSON.parse(readFileSync(join(run, "execution.json"), "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      view.notices.push("Execution settings unavailable. Saved data was retained.");
  }
}
