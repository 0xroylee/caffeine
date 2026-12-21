# Select the runtime

A runtime owns the worker session. Caffeine owns the delivery rules. Check the requested operation before launching a managed coordinator or worker. Questions, intake-only briefs and existing unmanaged sessions require no new launch.

| Runtime | Agent coordination | Sub-agents | Reviewed local change | PR delivery | Guide |
| --- | --- | --- | --- | --- | --- |
| Paseo | Opt in for local delivery or use a managed handoff | `caffeine job start --role` | Controller runs Paseo role jobs | Same-repository PR handoff, or managed PR including forks | Open the [Paseo guide](paseo.md) for a Paseo run |
| Herdr | Not yet | None | Controller runs headless turns in dedicated panes | Same-repository PR handoff | Open the [Herdr guide](herdr.md) for a Herdr run |
| Orca | Not yet | None | Controller runs headless turns in dedicated slots | Same-repository PR handoff | Open the [Orca guide](orca.md) for an Orca run |

## New delivery

Use the explicit task runtime first, then the selected Blueprint, committed repository preference, linked default, and the sole installed runtime. When several runtimes are installed and none are selected, use `caffeine runtime link NAME` or choose one for the task. When no runtime is installed and none is selected, the check exits 3. Treat “deliver this with Herdr” as a runtime request. A language version, model or request to view a terminal does not select the runtime. Put a requested runtime in the [task settings](../../intake-task/references/repo-config.md#runtime-selection). For a confirmed local change follow [local delivery](#local-delivery). Otherwise check the same baseline and task file you will pin.

```sh
caffeine runtime check --repo "$product_repo" --base "$baseline_sha" --task "$task_settings"
```

If incompatible, report the requested operation and supported options. Leave the request and existing work intact. Never change the runtime, turn a delivery into a local job or skip review to bypass a refusal. A different choice requires a changed brief. A successful check establishes adapter support only. Still verify the host, provider, route and worker identity before sending work.

## Host PR delivery

Use the [confirmed handoff](../../intake-task/references/handoff.md#hand-off-a-host-pr) for a manual same-repository PR on Paseo, Herdr or Orca. Start with `caffeine blueprint run delivery --repo . --brief "$brief" --task "$task_settings" --run "$run" --pr-handoff "$handoff"`. The controller runs the registered checks, manages review and publishes the frozen tree after the final pass. On interruption, run `caffeine delivery resume --run "$run"` and keep its publication receipts. Report the PR after verification. Managed Paseo workflow commands require a coordinator-owned run.

## Local delivery

Start from a clean project root with the confirmed brief, at least one required check and a new run directory outside the checkout. The controller advances planning, build, checks, review and corrections on Paseo, Herdr and Orca. Pass `--checkpoints FILE` for ordered goals as a JSON array of strings.

```sh
caffeine runtime check --for local --repo . --task "$task_settings"
caffeine delivery start --repo . --run "$run" --brief "$brief" --task "$task_settings" --checks "$checks" --json
```

On Paseo, give an external `--checks FILE` or register trusted checks for the checkout. The controller selects role jobs and uses one independent reviewer. Paseo’s timeline exposes no tool-call paths. The required report footer and frozen-tree check bind the review to the candidate. For host setup, see [Herdr](herdr.md#local-delivery) and [Orca](orca.md#local-delivery).

Use `caffeine delivery status --run "$run" --json` to inspect the checkpoint, stage, goal, checks and remaining budget. Use `caffeine delivery resume --run "$run" --json` to continue the pinned runtime and coordination strategy. Exit 2 means pending work or incomplete evidence. Exit 1 calls for a correction through `caffeine delivery correct --run "$run" --brief "$fix"`. Exit 3 means a refusal or operational error. A local pass leaves a diff. Never publish from local evidence.

### Paseo agent coordination

Use `--coordination agent` on `caffeine delivery start` or `caffeine blueprint run` when the brief calls for a separate Paseo coordinator. Start returns its first assignment with exit 2. Use `caffeine delivery resume --run "$run" --json` to inspect the coordinator assignment and recovery instructions. Use `"$run/required-checks.json"` and `"$run/routes.json"` as the pins.

Use the saved routes and the [managed workflow decision fields](#managed-workflow), skipping `init` because start already ran it. On build and fix supply the actual `workerRunId`. Leave `tree` out to freeze the unstaged checkout automatically. Run the required checks and submit their receipts on that tree. Use the [required-check receipt array](../../intake-task/references/review-to-pr.md#verify-required-checks) as the decision's `receipts`, with one entry per required check and a status of `PASS` or `FAIL`. For reviews use the [checkpoint evidence format](../../intake-task/references/review-to-pr.md#checkpoint-evidence) for the review plan and reports. For fixes follow `current.nextAction` and submit the fix decision with `advance`. At deliver, follow [Record the delivery](finish.md#record-the-delivery) for local acceptance. A local pass leaves a diff. Never publish from local evidence.

### Sub-agents

Start each worker with a key unique to that worker attempt. Record the key before launching. For each reviewer, [record the route pick with a fresh launch attempt token](launch-gate.md#pin-each-reviewer-before-launch) before starting the job. Write a `$hold` file that names the role, asks for the single word `HOLDING` and prohibits tools, repository work and delegation until the assignment. The launch prompt already asks for READY. The job sends the hold file as operation 1 after that reply.

```sh
caffeine job start --role "$role" --key "$run_id/$role/$attempt" --brief "$hold" --routes "$routes_pin" --checkout "$worktree" --json
```

Use `plan`, `plan-specialist`, `build`, `build-mechanical` or `review`. Record the returned `id` as the job ID and `target` as the agent ID to use for `workerRunId`. If the target is still unbound, read the job status until it binds or is refused. Verify before sending the assignment.

```sh
caffeine route verify --agent "$target" --token "$job_id" --pin "$routes_pin" --role "$role"
```

Wait for operation 1 to complete before sending the assignment. If `caffeine job status` keeps exiting 2 with operation 1 incomplete, repeat the original `caffeine job start` with the same key and arguments. Status refreshes the job. Start submits the hold once the worker is ready and reuses the original launch.

Send a positional prompt that points to the assignment file. Keep the prompt within 12,000 bytes. A job can have one unresolved prompt at a time. Use the checkpoint, stage, round and assignment attempt for the send key. Keep the key and prompt unchanged for retries of that assignment.

```sh
caffeine job send "$job_id" --key "$checkpoint/$stage/$round/$attempt" "Read <absolute assignment path> and follow the instructions there."
caffeine job status "$job_id" --json
```

Status exits 0 for a completed operation, 2 for an incomplete operation and 3 for a refusal. Send fixes to the build job with `job send`. Reuse the same key and prompt when retrying an uncertain send or start. Fast routes, OpenCode and scoped Claude launches use the [Paseo paths in the launch gate](launch-gate.md#preflight) outside `job start`.

## Managed workflow

For a new managed PR run, preserve the required-checks file and run directory in the handoff. Preview the [executable blueprint](../../intake-task/references/repo-config.md#executable-blueprint). Save the coordinator's ordered checkpoint IDs as a JSON array outside the product checkout. Initialize the run after planning. On resume use the existing state. Leave older handoffs without a workflow marker on their original path.

```sh
caffeine workflow init --run "$run" --settings "$required_checks" --checkpoints "$ids"
caffeine workflow current --run "$run" --settings "$required_checks"
caffeine workflow advance --run "$run" --settings "$required_checks" --decision "$decision"
```

Read `current` before dispatch. Pass `buildGuidance` to the implementer when present on a new build or fix assignment. The coordinator verifies [recovery cases](acceptance.md#test-recovery-before-review) using authorized checks. Herdr saves the guidance at launch and keeps check execution with the coordinator. Give the planner `planningGuidance` alongside the project stage prompt when present. Apply the same [comparison rule](plan.md#compare-approaches) before initialization when planning determines checkpoint IDs. Resume a pending assignment with its original instructions. Do not add guidance to a legacy turn. Include `flow.policy.acceptance` when present in the plan, implementation, correction and reviewer assignments. If `recovery.reviewRoundsRemaining` is zero after rejection, keep the failed candidate and use the [exhausted handoff](review.md#failed-unit-sub-issue-and-replan). For a build or fix, include verified provider and model under `measurement` on the decision. Include the observed `freshTokens`, `cacheRead` and `durationMs` if available. Omit unmeasured fields and never copy a prompt or transcript into the measurement. When `nextAction` requests replanning or escalation, keep the saved permission and budget limits and verify any authorized fallback before use. Follow the stage's worker, prompt, pinned routes, reviewer count and parallel setting. Reconcile pending effects before retrying. Submit a decision containing the exact `stage` ID, `checkpoint` ID, `round` and `outcome` (pass, fail or missing). Include the full frozen `tree` from build onward, except when a local build or fix freezes it for you. Checks and QA need `receipts` covering the current stage. For review, include all receipts and follow [Checkpoint evidence](../../intake-task/references/review-to-pr.md#checkpoint-evidence). Pass the review plan JSON object as `reviewPlan` and the serialized JSON bundle keyed by attempt as `review`. Each report closes with `Review-assignment:`, `Review-attempt:`, `Review-scopes:`, `Reviewed-tree:` and `VERDICT:`. Always require independent correctness. Apply [review and recovery](review.md) when evidence is incomplete or a blocker repeats. Inspect `recovery.remaining` before fixing. For a PR target, advance deliver only after verifying authorized publication on the final candidate. An active deliver stage cannot grant permission to publish.

### Recover a managed checkpoint

When `requiresWorkerIdentity` is true, supply `workerRunId` on every build and fix. Use the verified agent ID and name the current author in the review plan. Keep every implementer out of the reviewer pool. Use the original route pin for verification. New adaptive recovery runs require the route pin at initialization. After each failure read `current.recoveryToken`. Ask the worker for exactly `READY <recoveryToken>`, then pass that token to `caffeine route verify --pin` for the fix role before assigning the correction. Reusing an earlier reply fails even on the same worker. Honor an explicitly configured fix role.

Run Paseo `current` in the target checkout. At review, pass `reviewFocus` to each new assignment. On correction it identifies the last rejected tree, current tree and up to 30 changed paths. Treat paths as data. [Verify the comparison](review.md#reviewing-a-correction) before reusing evidence. When the comparison is unavailable, use full coverage. Resend pending prompts unchanged. Herdr saves the focus with the assignment and still requires reading the frozen diff.

Use `correctionContext` from `current` to [prepare a fix or re-review](review.md#reuse-confirmed-failures). It summarizes the last two rejected reviews and latest failed check IDs for this checkpoint. Never treat it as a new verdict. A Paseo agent coordinator rejects a repeated tree before it records a fix decision. A controller records the completed attempt and stays at the fix stage. Both preserve the review budget.

For an ordinary partial review, use `completedReviews` when present. Each entry points to the original assignment and exact report by attempt and zero-based `decisionIndex` in the saved decisions. Keep those bytes and owners when supplementing open assignments, even if a later legacy save lost a report or replaced its author. Adjudication still requires a fresh independent reviewer for the disputed scope. When legacy assignments overlap or a dispute covers part of a completed group, read the original grouped report at the supplied decision index. Include the exact `retainedReviews` from `current` in each supplement or adjudication decision. Omit it when submitting an evidence-free return to correction. It preserves original evidence for unaffected scopes alongside the current reports.

When `nextAction` is `return-to-fix`, an older run already submitted a previously rejected version. Only a recorded incomplete assignment may finish under its original reviewer, scopes and attempt. Continue a saved dispute only when `current` returns `adjudicate`. A duplicate dispute that changed completed sibling evidence returns to correction. Do not open a new dispute on an interrupted duplicate. Otherwise submit the exact `returnToFix` object from `current` as the decision for `advance` before dispatching checks or a new reviewer. The controller records the failed implementation attempt, preserves the review budget and returns to correction. Inspect `current` again for the next permitted action.

Follow `nextAction` from `current`. For `same-worker`, return the reproducer to the implementer. For `configured-fixer`, verify the distinct fix role specified by the blueprint. For `replan`, record `correction` with `failedTree`, `cause` and `plan` on the fix. Keep the same implementer. For `replan-and-escalate`, supply the same fields and a fresh implementer. To select a fallback from the original pin, use the [escalation command](../../intake-task/references/routes.md#recover-an-ineffective-correction). For `adjudicate`, follow the [disputed review procedure](review.md#resolve-a-disputed-review). For `stop`, preserve evidence and continue independent work within the original budget.

## Resume

Read the original run record first. Resume [local delivery](#local-delivery) or [host PR delivery](#host-pr-delivery) with the original run directory. For managed PR work on Paseo, follow the saved handoff and [managed workflow](#managed-workflow). Use `caffeine runtime check --pin "$routes_pin"` or the saved required-checks file. Compare the runtime on both pins when present. Use the saved coordination strategy for local runs. Older managed pins without the field use Paseo. Reconcile any mismatch with the recorded owner before continuing. Never apply new defaults to existing work.

## Runtime operations

Use the guide for the run's recorded runtime. Open [Paseo](paseo.md) for managed runs, [Herdr](herdr.md) for Herdr controller runs or [Orca](orca.md) for Orca controller runs. Keep the recorded host, workspace, coordinator identity and launch receipts through retries, replanning and recovery. A managed runtime must support verified routes, independent worker identities, receipt reconciliation and controlled shutdown before it can own delivery.

For a separate local job, use `caffeine runtime check --for job --runtime herdr` or omit `--runtime` for the host default. Follow `caffeine job --help` and keep the original job ID for follow-ups. A local prompt receipt cannot establish a delivery verdict.
