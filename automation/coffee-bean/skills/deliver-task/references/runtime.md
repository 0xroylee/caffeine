# Select the runtime

A runtime owns the worker session. Coffee Bean owns the delivery rules. Check the requested operation before launching a managed coordinator or worker. Questions, intake-only briefs and existing unmanaged sessions require no new launch.

| Runtime | Lark and PR delivery | Local job |
| --- | --- | --- |
| Paseo | Supported, default | Supported |
| Herdr | Unsupported | Pi only, opt in on the host |
| Orca | Unsupported | Unsupported |

## New delivery

Use the explicit task runtime first, then the committed repository preference, then Paseo. Treat “deliver this with Herdr” as a runtime request. A language version, model or request to view a terminal does not select the runtime. Put a requested runtime in the [task settings](../../intake-task/references/repo-config.md#runtime-selection). For confirmed local work on Herdr follow [local Herdr delivery](#local-herdr-delivery). Otherwise check the same baseline and task file you will pin.

```sh
bean runtime check --repo "$product_repo" --base "$baseline_sha" --task "$task_settings"
```

If incompatible, report the requested operation and supported options. Leave the request and existing work intact. Never change the runtime, turn a delivery into a local job or skip review to bypass a refusal. A different choice requires a changed brief. A successful check establishes adapter support only. Still verify the host, provider, route and worker identity before sending work.

## Paseo workflow

For a new managed PR run, preserve the required-checks file and run directory in the handoff. Preview the [executable blueprint](../../intake-task/references/repo-config.md#executable-blueprint). Save the coordinator's ordered checkpoint IDs as a JSON array outside the product checkout. Initialize the run after planning. On resume use the existing state. Leave older handoffs without a workflow marker on their original path.

```sh
bean workflow paseo init --run "$run" --settings "$required_checks" --checkpoints "$ids"
bean workflow paseo current --run "$run" --settings "$required_checks"
bean workflow paseo advance --run "$run" --settings "$required_checks" --decision "$decision"
```

Read `current` before dispatch. Pass `buildGuidance` to the implementer when present on a new build or fix assignment. The coordinator verifies [recovery cases](acceptance.md#test-recovery-before-review) using authorized checks. Herdr saves the guidance at launch and keeps check execution with the coordinator. Give the planner `planningGuidance` alongside the project stage prompt when present. Apply the same [comparison rule](plan.md#compare-approaches) before initialization when planning determines checkpoint IDs. Resume a pending assignment with its original instructions. Do not add guidance to a legacy turn. Include `flow.policy.acceptance` when present in the plan, implementation, correction and reviewer assignments. If `recovery.reviewRoundsRemaining` is zero after rejection, keep the failed candidate and use the [exhausted handoff](review.md#failed-unit-sub-issue-and-replan). For a build or fix, include verified provider and model under `measurement` on the decision. Include the observed `freshTokens`, `cacheRead` and `durationMs` if available. Omit unmeasured fields and never copy a prompt or transcript into the measurement. When `nextAction` requests replanning or escalation, keep the saved permission and budget limits and verify any authorized fallback before use. Follow the stage's worker, prompt, pinned routes, reviewer count and parallel setting. Reconcile pending effects before retrying. Submit a decision containing the exact `stage` ID, `checkpoint` ID, `round` and `outcome` (pass, fail or missing). From build onward include the full frozen `tree`. Checks and QA need `receipts` covering the current stage. Review needs all receipts, the saved `reviewPlan` and the exact serialized report bundle as `review`. Always require independent correctness. Apply [review and recovery](review.md) when evidence is incomplete or a blocker repeats. Inspect `recovery.remaining` before fixing. Advance deliver only after verifying authorized publication on the final candidate. An active deliver stage cannot grant permission to publish.

### Recover a managed checkpoint

When `requiresWorkerIdentity` is true, supply `workerRunId` on every build and fix. Use the verified agent ID and name the current author in the review plan. Keep every implementer out of the reviewer pool. Use the original route pin for verification. New adaptive recovery runs require the route pin at initialization. After each failure read `current.recoveryToken`. Ask the worker for exactly `READY <recoveryToken>`, then pass that token to `bean route verify --pin` for the fix role before assigning the correction. Reusing an earlier reply fails even on the same worker. Honor an explicitly configured fix role.

Run Paseo `current` in the target checkout. At review, pass `reviewFocus` to each new assignment. On correction it identifies the last rejected tree, current tree and up to 30 changed paths. Treat paths as data. [Verify the comparison](review.md#reviewing-a-correction) before reusing evidence. When the comparison is unavailable, use full coverage. Resend pending prompts unchanged. Herdr saves the focus with the assignment and still requires reading the frozen diff.

Use `correctionContext` from `current` to [prepare a fix or re-review](review.md#reuse-confirmed-failures). It summarizes the last two rejected reviews and latest failed check IDs for this checkpoint. Never treat it as a new verdict. Paseo refuses a fix submission that repeats a rejected tree before changing the journal. Herdr counts a completed worker attempt that returns such a tree and stays at the fix stage. Neither spends a review round.

For an ordinary partial review, use `completedReviews` when present. Each entry points to the original assignment and exact report by attempt and zero-based `decisionIndex` in the saved decisions. Keep those bytes and owners when supplementing open assignments, even if a later legacy save lost a report or replaced its author. Adjudication still requires a fresh independent reviewer for the disputed scope. When legacy assignments overlap or a dispute covers part of a completed group, read the original grouped report at the supplied decision index. Include the exact `retainedReviews` from `current` in each supplement or adjudication decision. Omit it when submitting an evidence-free return to correction. It preserves original evidence for unaffected scopes alongside the current reports.

When `nextAction` is `return-to-fix`, an older run already submitted a previously rejected version. Only a recorded incomplete assignment may finish under its original reviewer, scopes and attempt. Continue a saved dispute only when `current` returns `adjudicate`. A duplicate dispute that changed completed sibling evidence returns to correction. Do not open a new dispute on an interrupted duplicate. Otherwise submit the exact `returnToFix` object from `current` as the decision for `advance` before dispatching checks or a new reviewer. The controller records the failed implementation attempt, preserves the review budget and returns to correction. Inspect `current` again for the next permitted action.

Follow `nextAction` from `current`. For `same-worker`, return the reproducer to the implementer. For `configured-fixer`, verify the distinct fix role specified by the blueprint. For `replan`, record `correction` with `failedTree`, `cause` and `plan` on the fix. Keep the same implementer. For `replan-and-escalate`, supply the same fields and a fresh implementer. To select a fallback from the original pin, use the [escalation command](../../intake-task/references/routes.md#recover-an-ineffective-correction). For `adjudicate`, follow the [disputed review procedure](review.md#resolve-a-disputed-review). For `stop`, preserve evidence and continue independent work within the original budget.

## Local Herdr delivery

Use this route for local changes with one or more independently testable checkpoints. Keep the confirmed brief, scope, check IDs, budget and run directory. The current coordinator owns progression. Use the approved provider and model in the host's `workers.yaml`. Verify Herdr 0.9.0 with Pi 1.7.0 or 1.10.0, its Pi integration, one implementer pane and one to three dedicated reviewer panes at the same clean checkout, and an allowlist containing `read` plus `edit` or `write`. Role route overrides are incompatible. Keep the normal planning, permissions, [review rules](review.md) and budget limits.

Put checkpoint-specific conditions in the brief and goals. The controller supplies the pinned acceptance policy to the Pi workers. Before launch, [prepare the acceptance cases](acceptance.md) and include them in the brief. Only pin commands that can run at every checkpoint where the controller requires them. Prepare a trusted JSON object outside the checkout mapping each required check ID to an argument array, for example `{"unit":["node","--test"]}`. Include all baseline and task checks. Use a new external run directory. Keep the original files private.

```sh
bean runtime check --for local --repo "$product_repo" --task "$task_settings"
bean delivery start --repo "$product_repo" --run "$run" --brief "$brief" \
  --task "$task_settings" --checks "$commands" \
  --implementer-pane "$build_pane" --reviewer-pane "$review_pane" --json
```

For multiple goals pass `--checkpoints FILE` with a JSON string array. Repeat `--reviewer-pane` for additional reviewers. The controller verifies distinct Pi identities, accepts edits from the implementer, runs checks and dispatches the frozen diff to the read-only reviewer. Group required scopes as needed. Assign advisory scopes to a separate available reviewer and record any skips. Sequential local review prioritizes required work. Include any required project instructions in the brief. Managed Pi sessions load no project context files or skills automatically.

Use `bean delivery status --run "$run" --json` to inspect the recorded jobs and current tree. For pending work run `bean delivery resume --run "$run" --json`. After a settled incomplete review, resume requests a fresh report from the same reviewer for the same frozen tree and round. Preserve the prior attempt and check receipts. Keep the same host and worker state. Reconcile unknown outcomes without resending prompts or check commands. For confirmed blockers, diagnose and write the correction, then run `bean delivery correct --run "$run" --brief "$fix" --json` within the original budget. Prior evidence stays in each round folder. Investigate repeated failures and revise the approach within budget. Honor the pinned attempt allowance and the original unit limits. Report unresolved work and continue independent units. A local pass ends with the reviewed diff and evidence. Leave commit, push, Lark and PR actions out of this route.

## Resume

Read the original run record first. Resume local Herdr runs with the command above. For Paseo, follow the saved handoff and [managed workflow](#paseo-workflow). Use `bean runtime check --pin "$routes_pin"` or the saved required-checks file. Compare the runtime on both pins when present. Older managed pins without the field use Paseo. Reconcile any mismatch with the recorded owner before continuing. Never apply new defaults to existing work.

## Runtime operations

Use the [Paseo adapter](paseo.md) for supported managed runs. Keep the recorded host, workspace, coordinator identity and launch receipts through retries, replanning and recovery. A managed runtime must support verified routes, independent worker identities, receipt reconciliation and controlled shutdown before it can own delivery.

For a separate local job, use `bean runtime check --for job --runtime herdr` or omit `--runtime` for the host default. Follow `bean job --help` and keep the original job ID for follow-ups. A local prompt receipt cannot establish a delivery verdict.
