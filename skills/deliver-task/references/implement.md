# Implement

Use this for authorized builds and corrections, including work the coordinator owns.

## Implementer assignment

The owner needs the unit's goal, why it matters, the workspace and baseline, file ownership, permissions and observable acceptance checks. Include the applicable module design and constraints, or point to their readable location in the accepted plan. Include the [chosen approach and its deciding evidence](plan.md#compare-approaches) when the plan compared alternatives. Before implementation, [reuse or generate acceptance tests](acceptance.md) and pass the baseline observations to the owner. When the [accepted plan has a worked example](plan.md#test-a-decision-before-building), exercise it through the product entry point and link the result to the candidate. The implementer chooses the steps and reports a design question if a required interface falls outside the plan.

Include the [acceptance boundary and baseline evidence](plan.md#define-the-acceptance-boundary) in the first build assignment if build comes first.

A delegated implementer follows [the implementer boundaries](safety-boundaries.md#3-the-implementer). Give it the report token and any exclusions specific to the unit. A sandboxed worker returns its evidence between `=====BEGIN IMPL REPORT <token>=====` and `=====END IMPL REPORT <token>=====` with `STATUS: SUCCESS <token>` or `STATUS: FAILURE <token>`. Extract the report from the rollout if the closing marker is truncated. The coordinator handles authorized checks and Git operations outside the worker's permissions. For direct work the diff and check results go straight in the unit record.

For [bounded output](../SKILL.md#bounded-output), include each check's result and evidence location in the unit record or marked worker report.

## Correction assignment

For a reported bug, check the target repo's troubleshooting guide for a matching trigger. When a confirmed incident has a reusable diagnosis, include its FAQ entry in the unit's ownership before freeze and use `bug-faq` to record the evidence, fix and prevention check. Review-only assignments report findings without editing the FAQ.

Use the initial development route, reasoning effort and speed. Assign only the confirmed blockers selected under `review.md`. For each, give the violated requirement, expected and observed behavior, evidence, owned files and acceptance check. Link the full review as context. A should-fix or note stays advisory unless the user adopts it as a scope revision.

Use the [checkpoint’s confirmed failures](review.md#reuse-confirmed-failures) to identify related cases before editing. Before correcting code, [turn an escaped failure into a test](acceptance.md#write-the-test) or reuse a reproducer that already exposes it. For every correction, name the rule that failed and trace the inputs and entry points that share the cause. Fix the shared behavior. Add a regression test for the reproduction and at least one other case that would escape a fix limited to that example. When the coordinator states or clarifies a general rule to settle a blocker, list every caller, adapter and entry point the rule governs. Require a test for each one, not only for the cases the reviewer reported.

In a disposable copy of the corrected code, deliberately break the rule, for example by handling only the reported input. Run the regression test and verify that the expected behavioral assertion fails. Run the same test on the clean candidate and verify that it passes. Report the mutation, command and both results. If the sandbox cannot host the copy, pass the check to the coordinator. Missing results leave the correction unverified.

## Before the first review

Compare the actual changes with the prepared cases. If a changed path relies on an untested assumption, exercise one counterexample alongside a valid control. For retries, use the [recovery cases](acceptance.md#test-recovery-before-review). Record the observation or the gap with the checkpoint. Correct a confirmed failure before reviewer dispatch. Reuse matching evidence and keep the same checks, reviewers and budget.

## Accepting implementation

Read the report and actual diff. On a recurring failure, [diagnose, replan and continue](review.md#continue-the-checkpoint) within the existing authorization and budget. For document-heavy candidates, verify changed path and line references, reproduce reported measurements with the stated command when authorized, and compare consequential claims with the source before the first freeze.

## Sync an existing product map

The map must describe the reviewed candidate's affected outcomes, entry points, checks and relationships before freeze. The coordinator can sync the affected rows directly or assign the map alone to `feature-map-sync`. Read the map evidence rules at `create-product-feature-map/references/reconcile.md` under the host’s skill root. A map edit cannot resolve a product regression. Keep map reviews read-only and give a shared map one writer at integration.

## Parallel units

Give each unit its own worktree at the same recorded baseline, chosen under [Reuse worktrees](kickoff.md#reuse-worktrees), including relevant uncommitted inputs. Give shared files and integration one owner. Parallel work is useful when independent units can finish without competing for files or evidence. Do not start from a remote default branch merely because it is the tool's default.

## Checkpoints

Build the next eligible behavior in the accepted plan. During development run the smallest check that observes the change. At a checkpoint run its acceptance cases and any earlier cases affected by the change. On correction add the targeted regression evidence above. Include an end-to-end check through the real entry point when correctness depends on how components interact. Report simulated boundaries. Run project-mandated checks at their required stages.

The coordinator owns one set of results for each candidate. Record the check, command, inputs, environment, result and evidence location with the freeze. Run the full required suite once on the final integrated candidate. Reuse matching results already collected on that freeze. Rerun a check when its evidence is missing, stale or disputed, or the project requires a repeat.

For reviewed work, freeze and [review the checkpoint](review.md#assign-checkpoint-reviews) before starting dependents. The coordinator [updates the board](checkpoints.md) as work advances. A progress snapshot alone never establishes a pass.

After each coherent work batch and before handoff or compaction, have the worker report the attempt token, role, workspace/baseline, evidence, diff identity, remaining tasks, decisions, checks and owned running commands. A direct owner records progress in the same run record. For a Codex worker confined to the worktree, collect its checkpoint from the session and save it outside tracked source. Workers with permission to write the checkpoint path can replace it atomically.
