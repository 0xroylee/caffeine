---
name: deliver-task
description: Coordinate a confirmed Caffeine task through design, implementation or independent review. Resume an existing delivery or compare workflow runs.
---

# Deliver a task

Invoke `/deliver-task` in Claude Code, `$deliver-task` in Codex, or `/skill:deliver-task` in Pi. A confirmed delivery handoff from `intake-task` also selects this workflow. Resume an existing run from its record.

## Route the request

Start a new delivery with the target repo's issue. If invoked directly, use [intake](../intake-task/SKILL.md) in place, then continue on confirmation. Reuse the same confirmed brief and permissions. Record the request class at kickoff and use the target project's entry points and checks.

| Request | Completion |
| --- | --- |
| Question or status | The coordinator answers from the available evidence. |
| Design only | Follow the selected planning route. Return its validated design and acceptance scenarios. For automation design, supply [design-automation-flow](../design-automation-flow/SKILL.md). |
| Review only | Freeze the named candidate. Return findings and a verdict on the named candidate. The reviewer must be independent of its authors. |
| Implementation | Deliver the change with its agreed checks and review evidence. For an authorized PR, select the route below. For `osu-xyz/interface` PRs, record the how-to-test guide (video and step frames) after review passes, before finishing or publishing ready. See [Finish](references/finish.md#accept-and-publish). |
| Workflow comparison | Use [Compare runs](references/compare-runs.md) before the first trial. |

For a manual same-repository PR with a confirmed controller handoff, follow [Host PR delivery](references/runtime.md#host-pr-delivery) through verified publication. The controller owns the stages and recovery. For managed Paseo tickets, forks and existing coordinator runs, follow the [coordinator review and PR loop](../intake-task/references/review-to-pr.md).

## Who does the work

The coordinator chooses whether to do the work or use a subagent. Delegate when a second perspective, specific capability or independent unit is worth the context and coordination it costs. A useful assignment says what outcome matters, why this worker can help and what evidence will settle the question. The worker chooses how to get there.

Honor explicit role and model choices. When the brief or publication route promises independent review, the verdict must come from someone who did not write the candidate and must cover its current identity. Reuse qualifying evidence. For a local change that calls only for verification, report the checks actually run.

## Bounded output

When the brief asks for bounded output, carry that choice through resume and include this guidance in build, correction and review assignments.

Return short results directly. For long test, build, trace or CI output, keep the original accessible within the role's permissions. Reuse an existing artifact or job link. If capture needs a new file outside the worker's scope, the coordinator handles it. Preserve the command's exit status.

Before bringing a long log into context, search by test name, request ID or error. Start with the result, a path or link for this attempt and up to 2,000 tokens of relevant lines. Mark omissions. Read surrounding lines or the full original to resolve uncertainty. If required evidence remains unavailable, report the gap. A missing match cannot establish a pass.

## Roles

Worker entries give the defaults for delegated work. An explicit role override also applies when the coordinator performs that role directly.

On Paseo, follow [Sub-agents](references/runtime.md#sub-agents) to start every `plan`, `plan-specialist`, `build`, `build-mechanical` and `review` worker with `caffeine job start --role` and drive it with `caffeine job send` and `caffeine job status` by default.

Before managed work, [check runtime compatibility](references/runtime.md) for the requested operation. On resume keep the recorded runtime and owner. For [local delivery](references/runtime.md#local-delivery), use the saved run. Paseo uses its pinned routes. Herdr and Orca use the pinned role routes or the host Pi profile. For a confirmed same-repository controller PR on Paseo, Herdr or Orca, use the [host PR handoff](references/runtime.md#host-pr-delivery). For managed Paseo kickoff, use the existing route pin named in the handoff; read and record its table and field sources before selecting roles. Never repin an existing run. For an unmanaged, unpinned kickoff, create a pin beside `required-checks.json` as described in [routes](../intake-task/references/routes.md). For a legacy handoff with no route pin, use the pinned `models` and defaults without host settings; do not create a pin. For a route pin, run `routes.mjs ls --pin "$routes_pin" --check --json`.

Find the default and alternative role routes in [route defaults](../intake-task/references/routes.default.json); choose a planner for a [bounded planning question](references/plan.md#choose-the-planner).

Honor explicit model, effort, speed, harness and billing choices. [Select alternatives before pinning](../intake-task/references/routes.md#select-an-alternative-before-pinning). Pi's `openai-codex` uses the subscription. An API route requires explicit selection. Fixes keep the unit's build route. Verify the selected speed on the worker turn. Stop the assignment on a route mismatch.

Use the [intake routing rule](../intake-task/references/handoff.md#choose-the-coordinator) before detailed planning. Keep one coordinator session through planning, the first build and resume. If a short run grows, [switch at the next planning decision](references/kickoff.md#when-a-short-run-grows). The coordinator settles conflicting evidence and accepts plans. Use `xhigh` for decisions spanning units, dependencies or competing designs. Use `max` for consequential evidence still in conflict after `xhigh`, or costly-to-reverse choices with several supported options. Record the reason and evidence, then return to the selected routine effort. Change managed effort on the same agent ID. For unmanaged sessions follow kickoff's user-change procedure.

## Stage references

Read the reference for the active stage. For new managed work, follow the [pinned stages and decisions](references/runtime.md#managed-workflow). At launch, use [worker context](references/worker-context.md) to resolve required skills and optional methods on the worker’s host. Caffeine defines roles, budgets, permission checks and review rules. The selected runtime hosts managed agents and records their activity.

| When | Read and act |
| --- | --- |
| Kickoff or resume | [Kickoff](references/kickoff.md) and [boundaries](references/safety-boundaries.md) §§1–2. Record the owner, authorization, workspace, budgets and coordinator checks. |
| Worker launch | On Paseo, use the [sub-agent job path](references/runtime.md#sub-agents) by default. Follow the [launch gate](references/launch-gate.md) to verify READY and the effective route before sending work. |
| Plan | [Plan](references/plan.md). Select the planner and validate the plan. For reviewed builds, [record checkpoint progress](references/checkpoints.md) from plan acceptance through finish. |
| Build | [Implement](references/implement.md) and boundaries §3. [Prepare checkpoint tests](references/acceptance.md) before implementation. Parallel units need disjoint files and separate worktrees. [Reuse a worktree before creating one](references/kickoff.md#reuse-worktrees). Serialize import codemods. |
| Review or correct | [Review](references/review.md) and boundaries §4. Assign checkpoint reviews, combine evidence and continue within budget. |
| Timeout or failed attempt | [Recovery](references/recovery.md). Reconcile the existing worker before retrying. |
| Finish or publish | [Finish](references/finish.md) and boundaries §7. Accept only the current attempt's evidence. |

Give each worker the applicable [boundaries](references/safety-boundaries.md). Record who wrote the candidate for review. Commits, pushes and PRs require user authorization. Shared-branch merges, deployment and live-system calls each require separate explicit authorization. A design-only run ends before building, scheduling or enabling a trigger. Use [STE rules](references/ste-rules.md) when editing boundary text.

Run records live under `~/.local/state/paseo-plan-build-review/<run>/`.

- Claude session ID: ${CLAUDE_SESSION_ID}
