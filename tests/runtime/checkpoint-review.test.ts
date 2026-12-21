import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  checkAcceptance,
  checkEvidence,
  reportDefect,
  type ReviewPlan,
} from "@caffeine/core/intake-task/checkpoint-review";

const tree = "b".repeat(40);
const baseline_commit = "a".repeat(40);
const assignments: ReviewPlan["assignments"] = [
  {
    reviewerRunId: "r1",
    attempt: "c3",
    mode: "required",
    scopes: [{ id: "correctness", focus: "all behaviors" }],
  },
  {
    reviewerRunId: "r2",
    attempt: "d3",
    mode: "required",
    scopes: [
      { id: "data", focus: "retry" },
      { id: "migration", focus: "old records" },
    ],
  },
  {
    reviewerRunId: "r3",
    attempt: "s3",
    mode: "advisory",
    scopes: [{ id: "style", focus: "readability" }],
  },
];
const plan: ReviewPlan = {
  checkpoint: "integration",
  round: 3,
  tree,
  baseline_commit,
  implementerRunId: "builder",
  assignments,
};
const reports = {
  c3: `Review-assignment: integration 3 r1 required\nReview-attempt: c3\nReview-scopes: correctness\nReviewed-tree: ${tree}\nVERDICT: PASS`,
  d3: `Review-assignment: integration 3 r2 required\nReview-attempt: d3\nReview-scopes: data,migration\nReviewed-tree: ${tree}\nVERDICT: PASS`,
};
const required = {
  baseline_commit,
  required_checks: ["all"],
  review_scopes: [{ id: "data", mode: "required" as const, focus: "retry" }],
};
const receipt = { required_check: "all", baseline_commit, candidate_tree: tree, status: "PASS" };
const inputs = {
  tree,
  required,
  reviewPlan: plan,
  receipts: [receipt],
  review: JSON.stringify(reports),
};
const verdict = (changes: Partial<Parameters<typeof checkAcceptance>[0]>) =>
  checkAcceptance({ ...inputs, ...changes }).verdict;

test("report diagnostics name the first malformed or missing envelope field", () => {
  const defect = (report: string) => reportDefect(tree, report, assignments[0], plan);
  assert.equal(defect(reports.c3), undefined);
  assert.equal(
    defect(reports.c3.replace("integration", "checkpoint integration")),
    'Malformed Review-assignment line "Review-assignment: checkpoint integration 3 r1 required". Expected "Review-assignment: integration 3 r1 required" (checkpoint ID, round, reviewer run ID, mode).',
  );
  for (const [original, replacement, expected] of [
    ["Review-assignment: integration 3 r1 required\n", "", /^Missing Review-assignment line/],
    [
      "Review-assignment: integration 3 r1 required\n",
      "Review-assignment: integration 3 r1 required\n".repeat(2),
      /^Duplicate Review-assignment line/,
    ],
    ["Review-attempt: c3", "Review-attempt: previous", /^Malformed Review-attempt line/],
    ["Review-scopes: correctness", "Review-scopes: data", /^Malformed Review-scopes line/],
    [tree, baseline_commit, /^Malformed Reviewed-tree line/],
    ["\nVERDICT: PASS", "", /^Missing VERDICT line/],
  ] as const) {
    assert.match(defect(reports.c3.replace(original, replacement)) ?? "", expected);
  }
});

test("valid local evidence passes on all runtimes without authorizing a PR", () => {
  for (const runtime of ["paseo", "herdr", "orca"]) {
    const local = {
      ...inputs,
      required: { ...required, runtime, workflow_policy: { delivery: { target: "local" } } },
    };
    assert.equal(checkEvidence(local).verdict, "PASS");
    assert.equal(checkAcceptance(local).verdict, "INSUFFICIENT_EVIDENCE");
    assert.equal(checkEvidence({ ...local, receipts: [] }).verdict, "INSUFFICIENT_EVIDENCE");
  }
});

test("all mandatory scopes share a round, missing advisory and optional rejections permit delivery", () => {
  assert.equal(verdict({}), "PASS");
  assert.equal(
    verdict({
      review: JSON.stringify({
        ...reports,
        s3: `Review-assignment: integration 3 r3 advisory\nReview-attempt: s3\nReview-scopes: style\nReviewed-tree: ${tree}\nVERDICT: NEEDS_CHANGES`,
      }),
    }),
    "PASS",
  );
  assert.equal(verdict({ receipts: [{ ...receipt, status: "FAIL" }] }), "NEEDS_CHANGES");
  assert.equal(
    verdict({ receipts: [{ ...receipt, candidate_tree: baseline_commit }] }),
    "INSUFFICIENT_EVIDENCE",
  );
  assert.equal(
    verdict({
      review: JSON.stringify({ ...reports, d3: reports.d3.replace("PASS", "NEEDS_CHANGES") }),
    }),
    "NEEDS_CHANGES",
  );
});

test("required coverage, identities and integrated freeze cannot be downgraded", () => {
  const [c, d, s] = assignments as [
    (typeof assignments)[number],
    (typeof assignments)[number],
    (typeof assignments)[number],
  ];
  for (const edits of [
    { assignments: [c, s] },
    { assignments: [d, s] },
    { assignments: [{ ...c, mode: "advisory" as const }, d] },
    { assignments: [c, { ...d, mode: "advisory" as const }] },
    { assignments: [c, { ...d, reviewerRunId: "r1" }] },
    { assignments: [c, { ...d, attempt: "c3" }] },
    { assignments: [c, { ...d, reviewerRunId: "builder" }] },
    {
      assignments: [
        c,
        d,
        s,
        { ...s, reviewerRunId: "r4", attempt: "s4", scopes: [{ id: "extra", focus: "wording" }] },
      ],
    },
    { round: 0 },
    { round: 2.5 },
    { tree: baseline_commit },
    { baseline_commit: tree },
    { assignments: [c, d, c] },
  ])
    assert.equal(
      verdict({ reviewPlan: { ...plan, ...edits } }),
      "INSUFFICIENT_EVIDENCE",
      JSON.stringify(edits),
    );
  assert.equal(
    verdict({ reviewPlan: undefined, review: `Reviewed-tree: ${tree}\nVERDICT: PASS` }),
    "INSUFFICIENT_EVIDENCE",
  );
  assert.equal(
    verdict({ reviewPlan: { ...plan, assignments: [c], skipped: { data: "No data changes" } } }),
    "PASS",
  );
  assert.equal(
    verdict({ required: { ...required, review_scopes: [{ id: "style", mode: "disabled" }] } }),
    "INSUFFICIENT_EVIDENCE",
  );
  assert.match(checkEvidence({ ...inputs, review: "{}" }).reason ?? "", /missing or stale/);
});

test("recover only the missing attempt and preserve sibling evidence on the same candidate", () => {
  for (const invalid of [
    undefined,
    reports.d3.replace(tree, baseline_commit),
    reports.d3.replace("data,migration", "data"),
    reports.d3.replace("d3", "old"),
    reports.d3.replace("r2", "r4"),
    reports.d3.replace("integration 3", "integration 2"),
    reports.d3.replace("PASS", "INSUFFICIENT_EVIDENCE"),
    "VERDICT: NEEDS_CHANGES\n" + reports.d3,
  ]) {
    assert.equal(
      verdict({ review: JSON.stringify({ ...reports, d3: invalid }) }),
      "INSUFFICIENT_EVIDENCE",
    );
  }
  const reviewPlan = {
    ...plan,
    assignments: assignments.map((a) =>
      a.attempt === "d3" ? { ...a, attempt: "retry", reviewerRunId: "r4" } : a,
    ),
  };
  assert.equal(verdict({ reviewPlan }), "INSUFFICIENT_EVIDENCE");
  assert.equal(
    verdict({
      reviewPlan,
      review: JSON.stringify({
        ...reports,
        retry: reports.d3.replace("d3", "retry").replace("r2", "r4"),
      }),
    }),
    "PASS",
  );
});

test("a mode-only task override applies to an automatic scope and keeps the proposed focus", () => {
  const overridden = {
    ...required,
    review_scopes: [{ id: "migration", mode: "required" as const }],
  };
  assert.equal(verdict({ required: overridden }), "PASS");
  assert.equal(
    verdict({ required: { ...required, review_scopes: [{ id: "style", mode: "required" }] } }),
    "INSUFFICIENT_EVIDENCE",
  );
});

test("round four needs new evidence and still honors mandatory blockers", () => {
  const reviewPlan = { ...plan, round: 4 };
  const current = JSON.stringify(reports).replaceAll("integration 3 ", "integration 4 ");
  assert.equal(verdict({ reviewPlan }), "INSUFFICIENT_EVIDENCE");
  assert.equal(verdict({ reviewPlan, review: current }), "PASS");
  assert.equal(
    verdict({ reviewPlan, review: current.replace("VERDICT: PASS", "VERDICT: NEEDS_CHANGES") }),
    "NEEDS_CHANGES",
  );
});
