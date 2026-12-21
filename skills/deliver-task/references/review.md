# Freeze, independent review, corrections

Read this when a candidate is ready for review.

## Freeze

Stop all writers. Use the target's immutable revision or content manifest as the baseline. For a non-Git tree or exported artifact, preserve complete snapshots, including relevant metadata; verify the current identity at start and end and review the full comparison with the project's own tools. If identity cannot be established, return `INSUFFICIENT_EVIDENCE`.

For Git, record repository, workspace, base commit, and staged, unstaged and untracked changes. Preserve unrelated user edits. Hash the full candidate (HEAD alone omits uncommitted content):

```sh
{ git diff <base> --binary; git ls-files --others --exclude-standard | LC_ALL=C sort | while IFS= read -r f; do printf '%s  %s\n' "$(shasum -a 256 "$f" | cut -d' ' -f1)" "$f"; done; } | shasum -a 256
```

For the Git helper, keep `tracked.diff`, `untracked/`, `status`, `sha256` and the full base commit ID in `base` under `candidates/<unit>-<n>/`. Create an empty `untracked/` if there are no untracked files. Preserve the frozen bytes for comparison with the authorized commit.

## Assign checkpoint reviews

Include the target project's reuse rules in correctness review when present. For Caffeine itself, check the new behavior against the existing implementation and dependencies. Flag a demonstrated duplicate implementation or a new non-core service without the required exception as a blocker. Cite the code and violated rule. A preference for a different library alone stays advisory. Check that the first usable outcome works and that each simplification preserves required behavior.

Use the planned behavior and actual diff to propose review questions. Always require **correctness** (ID `correctness`) for the complete checkpoint, including supported behavior, agreed acceptance criteria, project rules and required checks. Add focused questions where another review could catch a different failure, for example compatibility with existing consumers or rounding on a refund. Give each scope an ID, activation condition, focus and mode. Default concrete risks to required and optional improvements to advisory.

Apply the pinned [project and task settings](../../intake-task/references/repo-config.md#review-scopes) by ID over these proposals. Explicit task instructions win, including natural-language changes to a mode, focus or activation condition. Record when a condition does not apply and why. A disabled scope stays disabled. No override can remove correctness, required checks or mandatory evidence. Scope configuration grants no new permissions. Proceed without asking for reviewer selection.

Group compatible questions of the same mode into one to three author-independent assignments. Use one for a simple change. Give each scope one owner. Keep the full correctness check even if specialists join. Before sending, save the checkpoint, round, freeze, effective scopes, reasons, owners, unique attempt tokens and separate evidence paths outside the candidate. For managed checkpoints and PRs use the [review plan and reports](../../intake-task/references/review-to-pr.md#checkpoint-evidence). On resume reconcile that record first. Serialize route selection and READY verification writes to the same journal. Record the verified reviewer run ID for each assignment. Dispatch the reviews in parallel with isolated context on the pinned review route. Each sees the same frozen candidate and its own assignment. Share no peer conclusions during independent assessment.

### Dispatch a reviewer

When a supported case fails, trace that rule through the other affected paths before returning the verdict. For example, a resume bug may also occur after a partial save, a reviewer replacement or an older journal. Check what must survive a change, including evidence that might be replaced or dropped. Check a valid control. Finish the assigned scope and report all demonstrated violations together, grouped by cause. Avoid an exhaustive matrix of unrelated inputs.

Independent review needs an author-independent verdict for the frozen candidate. The coordinator can review a candidate it did not write when the route permits it. Reuse the recorded review only when its author, route, attempt, scope, frozen identity and required checks still match. When a separate reviewer is needed, use the verified route and remaining budget. For review-only requests, freeze the named tree or PR and return the verdict.

The reviewer needs the following evidence and authority:

1. **Candidate.** Workspace, baseline and current revision, status, frozen identity and command to recompute it at start and end. Any mismatch yields `INSUFFICIENT_EVIDENCE`.
2. **Inputs.** State the goal, ownership, acceptance criteria and applicable repo rules. Link the unit assignment, plan, decisions, implementer's claims and coordinator checks by path. Supply a result and evidence location per check. When the plan used a [worked example](plan.md#test-a-decision-before-building), match that input and expected outcome to evidence from the frozen candidate's real entry point. A prototype result alone leaves that check open. For [generated tests](acceptance.md#carry-the-test-through-delivery), compare the baseline and candidate evidence. Check that the assertion still exercises the original requirement. Look for another way the same rule could fail. Challenge the assumption that decided the approach. A preference for another design alone stays advisory. Include verified accepted limits from the existing PR body or the requester's recorded words. Record the approval evidence for each limit. If there are none, write `None.` Open full logs or history to resolve a specific claim. [Bounded output](../SKILL.md#bounded-output) limits the initial log excerpt. The full review scope and [verdict rules](#decide-and-act) still apply.
3. **Blockers and advisories.** Priority describes impact. To block this candidate, cite the applicable acceptance criterion, supported behavior or explicit repo or ownership rule. Show expected versus observed with a failing check, matched capture or direct source proof. Apply this test to every priority. A P2 or P3 defaults to advisory even on a changed line. An expected refusal passes when its response and effects match the brief. An issue confined to an excluded failure mode or unchanged shared code is advisory. Group findings with the same cause. Omit cosmetic preferences and speculative improvements. A passing review can have zero findings.
4. **Scope.** Read the accepted limits in the review brief as scope. List a matching finding as accepted, not as a blocker, and keep it visible in the report. On first review the correctness owner inspects the full diff and verifies all acceptance criteria. Each specialist examines the assigned questions and records the evidence for each. Trace affected callers and relevant failure modes. If safety hinges on an unresolved assumption about a downstream consumer, use pstack’s [blast-radius](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/blast-radius/SKILL.md) for that assumption with the same reviewer, frozen evidence and authorized checks. For an interface change, use `codebase-design` to check interfaces, depth, seams and adapters against the plan. If the plan says module design is N/A, check that assumption. Apply the same blocker rule to design findings.
5. **Permissions.** Supply the [reviewer boundaries](safety-boundaries.md#4-the-reviewer) and authorized commands. For visible UI, give the reviewer the [capture evidence](#visible-ui-captures) for the affected action. Name required skills and their paths on the reviewer's host (`~/.codex/skills/<name>/SKILL.md` or the Claude equivalent). Record a missing skill as a limit.
6. **Result.** Give the checkpoint and report paths. Record attempt token, start/end identities, confirmed blockers with their evidence and location, any advisories worth retaining, commands, outcomes and limits. For a managed checkpoint, ask the reviewer to end the report with the five closing lines in [Checkpoint evidence](../../intake-task/references/review-to-pr.md#checkpoint-evidence). End with one verdict for the assigned scopes. Advisory reviewers describe possible mandatory violations with evidence for the correctness owner to verify.

### Visible UI captures

Use Codex Capture when a visual artifact helps verify the changed behavior. For a static result, use `capture:capture-screenshot`. For motion, timing, an interaction sequence, or a requested video, use `capture:capture-demo-video`. Match the route, viewport, theme and fixture data when comparing revisions. A nonvisual change needs only its ordinary checks.

Collect evidence in the authorized Codex session that can see the app. Reuse a suitable artifact for the exact candidate. Give the reviewer the candidate identity, user action, expected result and readable path to the verified image or playable clip. The reviewer can assess that artifact from Claude or Pi. Keep capture files outside the worktree and share them externally only with authorization.

If Capture or screen access is unavailable, use matching supplied evidence or record which observation is missing. A required visual check stays unresolved until there is evidence. After a correction, refresh only evidence affected by the change and bind it to the new candidate.

### Reviewing a correction

For a managed Git review, start with [the recorded comparison](runtime.md#recover-a-managed-checkpoint) when `reviewFocus.mode` is `correction`. Verify the prior checkpoint, tree, assignment and report. Compare the two frozen trees directly with `git diff --no-relative --no-ext-diff --no-textconv --ignore-submodules=none --binary "$fromTree" "$tree" --`. Give the reviewer this diff, the prior findings and fresh check receipts. Keep the complete baseline diff available. A small path list guides attention but cannot establish that a caller is unaffected.

If an identity, reviewer or scope changed beyond the correction, coverage is uncertain or the controller requests `full`, inspect the full assigned scope. Every required owner must return a verdict on the new tree. The final integration review still covers all checkpoints.

For archived snapshots, generate a short packet before dispatch (Node.js and Git). Run the [helper](../scripts/review-context.mjs) from the installed skill, using a fresh output directory outside the reviewed checkout:

```sh
node "$skill_dir/scripts/review-context.mjs" "$prev" "$current" \
  --repo "$worktree" --current-id "$recorded_identity" --report "$prior_report" --blocker "$open_finding" \
  --evidence "$current_receipt" --out "$run_dir/candidates/$attempt-delta"
```

Repeat `--blocker` and `--evidence` as needed. For legacy freezes without `base`, supply `--previous-base` and `--current-base` independently from their recorded assignments. Match both IDs to the run record and the report to the previous verdict. The packet lists up to 30 changed paths and links the full path list and binary-capable diff.

Choose relevant public names from the change or accepted plan. Pass each as `--ref LITERAL` (for example a route, field, config key, CLI option or document anchor; use `--ref=--dry-run` for a flag). The helper searches the frozen tree’s text files across file types, excluding `.env*`. Requested terms take priority over changed paths in its 12-search budget. Each hit shows up to six paths, unchanged files first. Missing, dynamic, generated or external consumers need independent tracing. For CSS changes, the existing selector-to-template hints are additional evidence leads.

Use the target project's supported entry points, required checks and evidence for the verdict. Node and Git run on the coordinator host; the target project can use any language. If the helper is unavailable, use the full frozen diff and evidence directly. Preserve the live start/end identity checks.

On a nonzero exit, mismatched receipt, or unverified archive scope or file metadata, use the full review path. The helper compares regular-file untracked archives; their legacy digest does not prove permissions or symlink targets. The packet never supplies a verdict.

For a verified packet, send the open blockers, correction diff and current check results. Link the full frozen diff and prior report for on-demand access. For historical criteria, identify the relevant file at the recorded baseline (`git show <base>:<path>`) or link a readable excerpt labeled with its revision and path.

Include the violated rule and the [regression test results](implement.md#correction-assignment) for each correction. Check that the intentional fault failed the expected assertion and the same test passed on the candidate.

Include these instructions in the reviewer's **Scope** section.

> Recheck each assigned blocker, the correction and its effects on callers, including unchanged consumers. Keep prior advisory dispositions on resume and re-review. Reopen one only when new evidence proves a blocking violation or the requester changed the scope. If acceptance depends on documented baseline behavior, read the relevant baseline evidence alongside the affected callers. Expand inspection for an unresolved acceptance question. Report newly proven blockers in every round.

The combined verdict covers the current checkpoint. Cite prior verified evidence only where inputs, behavior and relevant dependencies still match. Inspect the [shared check results](implement.md#checkpoints) and verify that each relevant receipt covers the frozen candidate. Avoid rerunning the same suite in each reviewer. Use a targeted check for an unresolved claim. Tell the coordinator which required evidence is missing so one owner can collect it for everyone. If the prior freeze or evidence cannot be matched, or the effects cannot be bounded, review the full diff. On a worker replacement use the full coverage required by `recovery.md`.

## Decide and act

| On the frozen candidate | Verdict and action |
| --- | --- |
| Identity mismatch | `INSUFFICIENT_EVIDENCE`. Hold publication and reconcile the frozen identity under the limits below. |
| Confirmed blocker | `NEEDS_CHANGES`. On implementation runs, use the correction or replan decision below. |
| Required evidence missing, no confirmed blocker | `INSUFFICIENT_EVIDENCE`. Hold publication and collect the evidence. |
| Required checks pass, no confirmed blocker | `PASS`. Record advisories separately and continue to the authorized handoff. |

### Classify a finding

After confirming a missed blocker, save the smallest reproducer with the violated rule, expected and observed effects and conditions that make it relevant. Use it for [the correction](implement.md#correction-assignment) and as a regression case on later changes to the same behavior. Keep it with the project’s tests when in scope, otherwise with the handoff. Merge equivalent cases. Keep unverified concerns out of the required suite.

Give each reviewer the [original boundary](plan.md#define-the-acceptance-boundary), including any pinned `workflowPolicy.acceptance`, and the mandatory repo rules. Example cases illustrate the rule. For each proposed blocker name the rule, supported condition, expected effect, observed effect and evidence on the frozen tree.

- A reproduced violation or a direct code path proving one is a blocker within the assigned required scope. A new variation of a covered input still counts. A regression in supported behavior can block even when it was absent from the examples.
- An excluded environment or a speculative improvement stays advisory unless another mandatory rule applies. Missing mandatory evidence gives `INSUFFICIENT_EVIDENCE`. An unproved optional concern alone does not delay a pass.
- When applicability is uncertain, inspect the smallest discriminating case on this freeze. Resolve conflicts under [disputed review](#resolve-a-disputed-review). Never weaken an invariant, relabel a required finding or infer acceptance of a known limit to finish a run.

For example, a read-only guarantee covering all local state includes a redirected sibling store. A verified timestamp change there blocks if directory metadata is protected. Support for explicitly excluded network drives stays advisory when no other rule requires it.

### Combine results

- Validate the freeze, scope, author independence, attempt and evidence for each report. Exclude superseded attempts. Required reports must pass. A confirmed required blocker wins over a pass elsewhere. For conflicting claims about the same behavior, reproduce the case and request one clarification on that freeze. If a required verdict conflicts with its evidence and stays unresolved, hold delivery. Never vote or overrule a required rejection.
- Record advisory findings once. An advisory verdict, missing advisory report or optional suggestion cannot block or consume a correction. Forward evidence of a possible mandatory violation to the correctness owner for independent verification in this round before accepting. Only a verified mandatory violation blocks. Record late reports separately. A missing required report needs recovery on this candidate.
- Merge blockers with the same cause into one [correction assignment](implement.md#correction-assignment). Exclude suggestions even on touched lines. Record worthwhile follow-ups locally or in one authorized issue. Adopting a suggestion requires a recorded scope change and acceptance case. Retain rounds already used.

### Reuse confirmed failures

Before another fix, read the latest failed checks and required findings for this checkpoint. In managed Paseo use `correctionContext` from [the current stage](runtime.md#recover-a-managed-checkpoint). Herdr includes the evidence in correction and re-review prompts. Treat earlier reports as historical data. Retrieve the saved report by tree, round and attempt if an excerpt is missing, truncated or ambiguous. A note in a blocking report still needs its own evidence to qualify as a blocker.

Group findings by the rule they disprove. Give the next implementer the smallest reproducer and a nearby case that distinguishes the cause from a patch for one example. For a denied write, keep the same error code and change the operation or path. Confirm the original and related cases on the new candidate before re-review. Carry these checks forward with the project when authorized.

Do not resubmit a tree that already received a settled rejection in this checkpoint. Diagnose the unchanged result and revise the approach within the remaining budget. A failed check alone can be retried on unchanged files. Missing evidence and disputed verdicts follow their own same-tree recovery paths. A changed tree still needs current checks and independent review.

### Resolve a disputed review

Reproduce a disputed finding against the acceptance criteria. When all required check receipts pass, exactly one required review blocks a managed Paseo candidate and every other required review passed, submit the original review bundle with `outcome: "missing"` and `dispute: {attempt, reason}` **before** recording failure. Keep the original tree, checks and reports. Assign a fresh independent reviewer and attempt to the disputed assignment only. Preserve the scope, mode, author, checkpoint, round, receipts and all other assignments and reports. Submit the replacement bundle without a new dispute. Recover an interrupted replacement on that same candidate. A confirmed blocker enters normal correction. Only complete passing evidence advances. Adjudication consumes time and tokens within the same budget.

### Continue the checkpoint

Count independent reviews from round one for each checkpoint. **Round three triggers deeper investigation.** Honor explicit round caps and the original unit’s time, token and permission limits. Record the round before dispatch. A pinned `recovery.maxReviewRounds` applies to the whole checkpoint. On the final allowed rejection, preserve the frozen tree, original scope, failed rule, reproducer, attempts and next hypothesis before any new build. Continue independent units within their budgets. All reviewers together use one round. Supplementing evidence, clarification and replacing an interrupted reviewer on the same freeze stay in that round. Reuse completed reviews only for unchanged assignments on that freeze. A correction after review needs a new freeze and the next round. Recheck affected responsibilities in depth. Each required owner must attest to the current tree, including when confirming unchanged evidence.

1. On a confirmed build, acceptance or review failure, record the violated rule even before the first freeze. Correct it automatically within scope and budget. Pre-review fixes consume time and tokens but no review round.
2. If a correction fails the same rule again, even with another input or entry point, identify the failed assumption. Use a focused test that distinguishes explanations. Save a revised approach, regression check and evidence, then implement it under the original authorization. Change the approach or replace an ineffective implementer after reconciling its work. Never repeat a blind fix. Ask only for a genuine scope, product or permission decision. Continue independent work.
3. If a blocker remains after round three or later, compare all attempts and their evidence. Identify why the existing checks missed the issue, test a different explanation through the affected entry point, and record the result and revised fix before another correction. Continue automatically while the fix is authorized and the unit has budget. The round number alone never stops an uncapped run.
4. Keep the same unit, workspace, budget, extension history and checkpoint count through replanning. If an explicit round cap prevents another review, use the [exhausted handoff](#failed-unit-sub-issue-and-replan). Resource exhaustion follows [kickoff](kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts). Never create another checkpoint to retry a failed one.
5. On `PASS` with green checks, advance to the next eligible checkpoint. For the last checkpoint include the combined diff, all applicable scopes and all agreed checks on the final candidate. Reopen affected earlier behavior under this integration review. Only the integrated pass advances to [delivery](finish.md#accept-and-publish), including any required publication guide. Review-only requests return the verdict without editing.

Before an authorized commit, recompute identity and compare the committed bytes with the frozen copy. For PR delivery, end with the verified PR URL and review outcome. If the selected route includes a merge, apply the [merge authorization rule](safety-boundaries.md#1-authorization).

## Failed-unit sub-issue and replan

Use this handoff when blockers exhaust an explicit review cap. At resource exhaustion first apply the unit’s extension and exhaustion rules. Preserve unresolved findings and the revised plan for the handoff. Continue independent units.

1. Stop the affected work. Save the candidate, failed checks or verdict, attempted fixes and unresolved blockers.
2. Locate the parent in the task or run record. Record a stable run/unit marker. On resume check the saved child ID, parent and repository for that marker.
3. With a known parent and permission to write, create or reuse one native child. Include the marker, expected and observed behavior, evidence, attempts and acceptance criteria. Save its ID before attaching it. Verify the relationship. Retry a partial attach using that child. With no known parent or no write access, save the issue body locally and record the exact pending tracker operation.
4. The coordinator owns the replan and [chooses whether it needs a planner](plan.md#choose-the-planner). Ask the requester only for a [decision that blocks the replan](kickoff.md#consume-the-confirmed-intake). Keep any joint planning in the same coordinator session. Check for [growth into a long run](kickoff.md#when-a-short-run-grows) at this decision. For recurring defects, name the assumption that allowed the rule to fail again and a probe whose outcome distinguishes competing explanations. Use available evidence or run the authorized probe. If blocked, mark the cause unresolved and make the probe the child's first step. Require a revised approach, bounded work and a check that detects the original failure. Accept under `plan.md` and save the result locally. If the child exists and tracker writes are allowed, record the plan on the child and verify the relationship and plan. Reuse an accepted plan on resume. The child unit keeps the parent unit's worktree ([Reuse worktrees](kickoff.md#reuse-worktrees), option 1).

Leave the original unit unresolved. Finish the handoff with a status report that gives the saved plan and the verified child link or pending tracker operation. End that report without an approval request for follow-up work. Do not restart exhausted work under a new ID. This terminal handoff is separate from automatic in-budget replanning.

Record the verdict, identity, blockers, verified checks, evidence gaps and round count in the run record. Link the detailed report.
