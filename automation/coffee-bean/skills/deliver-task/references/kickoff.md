# Kickoff: discovery, run record, budgets, coordinator limits

Read this once at the start of a run and again when a new unit is added.

## One coordinator per run

1. The invoker reads the run record before reuse or launch.
2. The invoker matches a managed owner by agent ID and an unmanaged owner by Claude session ID.
3. If an owner is recorded, the invoker returns to that coordinator. If that coordinator cannot continue, the invoker stops under `recovery.md`.
4. The invoker does not launch a second coordinator.
5. For a new direct run, reuse the invoking Claude session when its verified model and effort match the intake selection. Otherwise launch the selected coordinator. After a managed intake claim, use the returned owner. An existing run, including one created before run lengths were recorded, resumes on its recorded owner and route.
6. A reused invoker checks itself by the "Reused invoker" row in `launch-gate.md`, in the current kickoff turn. The invoker records the joined `requestRef`, model and effort before substantive work.
7. The invoker records the Paseo agent ID for a managed session. The invoker records "unmanaged, no Paseo agent ID" and the session ID for an unmanaged session.
8. The invoker reconciles an unknown launch or send outcome under `recovery.md`.

### Find the unmanaged session ID

1. The invoker reads the "Claude session ID" bullet in the loaded `SKILL.md`.
2. If the bullet shows a UUID, the invoker uses that UUID as the session ID.
3. If the bullet shows the placeholder with a dollar sign and braces, the invoker uses the marker method below. The same applies if the invoker read the file directly and not as a loaded skill.
4. The invoker writes a unique marker token into its own session, for example with `echo <marker>`.
5. The invoker searches `~/.claude/projects/<cwd slug>/` for jsonl files that contain the marker.
6. The invoker requires exactly one file that matches and uses its filename as the session ID.
7. If zero or several files match, the invoker stops and reports. Do not pick the newest transcript. Do not launch another coordinator.

### Launch and receipt

If intake has claimed a managed coordinator, use the returned agent ID and token for the launch gate. Honor the handoff action before sending the initial packet.

Launch only if no owner is recorded and the invoker cannot be reused. Supply the model and effort selected at intake.

```text
PASEO run --no-wait --json --workspace <workspace_id> --title "<run>/coordinator/1" --provider claude --model <selected-coordinator-model> --thinking <selected-effort> --mode auto "<preflight prompt>"
```

Launch the coordinator in Paseo `auto` mode. In `default` mode, every first use of a tool sends a permission prompt to the person.

1. The invoker saves the raw launch receipt and the known IDs: agent ID, attempt token, selected effort and requested route. The invoker records the Claude session ID from `runtimeInfo.sessionId` in `~/.paseo/agents/<slug>/<agent_id>.json`.
2. The invoker verifies the exact `READY <token>` reply by the "Launch" row in `launch-gate.md`.
3. The invoker appends the observed route and the matched `requestRef` to the run record.
4. The invoker sends the handoff packet after step 3. The packet holds the absolute host path to `SKILL.md`, the run record path, role, token, objective, workspace, constraints and quoted authorization.
5. The packet tells the child to read `SKILL.md` now and each reference at its stage. The child does not rely on automatic skill discovery.
6. The coordinator owns dispatch, plan acceptance and decisions when evidence conflicts.
7. A managed invoker watches the coordinator until the run ends with a Paseo heartbeat on its own agent: the `create_heartbeat` tool or `PASEO heartbeat create`, for example `--cron '*/20 * * * *' --expires-in 12h`. A background shell watcher stops after 2 hours in Claude Code, and a run usually lasts longer. Each heartbeat prompt checks the coordinator's status and pending permissions, answers the permissions under "Wait" in `launch-gate.md`, and reports changes to the user. A heartbeat that fires while the invoker is busy fails with "already has an active run" and does not run again. The next heartbeat runs normally. When the coordinator reports the end of the run, the invoker deletes the heartbeat with `delete_heartbeat`. The invoker records the heartbeat ID in the run record. An unmanaged invoker has no heartbeat. It tells the user that status checks occur when the user asks for them.

### Effort changes

The coordinator selects effort under Roles in `SKILL.md`. The coordinator changes effort in place on its one agent ID. The check for a self update or a controller update follows the Claude table in `launch-gate.md`. An unmanaged coordinator asks the user to change its effort and records the authorization before it continues. The coordinator records the reason, selected effort, attempt token, observed route and matched `requestRef` in the run record.

### When a short run grows

At the next planning decision, apply the intake rule to the remaining work. For a switch to long, save the decision that triggered it, agreed scope and permissions, decisions and reasons, completed work, and outstanding worker IDs in the run record. Keep the same owner and budgets. Mark the transition pending before changing settings. An explicit coordinator model still wins. If model and effort already match the target, record the long route and continue planning in that session.

For a managed owner, use Paseo `update_agent` on its recorded agent ID with `settings: {model: "claude-opus-5-5", thinkingOptionId: "high"}`, substituting any pinned overrides. For an unmanaged Claude owner, have the requester select the target model and effort in the same chat. Verify the first subsequent model request against the [Claude record selection](launch-gate.md#claude-record-selection), including the original Claude session ID. Record the target, observed route and request reference before continuing the discussion or dispatching work.

On interruption, reconcile the pending transition on that owner. If the target is already verified, finish recording it. If the settings update applied only partly, complete it on the same agent and verify again. If the session changed or the host cannot apply the target, report the pending switch with its checkpoint. A slow worker or CI wait does not trigger promotion.

## Discover and resume

Resolve the Paseo CLI once: the execution host's configured CLI or `paseo` on PATH; on this Mac the bundled fallback is `/Applications/Paseo.app/Contents/Resources/bin/paseo`. Preserve the selected daemon (`--host` or `--home`, when applicable) across every command. Do not switch to a different daemon after a connection failure.

Read installed `run`, `send`, `inspect`, `wait`, and workspace help. Run `PASEO provider diagnostic <provider> --json` and `PASEO provider models <provider> --thinking --json` for each selected provider. When Fast is selected, check the development model's Fast capability and verify the actual turn at launch. For Pi roles, also require `pi auth check --provider openai-codex --model <bare GPT model ID> --json` to report ready on the same host. If login is needed, ask the user to complete it without exposing credentials.

Resolve the caller's workspace or match the requested directory with `PASEO workspace ls --json`. Pass the exact workspace ID at launch. For a Git change, give each unit one worktree for its whole life and [reuse a worktree before creating one](#reuse-worktrees). Read the target repo’s instructions, manifests, lockfiles and CI for the affected package. If the assigned checks need the project's documented setup, run it in each new or switched unit worktree before the first implementer starts, because implementers have no network (`safety-boundaries.md` §3). A documentation or binary-only change may need no dependency installation. Keep remote workspace paths and agent identities on their owning host.

Before creating anything, inspect the run record and recorded agents. Resume completed stages from accepted reports; inspect unknown launch or send outcomes before retrying so uncertainty cannot create a duplicate writer. Resume with the coordinator recorded in the run record.

## Reuse worktrees

Each new worktree repeats the dependency install, adds build output and makes the host scan many new files. On a shared host, worktrees are the main source of disk growth and of memory spikes. For each unit, take the first option that applies. Record the workspace ID, path, previous branch and the option in the run record.

1. **The unit's own worktree.** Corrections, re-reviews, recovery attempts and resume use the worktree recorded for the unit. A replanned child unit starts a new branch in its parent unit's worktree, from the recorded base or the saved candidate.
2. **An idle worktree of the same repository.** It qualifies when its Paseo workspace has no unarchived agent, terminal or pin, `git status --porcelain` prints nothing, and `git rev-list HEAD --not --remotes` prints nothing. Fetch, then run `git switch -c <new-branch> <base>`. Run the documented dependency setup only when a lockfile or manifest differs between the previous HEAD and the base.
3. **A new worktree.** Run `PASEO workspace create --isolation worktree --mode branch-off --base <ref> --new-branch <name>`, then the documented setup.

Planners, reviewers and map reviewers read code and never get a worktree of their own. Launch a planner in the caller's workspace or in the unit's worktree at the recorded base. Launch a reviewer in the unit's worktree on the frozen candidate. A review-only request for a PR takes a worktree under option 2 and checks out the head with `git switch --detach <head>`.

Keep at most three unit worktrees with active writers on one host, unless the run record states a different limit for that host. Queue the other ready units. When a unit ends, leave its worktree clean, with every commit pushed or saved in the run record, so that the next unit can take it under option 2.

## Run record

Keep it outside tracked source under `~/.local/state/paseo-plan-build-review/<run>/run-record.md`. Record: objective and the exact words that authorize each action class (implement, commit, push, PR, issue writes, merge after review, extra review round; merges and deploys are never implied), the request class (question, design, review, implementation or explicit comparison), the initial run length and reason, the coordinator's agent ID and Claude session ID, and each model or effort change with its reason, workspace and baseline per unit, accepted plan, each role/attempt's agent ID with requested and observed route, checkpoint and report paths, stage, frozen candidate identity, verdict, recovery count, the review round and violated rules per unit, and the budget table below. When the run ends, [mark its end](finish.md#mark-the-runs-end) in `run-end.json` in the same directory.

## Budgets and the exhaustion action (set before the first implementer starts)

For every unit write a line like:

```
unit <key>: review cap: <explicit cap or none> | investigate remaining blockers from round 3 | fresh tokens ≤ <N>M (implement + review) | wall clock ≤ <H>h
on token/time exhaustion: A or B | parent tracking issue: <repo and number, if known>
```

- Apply the [review limit](review.md#continue-the-checkpoint) per checkpoint. Aggregate token use and elapsed wall time for the whole unit. Concurrent reviewers share one elapsed interval.
- A token budget counts **fresh tokens** only: uncached input plus output. Cache reads do not count toward the budget, because later turns can reread context. Record cache reads anyway. (The owner's choice of 2026-12-08: 「改预算规则 A+B」, after cache reads made a unit look 30 times larger than its fresh usage.)
- The default token estimate is 3M fresh tokens per unit, or about 10× the first implementation's fresh usage when that is known. For review-only work use the requested allowance, or estimate from a comparable review. Label estimates provisional.
- If an explicit review cap prevents another correction, follow the [failed-unit handoff](review.md#failed-unit-sub-issue-and-replan). Otherwise check the extension rule first at token or time exhaustion. If the unit cannot continue, apply the recorded exhaustion action. Use B if any required check or review is missing or has not passed on the integrated candidate, including for older runs that selected A. Otherwise default to B unless the user authorized A.
  - **A** — only with explicit draft authorization and a current integrated pass on all mandatory scopes and checks, publish the reviewed candidate as a draft. State any remaining advisory findings and stop the unit. Otherwise use B.
  - **B** — commit nothing further, report the verdict and findings to the user, stop the unit.
- **One extension per unit.** At token exhaustion the coordinator must add exactly 50% of the original fresh-token allowance once if all conditions below hold. If the full increase would exceed a hard cap, grant zero, keep the allowance and extension count unchanged, and apply the recorded exhaustion action. At time exhaustion the coordinator can extend the currently recorded time allowance by up to 50% under the same conditions. Either granted extension consumes the unit's one extension.
  1. The run record shows no previous extension for this unit. The resulting limit fits every user-specified hard cap.
  2. A candidate passed the coordinator checks and has an independent review verdict.
  3. Only one correction of named findings and its remaining review round are needed. No P0 or P1 finding is open.

  If any condition fails, another limit prevents dispatch, or the extended allowance runs out, apply the recorded exhaustion action. For an eligible extension, persist the unit, resource, original allowance, increase, new limit and reason before dispatch. Read that entry on resume and report the increase in the next status line. A stopped unit stays stopped on resume. End its status with the verdict and outstanding work. Never ask for more tokens or hint that the user could supply a new allowance. A new value the user independently supplies for a named unit applies to that request. Keep the extension count and any explicit review cap.
- Before each review or correction, tally build and review usage once (see `finish.md`). Include direct build or fix turns from the coordinator session. Attribute only the turns for this unit. Record used and remaining fresh tokens and wall time under the unit's existing budget. Separate cache reads from fresh input and output. Reconcile missing usage against provider records. If still unavailable, record known usage and the gap; keep the wall-clock limit. For a hard token cap, dispatch only within a verified remaining allowance. On confirmed exhaustion follow the one-extension rule above before issuing the next assignment. Split remaining tokens among concurrent assignments so their combined allowance fits the unit. Give each worker its share and the common deadline. Sample live usage during normal status checks when available.
- Post one status line when a checkpoint starts a correction round or the unit crosses half its token budget.

## What the coordinator can do itself

The rules are in `safety-boundaries.md` §1 and §2. Read them at kickoff and quote the user's authorizing words in the run record.

At kickoff, list the project-specific commands the coordinator must run outside the worker sandbox, such as a dependency fetch, an isolated integration check or an authorized CI retry. Use the affected package's actual toolchain. If a new outside-sandbox command is needed, follow the authorization rule in §2. A direct build uses the same implementation limits and evidence as a delegated one.

## Parallel units

Parallel work needs disjoint files, a separate worktree per unit at the same recorded baseline (chosen under [Reuse worktrees](#reuse-worktrees)), and one owner per shared file. When two units touch adjacent lines, finish both, then stack the later one on the earlier one with an authorized merge commit and say "stacked on #N" in the PR. A guard whose baseline is keyed by file path is assembled last, on top of every file-moving unit.

## Consume the confirmed intake

Carry the source issue, confirmed outcome and scope, acceptance check, delivery route, and quoted authorization into the run record. Use the issue as the unit's parent. On resume, match the existing run before starting a worker. For a chat-only draft, keep its stable source reference and record any pending issue operation.

For a Coffee Bean handoff, record the confirmed settings file alongside the baseline. If the handoff names an existing `routes.json`, read and record it before selecting roles; that pin wins over settings and the current host. Never repin it. Only an unmanaged, unpinned kickoff creates a route pin. For a legacy handoff without a route pin, resolve from the pinned `models` and defaults without host settings, and do not create a pin. Apply the existing launch gate and record the observed route. Fixes reuse the current selected build route; a re-pick is recorded. On resume read the recorded files.

For a long run, record the Claude session ID when the requester agrees to the plan, when the coordinator starts the first authorized build, and at resume. Match all applicable entries to the original owner. For a design-only run, finish at the agreed plan. Use role defaults unless overridden. Record known budgets, the exhaustion action, authorized checks and publication permissions.

The confirmed brief authorizes each ready unit within its scope and permissions, including after resume. Continue when the plan's prerequisites and run limits permit. Ask only for a decision that blocks delivery or for missing authorization, including a material change to the agreed scope. Limit the question to actions needed for the selected delivery route. For example, a scope decision on a local delivery needs only local permissions. Continue independent work that meets its prerequisites.
