# Hand off a confirmed issue

Match the source repo, issue, confirmed scope revision and delivery route to the existing run record. If a coordinator is already recorded, resume it. Reconcile any older pending launch from its record before adopting the helper. Use the existing kickoff procedure for an unmanaged coordinator.

## Choose the coordinator

For a new run, choose once at intake, before detailed planning. Use the same rule for direct workflow invocation.

| Run length | Evidence in the request | Default coordinator |
| --- | --- | --- |
| Long | The requester wants to plan together, several milestones depend on earlier decisions, or an open design choice changes later work. Any one is sufficient. | Claude Opus 5.5 High (`claude-opus-5-5`) |
| Short | One bounded outcome with a known approach and a clear acceptance check. A long CI wait alone still qualifies. | Claude Sonnet 5.5 High (`claude-sonnet-5-5`) |

Honor an explicit short or long choice. Apply the [confirmed model and effort overrides](repo-config.md) independently. Intake-only stops at the brief. For a long run, confirm the planning objective and current permissions, then conduct the design discussion with the selected coordinator. Include important decisions, their reasons and the unresolved question from intake in the packet. Give the requester the coordinator's session or relay the discussion to that same agent. Record the agreed plan there. If design-only later gains build authorization, deliver it to that owner and record the new scope before dispatch.

## Set the limits

Propose the default for the chosen run length. Use a number the requester supplies as the requester's cap. See the [budget rules](../../deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts).

In the brief, label each limit as the requester's cap or intake's estimate. Do not write "stop and report" for intake's estimate. Make its exhaustion action conditional on the extension rule. Carry the labelled limits in the handoff packet.

## Hand off a host PR

For a confirmed same-repository PR on Paseo, Herdr or Orca, use the [host PR handoff format](../../../docs/cli-reference.md#authorize-a-host-pr). Record the confirmed issue and explicit commit, push and publication permissions. Register trusted checks for the checkout and keep the checks, handoff and run directory outside it. Pass `--pr-handoff FILE` to `caffeine blueprint run delivery`, a named delivery Blueprint, or `caffeine delivery start`. On Paseo use controller coordination and omit pane flags. On repeat requests use `caffeine delivery resume --run DIR` and keep the saved publication receipts. Use the coordinator route below for forks, existing coordinator runs and ready tickets on Paseo.

## Claim a managed coordinator

For a new managed GitHub handoff, [check runtime compatibility](../../deliver-task/references/runtime.md) and [record any selected alternatives](routes.md#select-an-alternative-before-pinning) in the task settings. Pin routes on the controller before the first dispatch, using the same repo, baseline and task settings as the repo settings pin. Keep the route pin in the persistent controller run directory beside `required-checks.json`.

```sh
node "$intake_skill/scripts/routes.mjs" pin --repo "$product_repo" --base "$baseline_sha" \
  --task "$task_settings" --out "$run_dir/routes.json"
```

On retry reuse that pin; pinning identical bytes is safe. Then invoke the generated `scripts/dispatch-once.mjs` helper with the confirmed run length and the pin. Include `--model` or `--effort` only when they match the pinned route. Both deliveries must use the same controller, persistent state directory and Paseo destination.

```sh
node "$intake_skill/scripts/dispatch-once.mjs" \
  --repo "$repo" --issue "$issue_number" --revision "$confirmed_revision" --route "$route" \
  --workspace "$workspace_id" --run-length "$run_length" --route-pin "$run_dir/routes.json"
```

Bun also runs this command. Older claims made before phase 2 without a route pin replay their original arguments unchanged. The claim identifies the initial launch. Read the run record for the current stage, owner and model after a promotion. The helper records an attempt before starting the coordinator preflight. Its default state directory is `$XDG_STATE_HOME/caffeine/handoffs` or `~/.local/state/caffeine/handoffs`. Use `--state` for another persistent directory outside the product checkout. Retain the claim, receipt and handoff records together. Pass `--host` when targeting a named Paseo destination.

- **`verify-and-handoff`** gives one caller ownership of the initial assignment. Record the returned `runId`, title and token. Follow the workflow launch gate to verify that agent's READY response, actual route and workspace. Then use the assignment command below to send the confirmed brief, confirmation, pinned settings and the `routes.json` path. Record the run ID on the issue when tracker writes are authorized.
- **`resume`** returns the same coordinator. Reconcile its recorded stage or activity. If an assignment is pinned, the helper also reports its delivery status. A repeated confirmation alone never warrants sending that assignment again.
- **Missing receipt.** The helper looks up the persisted attempt title, including archived agents, and recovers a unique match. If no match appears within the wait window, retry the same command with the same state. An ambiguous result or lookup failure needs reconciliation. Keep the claim even if its owner died before sending the launch.

## Send the initial assignment

After verifying READY, model, effort and workspace, repeat the same dispatch command with `--verified-run "$run_id" --assignment "$packet_file"`. Only the first caller to pin the packet can send it. Keep the controller state private. It now contains the exact assignment text.

- **`received` (exit 0)** means the recorded coordinator's activity contains one exact assignment. Save the returned `messageId`. For a user message it identifies the message. For a completed Paseo agent message it holds the call ID. Track completion through the coordinator's stage reports.
- **`pending` (exit 2)** means activity is unavailable, ambiguous or does not yet show the exact packet. Retry the original dispatch command or append `--check-delivery` for an explicit read-only check. Both reuse the pinned packet. A previously confirmed message ID remains available after activity rotates out of the last 100 events.
- **Error (exit 1)** includes a changed assignment or a mismatched run ID. Reconcile the recorded run. A legacy handoff may already have sent its assignment manually. Inspect that coordinator's recorded activity before taking further action.

Design and review end with their requested deliverables. For a confirmed PR route, give the coordinator the [reviewed PR guide](review-to-pr.md) and generated `scripts/open-reviewed-pr.mjs` helper, and continue through the verified PR URL.
