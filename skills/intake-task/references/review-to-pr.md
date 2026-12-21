# Deliver a reviewed pull request

Use this route for confirmed implementation-to-PR work on Paseo. For Herdr or Orca, use the [confirmed host PR handoff](handoff.md#hand-off-a-host-pr). The active Paseo coordinator drives the loop described here. Pass the absolute path to this guide and its generated `scripts/open-reviewed-pr.mjs` helper in the handoff.

Use the [Paseo workflow commands](../../deliver-task/references/runtime.md#managed-workflow) for new managed runs. Keep the settings pin and workflow marker together. The final delivery stage, check receipts, reviewed tree and publication permissions must agree. Older runs retain their original evidence path.

## Carry the run through review

At intake, confirm implementation, the checks, commit, push to the unit branch, and opening the PR in the target repo. Reuse explicit authorization for this scope. Record the base repo and branch, head repo and a fresh branch owned by this run. Keep one coordinator and reuse the existing run record after interruption.

1. Plan, build, and run the project's checks. Stage the complete candidate in the isolated worktree before freezing it. Verify all intended changes are staged and each staged path belongs to the unit. Record the baseline, freeze identity and full Git tree ID from `git write-tree`.
2. Use the installed [checkpoint review rules](../../deliver-task/references/review.md#assign-checkpoint-reviews) for selection, concurrent dispatch, corrections, replanning and exhaustion. Each reviewer checks the staged diff and baseline, confirms the index matches the tree (`git diff --cached --quiet "$tree" --` exits 0) and verifies the frozen identity before and after review.
3. The last checkpoint covers the combined change. On its integrated pass, run the acceptance check below before recording publication as pending, committing or pushing. Route failures back through the same review decision. On resume reconcile the saved assignments, reports, verified tree, commit, remote head and PR. A changed tree needs a remaining round. Hold only work affected by a missing permission or product decision.

### Checkpoint evidence

Before sending assignments, save a separate `review-plan.json` per checkpoint and round outside the checkout. Keep the prior file when changing attempts. Resume with the same assignments unless replacing an interrupted reviewer. Record any replacement with a fresh run ID and attempt token before dispatch. Point `review_plan` at the current file. Here is a final checkpoint example with abbreviated Git IDs.

```json
{
  "checkpoint":"checkout","round":2,"baseline_commit":"<base SHA>","tree":"<tree SHA>",
  "implementerRunId":"builder-1",
  "assignments":[
    {"reviewerRunId":"review-1","attempt":"checkout-2-a","mode":"required",
     "scopes":[{"id":"correctness","focus":"Verify all accepted cases and earlier checkpoints"}]},
    {"reviewerRunId":"review-2","attempt":"checkout-2-b","mode":"advisory",
     "scopes":[{"id":"architecture","focus":"Compatibility of callers"}]}
  ],
  "skipped":{"data-integrity":"This change only updates form labels"}
}
```

Use full SHA values, unique reviewer run IDs distinct from the writer, and unique attempt tokens. Use letters, numbers, dots, underscores, colons or hyphens for these identifiers, starting with a letter or number. Keep each active configured scope’s pinned mode and focus. Give the condition and the relevant evidence in the brief. For an inactive condition put its ID and reason in `skipped`. Never skip correctness. One reviewer may cover several scopes of the same mode.

Collect each exact report under its attempt key in one JSON object at `review_report`. Include findings before the lines below. The assignment line gives the checkpoint ID, round, reviewer run ID and mode separated by spaces. List assigned scope IDs in order, comma-separated without spaces. End with exactly one verdict. A missing advisory report needs no placeholder.

```json
{"checkout-2-a":"Review-assignment: checkout 2 review-1 required\nReview-attempt: checkout-2-a\nReview-scopes: correctness\nReviewed-tree: <tree SHA>\nVERDICT: PASS"}
```

For Lark use the assignment's final plan path and `review.txt` for this JSON object. Preserve earlier versions in the run record and atomically replace the current files. After publication save `prUrl`, `sha`, `tree` and the actual `implementerRunId` in `release.json`. The coordinator can be the implementer. Reviewers must be separate runs. Lark requires a matching [route verification](routes.md#verify-a-launched-route) for each required reviewer and checks its workspace, role and latest report.

For an existing single-reviewer run with no scope pin or review plan, keep the original plain report with `Reviewed-tree` and final verdict, omit `--review-plan` and retain Lark’s `reviewerRunId`. Never downgrade a scoped run to the legacy format.

### Verify required checks

When intake pins a settings file, use that exact file as `--required-checks` for acceptance and publication, including on resume. For a handoff without pinned settings, follow the procedure below.

At kickoff, save the confirmed check IDs and recorded baseline outside the candidate in `required-checks.json`. Keep that list independent of the results. Use an empty list only when the confirmed brief explicitly has no required checks.

```json
{"baseline_commit":"<base commit SHA>","required_checks":["cli.first-row"],"review_scopes":[]}
```

Run each check against the frozen candidate. Save the project's assertion results in `receipts.json` outside the checkout. Each receipt identifies the baseline and tree actually tested. For example, a CLI compatibility check compares both stdout and exit code. Keep the underlying evidence with the run.

```json
[{"required_check":"cli.first-row","baseline_commit":"<base commit SHA>","candidate_tree":"<tested tree SHA>","status":"PASS"}]
```

Run this from the target worktree. Exit 0 accepts the reviewed tree, exit 1 routes confirmed failures to correction, and exit 2 requires evidence. On resume, recover the requirements from the confirmed brief and use verifiable results for the same baseline and tree. Rerun any missing or stale check.

```sh
node "$intake_skill/scripts/open-reviewed-pr.mjs" --check-only \
  --tree "$(git write-tree)" --review-plan "$review_plan" --review "$review_report" \
  --required-checks "$required_checks" --receipts "$receipts"
```

## Publish and finish

Check that the authorized commit contains the exact reviewed tree on the recorded baseline. Push that commit to the unit's recorded branch. Use a normal push and reconcile any conflicting or uncertain remote result. Retain the current review report and full commit SHA in the run record.

Prepare the PR body under the delivery PR body rule in `finish.md` of `deliver-task`. For an `osu-xyz/interface` PR, after independent review passes, record the guide on the reviewed head's local QA stack before publication: for each changed UI flow, a desktop and a mobile video at 2× and one frame per step from the same recording. An admin-only flow can omit mobile with a stated reason; a step with an external effect (email, Stripe, OAuth) keeps its reason. Include numbered `## How to test` steps and collapsed `guide-steps.json` in the body, and pass `--draft` to the helper. Before uploading images or editing the body, read back that the matching PR is still a draft at the reviewed head; if it is already ready, do not edit the body or mark it ready again, but wait for the current head's OSU Review result with `osu_report.py wait` and report any guide discrepancy. Once the PR exists, upload the videos and frames using its number with `review_shots.py --guide-dir` and put its `how_to_test` output in the body. Mark it ready with `python3 ~/codebase/osuo-mono/skills/shared/scripts/how_to_test.py ready --repo osu-xyz/interface --pr <N>`; it refuses a missing guide. The bot then reviews that head once and merges when its rules hold. After OSU findings, update the guide for changed states before pushing the corrected head, since the push starts the next review. Follow “Review with screenshots” in `~/codebase/osuo-mono/skills/shared/references/run-contract.md` for capture and upload commands and guide requirements. The helper checks the supplied and observed body for the heading and a numbered step.

From the coordinator host, use the installed intake skill and an authenticated GitHub CLI. Supply the real base branch, the unit branch, and the English PR body with the review and check results. For a fork, add `--head-repo OWNER/REPO`.

```sh
node "$intake_skill/scripts/open-reviewed-pr.mjs" \
  --repo "$repo" --base "$base" --head "$branch" --sha "$reviewed_commit" \
  --tree "$tree" --review-plan "$review_plan" --review "$review_report" --required-checks "$required_checks" --receipts "$receipts" \
  --title "$title" --body-file "$pr_body"
```

For `osu-xyz/interface`, use the draft flag:

```sh
node "$intake_skill/scripts/open-reviewed-pr.mjs" \
  --repo "$repo" --base "$base" --head "$branch" --sha "$reviewed_commit" \
  --tree "$tree" --review-plan "$review_plan" --review "$review_report" --required-checks "$required_checks" --receipts "$receipts" \
  --title "$title" --body-file "$pr_body" --draft
```

Before creating a PR, the helper records a durable branch-pair claim in `~/.local/state/caffeine/pr-publication` (private to the host user). Keep this directory across retries and concurrent runs. If creation has an uncertain outcome and the PR is not yet visible, the helper stops without creating again; check GitHub and retry when the PR appears. The pending message identifies the claim for investigation. Do not remove it unless the prior attempt has been conclusively reconciled.

The helper rechecks acceptance before contacting GitHub, verifies the remote commit and reviewed tree, looks up the PR by base and head, and creates one when needed. Record its verified URL to complete the run. For managed Paseo, [record the delivery](../../deliver-task/references/finish.md#record-the-delivery) before closing the run. A lookup error, closed PR or mismatched head leaves publication pending. Reconcile transient failures within the recorded budget. Report a persistent blocker with the last verified state. Merging and deployment are separate actions. A merge without the requester's words for that pull request is allowed only under the exceptions in `deliver-task` `safety-boundaries.md` §1 item 3: the low-risk integration merge, or a merge after review that the confirmed brief authorizes.

If the target repo has a review bot that reviews each new head of a ready PR automatically, that automatic run is the PR's review. A permission to post a review request (for example `/osu review`) does not instruct you to post one. In `osu-xyz/interface`, the standing grant is one `/osu review` comment per head, for an `incomplete` retry only. A comment after that head’s allowance is spent requires the user’s recorded words. A request posted beside the automatic run reviews the same head twice.

When the request or base repo calls for module or feature labels, run `label-pr-by-area` against the verified PR and reviewed head. Report its label result alongside the URL. If labeling is pending, retry on the existing PR.

After verifying the PR, the helper copies the accepted review to `$XDG_STATE_HOME/caffeine/reviews/<owner>/<repo>/pr-<number>/review.md` (defaulting to `~/.local/state`), with the reviewed tree and head in `meta.json`. A failed copy only emits a warning; publication retains its result.
