import { reportVerdict, type ReviewPlan } from "../intake-task/checkpoint-review.ts";
import type { Workflow } from "./engine.ts";

// Prior reports are leads for a correction, never evidence for the new candidate.
export type CorrectionContext = {
  reviews: {
    tree: string;
    round: number;
    findings: { attempt: string; scopes: string[]; excerpt: string; truncated: boolean }[];
  }[];
  checks?: { tree: string; ids: string[] };
};

export function rememberReview(
  context: CorrectionContext,
  plan: ReviewPlan,
  reports: Record<string, string> | undefined,
) {
  const findings = plan.assignments.flatMap((a) => {
    const report = reports?.[a.attempt];
    if (
      a.mode !== "required" ||
      !report ||
      reportVerdict(plan.tree, report, a, plan) !== "NEEDS_CHANGES"
    )
      return [];
    const text = report
      .split(/\r?\n/)
      .filter(
        (line) =>
          !/^(Review-assignment|Review-attempt|Review-scopes|Reviewed-tree|VERDICT):/.test(line),
      )
      .join("\n")
      .trim();
    return [
      {
        attempt: a.attempt,
        scopes: a.scopes.map((scope) => scope.id),
        excerpt: text.slice(0, 1600),
        truncated: text.length > 1600,
      },
    ];
  });
  if (findings.length) {
    context.reviews.push({ tree: plan.tree, round: plan.round, findings });
    // Two rounds expose a failed assumption without replaying the whole transcript.
    if (context.reviews.length > 2) context.reviews.shift();
  }
}

export function rejectedReason(flow: Workflow, tree: string) {
  const prior = flow.history.findLast(
    (e) =>
      e.checkpoint === flow.checkpoints[flow.index] &&
      !e.priorRejection &&
      e.outcome === "fail" &&
      e.tree === tree &&
      flow.blueprint.stages[e.stage]!.action === "review",
  );
  if (prior) return rejectionMessage(prior.round);
}

export function rejectionMessage(round: number) {
  return (
    "This tree was already rejected in round " +
    round +
    ". Reproduce the blocker and change the candidate before another review."
  );
}
