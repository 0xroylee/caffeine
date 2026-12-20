# Finish: acceptance, publication, accounting, report

Read this when a unit or the run ends.

## Accept and publish

For every unit opening an `osu-xyz/interface` PR through the helper, after independent review passes, record the guide on the reviewed head's local QA stack before publication: for each changed UI flow, a desktop and a mobile video at 2× and one frame per step from the same recording. An admin-only flow can omit mobile with a stated reason; a step with an external effect (email, Stripe, OAuth) keeps its reason. Prepare numbered `## How to test` steps and collapsed `guide-steps.json`, then publish the PR as a draft. Before uploading images or editing the body, read back that the matching PR is still a draft at the reviewed head; if it is already ready, do not edit the body or mark it ready again, but wait for the current head's OSU Review result with `osu_report.py wait` and report any guide discrepancy. Upload the videos and frames using the PR number with `review_shots.py --guide-dir` and put its `how_to_test` output in the body. Mark it ready with `python3 ~/codebase/osuo-mono/skills/shared/scripts/how_to_test.py ready --repo osu-xyz/interface --pr <N>`; it refuses a missing guide. The bot then reviews that head once and merges when its rules hold. For a correction after OSU findings, update the guide for changed states before pushing the corrected head, since the push starts the next review. Follow “Review with screenshots” in `~/codebase/osuo-mono/skills/shared/references/run-contract.md` for capture and upload commands and guide requirements.

Accept a direct unit from its recorded diff or artifact and current checks. For a delegated unit, match the worker's report and evidence to the current attempt. Record the candidate identity and any required verdict before [archiving owned, idle workers](paseo.md#stop-and-archive). Stop only agents or servers this run started; keep workers when asked; preserve reports and screenshots. Do not delete workspaces, unrelated agents or the daemon. Leave each unit's worktree clean, with its commits pushed or saved in the run record, so that a later unit can [reuse it](kickoff.md#reuse-worktrees).

Publication follows the authorization recorded at kickoff. Commit messages and PR bodies are English; the PR body states the verified review outcome, the checks run and by whom, what nobody verified, merge order for stacked branches, and any manual checks owed after landing. Drafts require the same integrated pass and current check evidence as ready PRs.

## Mark the run's end

When the whole run ends, after the final report, write `run-end.json` beside the run record. A local delivery has no `run-record.md`, so write `run-end.json` in its run directory. Write it last, after every record update, and replace it atomically by writing a temporary file and renaming it.

```json
{"status": "finished", "at": "2026-12-08T02:00:00Z", "reason": "U1 published as #123; nothing owed"}
```

- `finished`: no agent of this run is needed again. Every unit is published, handed off or stopped, and no person owes this run an answer.
- `waiting`: a person owes an answer that resumes this run, such as an approval, a merge decision or an open escalation. Name it in `reason`.

A host can archive the run's remaining agents, including the coordinator, after `finished`, and keeps them while `waiting`. On resume, update the run record first, which makes the old marker stale, then write a new marker when the run ends again. A run without a marker is still running.

For CI failures, inspect the affected job's steps, logs, annotations and documented timeout. With [bounded output](../SKILL.md#bounded-output), link the job attempt and cite the failing step. Record the observed cause or mark it unknown. Retry a confirmed transient failure only within the run's existing authorization and retry limit.

### Record the delivery

For a PR route, follow the [reviewed PR handoff](../../intake-task/references/review-to-pr.md) once the review and required checks pass on the same tree. The helper records the managed Paseo delivery before it returns the verified URL, including for a draft. Save the URL and reviewed head in the run record.

For managed Paseo, run `caffeine workflow current --run "$run" --settings "$required_checks"` before writing `finished`. Require `flow.stage` to be `end`. At `end`, skip `advance`.

If `current` still shows the deliver action after publication, verify that the PR head matches the reviewed commit. Save the following decision to `"$decision"`. Use the stage, checkpoint and round from `current` and the full reviewed tree OID.

```json
{"stage":"deliver","checkpoint":"CP1","round":1,"outcome":"pass","tree":"<reviewed-tree-oid>"}
```

```sh
caffeine workflow advance --run "$run" --settings "$required_checks" --decision "$decision"
```

For a local Paseo route, submit the same decision from the project root after you accept the local result. Require `caffeine delivery status --run "$run"` to print `PASS`.

If the brief authorizes merge, merge at the reviewed head after the delivery is recorded. Record the merge and write `finished` after it completes. Write `waiting` while a person must act. For a PR route without merge authorization, finish after you record the delivery and verified URL.

### Delivery PR body

The delivery PR body must include the acceptance case table: condition and action → outcome → check, with each result. It must describe supported failures and what each leaves behind. It must include a `## Accepted limits` section. Report the checkpoint outcomes, reviewer scopes and modes, and outstanding advisories separately from accepted limits. Copy the verified accepted limits from the review brief. Write `None.` if no limit is accepted.

Each accepted limit must name the finding, who accepted it, when, and the reason. The owner or the repo maintainer accepts a limit. A P0 or P1 limit requires the repo maintainer. The coordinator does not accept limits.

## Token accounting

Report usage by role and by unit from the provider session files; subscription routes have no invoice, so give tokens, not money (Pi's `cost` field is an estimate at API list prices).

### Read the tally

For Paseo builds and fixes, use the `measurement` on submitted decisions in `paseo-state.json`. For reviews, use the reviewer's session file below. Review decisions have no `measurement`. Use session files for direct work and to fill gaps in recorded measurements. Count each turn once.

`caffeine delivery status` and `caffeine workflow current` show rounds and attempts left. Record fresh tokens used against the limit in the run record's budget line. No command prints used tokens against the limit for Codex and Pi sessions.

- **Codex**: rollouts under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, moved to `~/.codex/archived_sessions/` when the agent is archived. First line `session_meta.payload.cwd` identifies the worktree; the last `event_msg` with `payload.type == "token_count"` holds `info.total_token_usage` (`input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`, `total_tokens`), cumulative for the session. `turn_context.payload.model` distinguishes the main model from `codex-auto-review` subagents.
- **Pi**: `~/.pi/agent/sessions/--<cwd slug>--/*.jsonl`; sum `message.usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, `cost.total`) over assistant messages; `model_change` gives the model.
- **Claude coordinator**: `~/.claude/projects/<cwd slug>/<session>.jsonl`; for `type == "assistant"` records take the largest `message.usage` snapshot per `message.id` (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`) and sum; split by timestamp to isolate one run inside a longer session.

## Final report

For an explicit comparison of workflow variants, follow [Compare runs](compare-runs.md).

For each unit give the integrated verdict, each checkpoint’s rounds, required and advisory scopes, reviewer results, missing reports, deduplicated findings, blockers or evidence gaps, the rule behind each correction, checks and CI, any published PR, and next decision. For failed units include the child URL, parent link, replan and any pending tracker operation. Group related units when their outcomes match.

For an implementation run, compare the original delivery window with the actual finish and elapsed time from build start. Explain a miss using the recorded stages. If delivery stopped early, report the stopping point and time instead of a completed duration.

When the coordinator also builds, attribute its build turns to that unit once and keep the remaining coordinator usage separate. Report actual usage by role and unit, with cache reads, fresh input, output and elapsed time. Record coordinator effort changes and deviations with reasons. Include merge order for a stack, a path map for a move, or stage status for an incomplete run when it helps the reader act.
