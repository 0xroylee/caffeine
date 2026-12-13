# Freeze, independent review, corrections

Read this when a candidate is ready for review.

## Freeze

Stop all writers. Use the target's immutable revision or content manifest as the baseline. For a non-Git tree or exported artifact, preserve complete snapshots, including relevant metadata; verify the current identity at start and end and review the full comparison with the project's own tools. If identity cannot be established, return `INSUFFICIENT_EVIDENCE`.

For Git, record repository, workspace, base commit, and staged, unstaged and untracked changes. Preserve unrelated user edits. Hash the full candidate (HEAD alone omits uncommitted content):

```sh
{ git diff <base> --binary; git ls-files --others --exclude-standard | LC_ALL=C sort | while IFS= read -r f; do printf '%s  %s\n' "$(shasum -a 256 "$f" | cut -d' ' -f1)" "$f"; done; } | shasum -a 256
```

For the Git helper, keep `tracked.diff`, `untracked/`, `status`, `sha256` and the full base commit ID in `base` under `candidates/<unit>-<n>/`. Create an empty `untracked/` if there are no untracked files. Preserve the frozen bytes for comparison with the authorized commit.

## Dispatch one reviewer

Independent review needs an author-independent verdict for the frozen candidate. The coordinator can review a candidate it did not write when the route permits it. Reuse the recorded review only when its author, route, attempt, scope, frozen identity and required checks still match. When a separate reviewer is needed, use the verified route and remaining budget. For review-only requests, freeze the named tree or PR and return the verdict.

The reviewer needs the following evidence and authority:

1. **Candidate.** Workspace, baseline and current revision, status, frozen identity and command to recompute it at start and end. Any mismatch yields `INSUFFICIENT_EVIDENCE`.
2. **Inputs.** State the goal, ownership, acceptance criteria and applicable repo rules. Link the unit assignment, plan, decisions, implementer's claims and coordinator checks by path. Supply a result and evidence location per check. When the plan used a [worked example](plan.md#test-a-decision-before-building), match that input and expected outcome to evidence from the frozen candidate's real entry point. A prototype result alone leaves that check open. Include verified accepted limits from the existing PR body or the requester's recorded words. Record the approval evidence for each limit. If there are none, write `None.` Open full logs or history to resolve a specific claim. [Bounded output](../SKILL.md#bounded-output) limits the initial log excerpt. The full review scope and [verdict rules](#decide-and-act) still apply.
3. **Blockers and advisories.** Priority describes impact. To block this candidate, cite the applicable acceptance criterion, supported behavior or explicit repo or ownership rule. Show expected versus observed with a failing check, matched capture or direct source proof. Apply this test to every priority. A P2 or P3 defaults to advisory even on a changed line. An expected refusal passes when its response and effects match the brief. An issue confined to an excluded failure mode or unchanged shared code is advisory. Group findings with the same cause. Omit cosmetic preferences and speculative improvements. A passing review can have zero findings.
4. **Scope.** Read the accepted limits in the review brief as scope. List a matching finding as accepted, not as a blocker, and keep it visible in the report. On first review inspect the full unit diff and verify its acceptance criteria. Trace affected callers and relevant failure modes. If safety hinges on an unresolved assumption about a downstream consumer, use pstack’s [blast-radius](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/blast-radius/SKILL.md) for that assumption with the same reviewer, frozen evidence and authorized checks. For an interface change, use `codebase-design` to check interfaces, depth, seams and adapters against the plan. If the plan says module design is N/A, check that assumption. Apply the same blocker rule to design findings.
5. **Permissions.** Supply the [reviewer boundaries](safety-boundaries.md#4-the-reviewer) and authorized commands. For visible UI, give the reviewer the [capture evidence](#visible-ui-captures) for the affected action. Name required skills and their paths on the reviewer's host (`~/.codex/skills/<name>/SKILL.md` or the Claude equivalent). Record a missing skill as a limit.
6. **Result.** Give the checkpoint and report paths. Record attempt token, start/end identities, confirmed blockers with their evidence and location, any advisories worth retaining, commands, outcomes and limits. End with one verdict.

### Visible UI captures

Use Codex Capture when a visual artifact helps verify the changed behavior. For a static result, use `capture:capture-screenshot`. For motion, timing, an interaction sequence, or a requested video, use `capture:capture-demo-video`. Match the route, viewport, theme and fixture data when comparing revisions. A nonvisual change needs only its ordinary checks.

Collect evidence in the authorized Codex session that can see the app. Reuse a suitable artifact for the exact candidate. Give the reviewer the candidate identity, user action, expected result and readable path to the verified image or playable clip. The reviewer can assess that artifact from Claude or Pi. Keep capture files outside the worktree and share them externally only with authorization.

If Capture or screen access is unavailable, use matching supplied evidence or record which observation is missing. A required visual check stays unresolved until there is evidence. After a correction, refresh only evidence affected by the change and bind it to the new candidate.

### Reviewing a correction

Generate a short packet before dispatch (Node.js and Git). Run the [helper](../scripts/review-context.mjs) from the installed skill, using a fresh output directory outside the reviewed checkout:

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

> Recheck each assigned blocker, the correction and its effects on callers, including unchanged consumers. Keep prior advisory dispositions on resume and re-review. Reopen one only when new evidence proves a blocking violation or the requester changed the scope. If acceptance depends on documented baseline behavior, read the relevant baseline evidence alongside the affected callers. Expand inspection for an unresolved acceptance question. A newly proven blocker still counts in the current round.

The verdict covers the whole current unit. Cite prior verified evidence only where inputs, behavior and relevant dependencies still match. Run required current-candidate checks. If the prior freeze or evidence cannot be matched, or the effects cannot be bounded, review the full diff. On a worker replacement use the full coverage required by `recovery.md`.

## Decide and act

| On the frozen candidate | Verdict and action |
| --- | --- |
| Identity mismatch | `INSUFFICIENT_EVIDENCE`. Hold publication and reconcile the frozen identity under the limits below. |
| Confirmed blocker | `NEEDS_CHANGES`. On implementation runs, use the correction or replan decision below. |
| Required evidence missing, no confirmed blocker | `INSUFFICIENT_EVIDENCE`. Hold publication and collect the evidence. |
| Required checks pass, no confirmed blocker | `PASS`. Record advisories separately and continue to the authorized handoff. |

Count independent reviews per PR, or per unit for local delivery. Before first dispatch, record round 1 and the frozen identity in the run record. Record the attempt token, violated rules, evidence and verdict against that round. Resume from that record. Verify the candidate identity before dispatching a replacement or accepting new evidence.

- A fix or other change to the reviewed candidate needs a new freeze and uses round 2. After round 2, a changed candidate has no review available. Leave it unpublished and report the exhausted budget. The only exception is the extra-round correction below, which uses round 3.
- Supplementing evidence or replacing an interrupted reviewer on the same frozen candidate keeps the round. Apply the existing time, token and recovery budgets. If the evidence stays incomplete, leave the unit pending.
- A confirmed failed build or acceptance check can require a correction before a first review. Record the failed rule, including for pre-freeze fixes. If a check or review on the corrected candidate finds that rule violated again, stop immediately and use the failed-unit handoff. A different input, file or entry point can violate the same rule.
- On a round 1 blocker, assign the [correction](implement.md#correction-assignment) unless recurrence already requires replanning. Any confirmed blocker at round 2, including a new one or a failed acceptance check after the verdict, goes straight to the failed-unit handoff, unless the brief authorizes an extra review round and both of these are true: the blocker does not repeat a rule that an earlier correction already addressed, and its fix stays inside the confirmed scope with no new user decision, permission or paid usage beyond the brief. Then assign one correction under the same rules and review it as round 3. Record the reason in the run record and report it in the next status line. Any confirmed blocker at round 3 goes to the failed-unit handoff.

Keep advisories out of the fix assignment, including when a blocker touches the same file. Record worthwhile follow-ups once in the run record or one authorized follow-up issue. A `PASS` with passing required checks ends review on that candidate. Carry it unchanged into the [agreed delivery](finish.md#accept-and-publish), including the guide before publication and OSU Review for `osu-xyz/interface` PRs. If checks pass but a `NEEDS_CHANGES` report contains only suggestions, request one clarification from the independent reviewer on the same frozen tree in the current round. If the conflict persists, hold publication and report the unresolved verdict. Publication still requires its independent `PASS`. If the requester adopts an advisory, record the scope revision and acceptance criterion. Retain the review count for the original unit.

Before an authorized commit, recompute identity and compare the committed bytes with the frozen copy. For PR delivery, end with the verified PR URL and review outcome. If the selected route includes a merge, apply the [merge authorization rule](safety-boundaries.md#1-authorization).

## Failed-unit sub-issue and replan

1. Stop the unit. Save the candidate, failed checks or verdict, attempted fixes and unresolved blockers.
2. Locate the parent in the task or run record. Record a stable run/unit marker. On resume check the saved child ID, parent and repository for that marker.
3. With a known parent and permission to write, create or reuse one native child. Include the marker, expected and observed behavior, evidence, attempts and acceptance criteria. Save its ID before attaching it. Verify the relationship. Retry a partial attach using that child. With no known parent or no write access, save the issue body locally and record the exact pending tracker operation.
4. The coordinator owns the replan and [chooses whether it needs a planner](plan.md#choose-the-planner). Ask the requester only for a [decision that blocks the replan](kickoff.md#consume-the-confirmed-intake). Keep any joint planning in the same coordinator session. Check for [growth into a long run](kickoff.md#when-a-short-run-grows) at this decision. For recurring defects, name the assumption that allowed the rule to fail again and a probe whose outcome distinguishes competing explanations. Use available evidence or run the authorized probe. If blocked, mark the cause unresolved and make the probe the child's first step. Require a revised approach, bounded work and a check that detects the original failure. Accept under `plan.md` and save the result locally. If the child exists and tracker writes are allowed, record the plan on the child and verify the relationship and plan. Reuse an accepted plan on resume. The child unit keeps the parent unit's worktree ([Reuse worktrees](kickoff.md#reuse-worktrees), option 1).

Leave the original unit unresolved. Finish the handoff with a status report that gives the saved plan and the verified child link or pending tracker operation. End that report without an approval request for follow-up work. Start the child implementation only on the requester's explicit instruction. A replan does not give the original unit more corrections.

Record the verdict, identity, blockers, verified checks, evidence gaps and round count in the run record. Link the detailed report.
