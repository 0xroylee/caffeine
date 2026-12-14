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

## Local Herdr delivery

Use this route for one independently testable local change. Keep the confirmed brief, scope, check IDs, budget and run directory. The current coordinator owns progression. Use the approved provider and model in the host's `workers.yaml`. Verify Herdr 0.9.0 with Pi 1.7.0 or 1.10.0, its Pi integration, two dedicated empty panes at the same clean checkout, and an allowlist containing `read` plus `edit` or `write`. Role route overrides are incompatible. Keep the normal planning, permissions, [review rules](review.md) and budget limits.

Prepare a trusted JSON object outside the checkout mapping each required check ID to an argument array, for example `{"unit":["node","--test"]}`. Include all baseline and task checks. Use a new external run directory. Keep the original files private.

```sh
bean runtime check --for local --repo "$product_repo" --task "$task_settings"
bean delivery start --repo "$product_repo" --run "$run" --brief "$brief" \
  --task "$task_settings" --checks "$commands" \
  --implementer-pane "$build_pane" --reviewer-pane "$review_pane" --json
```

The controller verifies two Pi identities, accepts edits from the implementer, runs checks and dispatches the frozen diff to the read-only reviewer. One reviewer covers correctness and all required scopes. The plan records skipped advisory scopes. Include any required project instructions in the brief. Managed Pi sessions load no project context files or skills automatically.

Use `bean delivery status --run "$run" --json` to inspect the recorded jobs and current tree. For pending work run `bean delivery resume --run "$run" --json`. After a settled incomplete review, resume requests a fresh report from the same reviewer for the same frozen tree and round. Preserve the prior attempt and check receipts. Keep the same host and worker state. Reconcile unknown outcomes without resending prompts or check commands. For confirmed blockers, diagnose and write the correction, then run `bean delivery correct --run "$run" --brief "$fix" --json` within the original budget. Prior evidence stays in each round folder. Stop at three rounds or earlier budget exhaustion. Report unresolved work and continue independent units. A local pass ends with the reviewed diff and evidence. Leave commit, push, Lark and PR actions out of this route.

## Resume

Read the original run record first. Resume local Herdr runs with the command above. For Paseo, follow the saved handoff. Use `bean runtime check --pin "$routes_pin"` or the saved required-checks file. Compare the runtime on both pins when present. Older managed pins without the field use Paseo. Reconcile any mismatch with the recorded owner before continuing. Never apply new defaults to existing work.

## Runtime operations

Use the [Paseo adapter](paseo.md) for supported managed runs. Keep the recorded host, workspace, coordinator identity and launch receipts through retries, replanning and recovery. A managed runtime must support verified routes, independent worker identities, receipt reconciliation and controlled shutdown before it can own delivery.

For a separate local job, use `bean runtime check --for job --runtime herdr` or omit `--runtime` for the host default. Follow `bean job --help` and keep the original job ID for follow-ups. A local prompt receipt cannot establish a delivery verdict.
