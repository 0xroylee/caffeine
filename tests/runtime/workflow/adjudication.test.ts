import { describe, expect, test } from "bun:test";
import { validateAdjudication, validateDispute } from "../../../packages/delivery/src/adjudication.ts";
import type { ReviewPlan } from "../../../packages/core/src/intake-task/checkpoint-review.ts";
import type { Decision } from "../../../packages/delivery/src/paseo.ts";

const tree = "a".repeat(40);
const plan: ReviewPlan = {
  checkpoint: "cp",
  round: 1,
  baseline_commit: "b".repeat(40),
  tree,
  implementerRunId: "builder",
  assignments: [
    {
      reviewerRunId: "blocker",
      attempt: "one",
      mode: "required",
      scopes: [{ id: "correctness", focus: "bugs" }],
    },
    {
      reviewerRunId: "other",
      attempt: "two",
      mode: "required",
      scopes: [{ id: "security", focus: "security" }],
    },
    {
      reviewerRunId: "advisor",
      attempt: "three",
      mode: "advisory",
      scopes: [{ id: "style", focus: "style" }],
    },
  ],
  skipped: { optional: "not applicable" },
};
function report(p: ReviewPlan, index: number, verdict: string) {
  const a = p.assignments[index]!;
  return `Reviewed-tree: ${p.tree}\nReview-assignment: ${p.checkpoint} ${p.round} ${a.reviewerRunId} ${a.mode}\nReview-attempt: ${a.attempt}\nReview-scopes: ${a.scopes.map((s) => s.id).join(",")}\nVERDICT: ${verdict}`;
}
const reports = {
  one: report(plan, 0, "NEEDS_CHANGES"),
  two: report(plan, 1, "PASS"),
  three: report(plan, 2, "PASS"),
};
const original = {
  stage: "review",
  checkpoint: "cp",
  round: 1,
  outcome: "missing",
  tree,
  receipts: [{ status: "PASS" }],
  reviewPlan: plan,
  review: JSON.stringify(reports),
  dispute: { attempt: "one", reason: "Incorrect finding" },
} as Decision;
function followup(): Decision {
  const next = structuredClone(plan);
  next.assignments[0]!.reviewerRunId = "judge";
  next.assignments[0]!.attempt = "four";
  return {
    stage: "review",
    checkpoint: "cp",
    round: 1,
    outcome: "pass",
    tree,
    receipts: structuredClone(original.receipts),
    reviewPlan: next,
    review: JSON.stringify({
      two: reports.two,
      three: reports.three,
      four: report(next, 0, "PASS"),
    }),
  };
}

describe("disputed review adjudication", () => {
  test("accepts a single valid blocker and fresh independent review", () => {
    expect(() => validateDispute(original, plan)).not.toThrow();
    expect(() => validateAdjudication(original, followup())).not.toThrow();
  });
  test("rejects empty reason, extra blockers, unassigned and malformed reports", () => {
    expect(() =>
      validateDispute({ ...original, dispute: { attempt: "one", reason: " " } } as Decision, plan),
    ).toThrow();
    for (const changed of [
      { ...reports, two: report(plan, 1, "NEEDS_CHANGES") },
      { ...reports, stale: reports.one },
      { ...reports, three: reports.three.replace("advisor", "wrong") },
    ])
      expect(() =>
        validateDispute({ ...original, review: JSON.stringify(changed) }, plan),
      ).toThrow();
  });
  test("preserves plan, receipts and unaffected reports, and forbids the blocking reviewer", () => {
    const cases = [
      (d: Decision) => {
        (d.reviewPlan as ReviewPlan).assignments[0]!.reviewerRunId = "blocker";
      },
      (d: Decision) => {
        (d.reviewPlan as ReviewPlan).assignments[0]!.attempt = "one";
      },
      (d: Decision) => {
        (d.reviewPlan as ReviewPlan).assignments[0]!.scopes[0]!.focus = "changed";
      },
      (d: Decision) => {
        (d.reviewPlan as ReviewPlan).skipped = {};
      },
      (d: Decision) => {
        d.receipts = [];
      },
      (d: Decision) => {
        d.review = JSON.stringify({ two: reports.two });
      },
      (d: Decision) => {
        d.review = JSON.stringify({ two: reports.two, three: reports.three, one: reports.one });
      },
      (d: Decision) => {
        (d as Decision & { dispute: unknown }).dispute = { attempt: "four", reason: "again" };
      },
    ];
    for (const mutate of cases) {
      const d = followup();
      mutate(d);
      expect(() => validateAdjudication(original, d)).toThrow();
    }
  });
  test("allows interrupted replacement evidence while retaining other reports", () => {
    const d = followup();
    d.outcome = "missing";
    d.review = JSON.stringify({ two: reports.two, three: reports.three });
    expect(() => validateAdjudication(original, d)).not.toThrow();
  });
});
