# Herdr runtime

Local Pi jobs, reviewed local delivery and same-repository PR handoffs are available. The same [local delivery controller](runtime.md#local-delivery) runs headless turns on Herdr in dedicated panes. Only Paseo can host a coordinator today. Caffeine refuses managed handoff, `caffeine job start --role` and heartbeat registration on Herdr.

[Item 4](https://github.com/0xroylee/caffeine/blob/72426656f9e1a7fa0cdf1e5e4cb7ea245766d9f4/docs/runtime-neutral-plan.md#item-4-herdr-workers-as-herdr-agents) covers Herdr workers as agents. [Item 6](https://github.com/0xroylee/caffeine/blob/72426656f9e1a7fa0cdf1e5e4cb7ea245766d9f4/docs/runtime-neutral-plan.md#item-6-hand-off-to-a-coordinator-on-any-runtime) covers coordinator handoff.

## Setup

Use [host PR delivery](runtime.md#host-pr-delivery) for a same-repository PR. Forks use Paseo.

Use this route for local changes with one or more independently testable checkpoints. Keep the confirmed brief, scope, check IDs, budget and run directory. The current coordinator owns progression. Use the approved provider and model in the host's `workers.yaml`. Verify Herdr 0.9.0 with Pi 1.7.0 or 1.10.0, its Pi integration, one implementer pane and one to three dedicated reviewer panes at the same clean checkout, and an allowlist containing `read` plus `edit` or `write`. The host Pi profile path excludes conflicting role route overrides. Keep the normal planning, permissions, [review rules](review.md) and budget limits.

## Local delivery

Put checkpoint-specific conditions in the brief and goals. The controller supplies the pinned acceptance policy to the Pi workers. Before launch, [prepare the acceptance cases](acceptance.md) and include them in the brief. Only pin commands that can run at every checkpoint where the controller requires them. Prepare a trusted JSON object outside the checkout mapping each required check ID to an argument array, for example `{"unit":["node","--test"]}`. Include all baseline and task checks. Use a new external run directory. Keep the original files private.

```sh
caffeine runtime check --for local --repo "$product_repo" --task "$task_settings"
caffeine delivery start --repo "$product_repo" --run "$run" --brief "$brief" \
  --task "$task_settings" --checks "$commands" \
  --implementer-pane "$build_pane" --reviewer-pane "$review_pane" --json
```

For multiple goals pass `--checkpoints FILE` with a JSON string array. Repeat `--reviewer-pane` for additional reviewers. The controller verifies distinct Pi identities, accepts edits from the implementer, runs checks and dispatches the frozen diff to the read-only reviewer. Group required scopes as needed. Assign advisory scopes to a separate available reviewer and record any skips. Sequential local review prioritizes required work. Include any required project instructions in the brief. Managed Pi sessions load no project context files or skills automatically.

## Recovery

Use `caffeine delivery status --run "$run" --json` to inspect the recorded jobs and current tree. For pending work run `caffeine delivery resume --run "$run" --json`. After a settled incomplete review, resume requests a fresh report from the same reviewer for the same frozen tree and round. Preserve the prior attempt and check receipts. Keep the same host and worker state. Reconcile unknown outcomes without resending prompts or check commands. For confirmed blockers, diagnose and write the correction, then run `caffeine delivery correct --run "$run" --brief "$fix" --json` within the original budget. Prior evidence stays in each round folder. Investigate repeated failures and revise the approach within budget. Honor the pinned attempt allowance and the original unit limits. Report unresolved work and continue independent units. A local pass ends with the reviewed diff and evidence. Leave commit, push, Lark and PR actions out of this route.
