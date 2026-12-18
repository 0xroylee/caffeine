import { execFileSync } from "node:child_process";
import { gitEnv } from "../intake-task/repo-config.ts";
import type { CorrectionContext } from "./correction.ts";
import type { Workflow } from "./engine.ts";

const coverage =
  "Trace the same rule through related entry points, recovery paths and existing callers. Check what must stay unchanged, including removed or replaced evidence. Test a nearby counterexample and a valid control. Finish the assigned scope and group all demonstrated violations by cause in one report. Verify current receipts and give a fresh verdict on this tree.";

export const fullReview = {
  mode: "full",
  guidance: "Review the full frozen change for the assigned scope. " + coverage,
} as const;

// Scheduling advice only. No historical report can fill a current assignment.
export function reviewFocus(flow: Workflow, context: CorrectionContext | undefined, repo: string) {
  const prior = context?.reviews.at(-1);
  const tree = flow.tree;
  if (
    !prior?.complete ||
    !tree ||
    prior.tree === tree ||
    prior.round !== flow.round - 1 ||
    flow.history.at(-1)?.outcome === "missing" ||
    !prior.findings.length ||
    prior.findings.some((f) => f.truncated || !f.excerpt.trim()) ||
    !flow.history.some(
      (e) =>
        e.checkpoint === flow.checkpoints[flow.index] &&
        e.round === prior.round &&
        e.tree === prior.tree &&
        e.outcome === "fail" &&
        !e.priorRejection &&
        flow.blueprint.stages[e.stage]!.action === "review",
    )
  )
    return fullReview;
  try {
    // Include both sides of moves, even from a checkout subdirectory. Never
    // fetch missing objects or let an optional comparison stall recovery.
    const raw = execFileSync(
      "git",
      [
        "-C",
        repo,
        "diff-tree",
        "-r",
        "--no-commit-id",
        "--no-renames",
        "--no-relative",
        "--no-ext-diff",
        "--no-textconv",
        "--name-only",
        "-z",
        "--ignore-submodules=none",
        prior.tree,
        tree,
        "--",
      ],
      {
        env: { ...gitEnv(), GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
        maxBuffer: 8192,
      },
    );
    const names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    if (!names.endsWith("\0")) return fullReview;
    const changedPaths = names.slice(0, -1).split("\0");
    if (changedPaths.length > 30 || JSON.stringify(changedPaths).length > 4096) return fullReview;
    return {
      mode: "correction",
      fromTree: prior.tree,
      tree,
      changedPaths,
      guidance:
        "Start with the correction, prior blockers and affected callers. Reuse observations only for unchanged inputs, behavior and dependencies. Expand to full review for changed scope or reviewer, missing evidence or uncertain impact. " +
        coverage,
    } as const;
  } catch {
    return fullReview;
  }
}
