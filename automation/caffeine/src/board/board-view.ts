import { readWorkflow, type Workflow } from "../workflow/engine.ts";
import { latestProgress } from "../checkpoints.ts";
import type { HerdrView } from "./board-herdr.ts";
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

export function loadLocalProgress(view: BoardView, run: string) {
  view.localRun = true;
  try {
    view.progress = latestProgress(run);
    view.workflow = readWorkflow(run);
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
