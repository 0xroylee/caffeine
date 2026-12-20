# Caffeine

Caffeine coordinates implementation, checks and independent review on Paseo, Herdr or Orca. You can keep a reviewed local change or authorize a pull request (PR). [Components and terms](../../README.md#components-and-terms)

| I want to… | Start here |
| --- | --- |
| Install Caffeine | [Install the skills for Codex and Claude Code](../../README.md#install-on-a-paseo-host) |
| Use it | [Start in Codex or Claude Code](#from-codex-or-claude-code) or [use the optional Lark plugin](#from-lark) |
| Run the optional Lark listener | [Start it in a terminal](../../runtime/lark/README.md#connect-your-group) or [run it at login on macOS](../../runtime/lark/README.md#run-at-login-on-macos) |
| Develop Caffeine | [Build and test from source](../../CONTRIBUTING.md#build-from-source) or [change a CLI command](AGENTS.md) |

## Start a task

### From Codex or Claude Code

1. [Install the skills](../../README.md#install-on-a-paseo-host) once. Open Codex in the repo you want to change.
2. Paste the prompt below and replace `<issue URL>` with your GitHub issue link. In Claude Code, use `/intake-task`.

   ```text
   $intake-task Help me with <issue URL>. Tell me what you’ll change and how you’ll test it.
   ```

3. Check the proposed change and tests. If they look right, reply **“Go ahead. Make the change, test it, get it reviewed, and open a PR.”** Caffeine sends you the PR link when it’s ready.

If the reply gets lost, stay in the same chat and say **“Check the status of the same issue and continue the existing run.”** If you see `pending`, Caffeine hasn’t confirmed delivery yet.

**Settings are optional.** Use the defaults to start. To set checks or models for your repo, see the [settings example](../../skills/intake-task/references/repo-config.md).

### From Lark

[Install the optional Lark plugin](../../runtime/lark/README.md#install-the-listener) for group intake and reports. Delivery from a thread follows the [shared host selection](../../docs/plugins.md#select-the-delivery-host).

1. In a new group message, select your Caffeine bot from the **@** menu and describe the task. With the [intake interview](../../runtime/lark/README.md#configure-the-intake-interview) enabled, the bot asks about unresolved decisions and gives options. A clear task goes straight to a brief.
2. In its reply thread, mention the bot on each reply. Choose an option or answer in your own words. Team members can send **confirm brief** to save their brief on the Board. The configured requester can send **issue only** to receive a GitHub issue link for their own task.
3. If you want a PR, wait for the bot's invitation. From the same account, mention the bot and send **start delivery** in that thread. The bot posts the reviewed PR link there.

## How it works

Follow the [delivery handbook](../../docs/delivery-handbook.md) for the workflow diagram, a first-task walkthrough, and how to resume a run.

### What has been tested?

| Path | Coverage |
| --- | --- |
| Lark request to reviewed PR | In the Lark desktop app, repeating the filing confirmation returned the same [issue #40](https://github.com/0xroylee/caffeine/issues/40). The requester sent **start delivery**. After one host recovery, the original run posted the independently reviewed [PR #41](https://github.com/0xroylee/caffeine/pull/41) in the same thread. The [run report](https://github.com/0xroylee/caffeine/pull/36) records the interruption and recovery. |
| Issue to PR | A supervised live run went from [issue #17](https://github.com/0xroylee/caffeine/issues/17) to [PR #21](https://github.com/0xroylee/caffeine/pull/21). The PR contained the exact version the reviewer passed. The controller handled permissions, the commit, push and PR. |
| Lost reply | Separate live Paseo tests recovered the original run after a lost launch reply and confirmed the original assignment after a lost send reply. Concurrent confirmations and missing evidence also have [automated tests with a simulated dispatcher](../../tests/runtime/dispatch-once.test.ts). |
| Fix and review again | [PR #41's review record](https://github.com/0xroylee/caffeine/pull/41) shows that the first review found two problems. One correction fixed both and the second review passed. A live run that ends with a blocker in round 2 and opens a sub-issue remains unverified. |

The [benchmark](../../packages/core/src/bench/initial-delivery.ts) measures local handoff and retry time. The README records the [live and fixture evidence](../../README.md#supported-runtimes-and-models) for each portable route.

<details>
<summary>Issue forms and workflow steps</summary>

You can also ask Caffeine to file an issue from chat. To offer a form, copy [task.yml](../../issue-template/task.yml) into the product repo’s `.github/ISSUE_TEMPLATE/` directory. When editing this repo’s template, also update [its GitHub copy](../../.github/ISSUE_TEMPLATE/task.yml).

| Stage | Owner and handoff |
| --- | --- |
| Intake | [intake-task](../../skills/intake-task/SKILL.md) finds or files the issue. The host’s `grilling` skill or the interview steps in `intake-task` resolve open decisions. |
| Automation design | For automation requests, [design-automation-flow](../../skills/design-automation-flow/SKILL.md) identifies triggers, effects, failure recovery and acceptance scenarios during intake and planning. |
| Confirmation | The requester confirms the outcome, scope, route, acceptance check and permitted actions. Intake-only ends with the brief. |
| Delivery | [deliver-task](../../skills/deliver-task/SKILL.md#route-the-request) receives the confirmed brief once. Design returns a specification and dry-run scenarios. Review returns a verdict. For implementation, confirm commit, branch push and PR creation once. The coordinator [loops through independent review and opens the PR](../../skills/intake-task/references/review-to-pr.md), with [deeper investigation from round three](../../skills/deliver-task/references/review.md#continue-the-checkpoint). |

</details>

## Optional pstack skills

Browse [pstack on GitHub](https://github.com/cursor/plugins/tree/main/pstack) for the latest skills and playbooks. Caffeine’s stage instructions link to the [tested pstack revision](https://github.com/cursor/plugins/tree/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack). Follow the link for the decision at hand. Cursor users with pstack installed can open the corresponding skill or playbook. On a Codex, Claude or Pi host, read the file under the same `pstack/skills/` path in a checkout of that revision, or use the pinned source when network access is available. For `statechart`, the checkout also supplies its scripts. Use the existing project checks when an optional method or toolchain is unavailable.

## Configure a product repo

Commit an optional [`.caffeine/factory.yaml`](../../skills/intake-task/references/repo-config.md) in the product repo to set review scopes and required checks. Worker frontmatter sets role models and effort. Intake pins the effective settings at the confirmed baseline. Run the settings helper with Bun or Node.

## Check a handoff

| Input | Expected result |
| --- | --- |
| A new issue without requester confirmation | Intake can prepare the brief. Zero Paseo runs. |
| The requester confirms the design route | One design handoff for that repo, issue and scope revision. Zero builds or deployments. |
| The same confirmation arrives twice | The [managed handoff](../../skills/intake-task/references/handoff.md) returns the same coordinator ID to both deliveries. One caller owns the initial assignment. |
| The initial assignment reaches the coordinator but the send receipt is lost | Match the exact packet once in the recorded coordinator’s activity, as a user message or a completed agent message. Missing or ambiguous evidence leaves delivery pending. |
| A launch succeeds but its receipt is lost | Reconcile with the existing worker before dispatching again. |
| A staging-only price editor changes calculation, storage and display | Confirm rounding and unreadable-price handling. For example, edit, save and reopen one USD invoice. Rounding a total of 2.005 half up once gives 201 stored cents and a displayed $2.01. Resolve any mismatch before extending the editor. Then check the one-time migration of retained staging data, including an unreadable total shown as “Needs review” with the raw value removed. Rerun the original invoice check. |
| A typo changes only help text | Confirm the corrected wording and check the displayed text. |
| Make a CSV export 100× faster and simplify its writer | The [optimization plan](../../skills/deliver-task/references/module-optimization.md) fixes the workload and checks row order, duplicate rows and write failures. Review the measured speedup and code removed as separate results. |
| First review and required checks pass | Publish the authorized PR in round 1. |
| A confirmed implementation needs one correction, then passes | Check the regression on a deliberately faulty copy and on the corrected candidate. Accept the second review. Commit and push the reviewed tree, open one PR, and record its verified URL. |
| PR creation succeeds but the worker loses the response | Resume from publication and verify the existing PR and head SHA. |
| After a correction, a build check finds the same rule fails for another input | Test the failed assumption and implement a revised approach within the remaining budget. |
| The second review finds a new blocker | Correct it and run round three within budget. Investigate any remaining blocker and continue within budget unless the requester set a round cap. |
| The reviewer is interrupted or evidence is missing in round 2 | Keep the round for the same frozen tree. Hold publication until a current pass and all required checks. A changed tree uses the next round. |

Run `bun run bench` from the repository root to [benchmark managed delivery](../../packages/core/src/bench/initial-delivery.ts) with Node and Bun on the same local mock transport. The Node entry `node bench/initial-delivery.mjs` works from that directory too. The benchmark checks send counts and message IDs before reporting latency.

## Worker context

Edit `defaults` in the [skill allowlist](../../skills/intake-task/references/skill-policy.json) to change the skills a role reads on entry. `onDemand` lists the roles and task conditions for optional skills. `sources` maps skill IDs to files. Press `5` in the [terminal board](../../README.md#common-commands) to see the file and its current defaults. Intake reads `intake-task`, the coordinator reads `deliver-task`, and a map worker reads `create-product-feature-map`. Ordinary planner, builder, fixer and reviewer assignments start with zero additional skill bodies. For visual acceptance, the Codex session with access to the app uses the installed Capture plugin. Select a screenshot for a static result or a recording for motion. Pass the artifact to the reviewer. [Visual evidence and missing captures](../../skills/deliver-task/references/review.md#visible-ui-captures)

| Allowlisted source | Entries |
| --- | --- |
| This repo and its installed skills | `intake-task`, `deliver-task`, `create-product-feature-map`, `design-automation-flow`, `label-pr-by-area` (PR labeling), `bug-faq`, `author-skill` (skill creation or edits), `review-skill` (explicit skill review), `init-agents` (explicit setup) |
| Codex Capture plugin on the evidence host | `capture-screenshot`, `capture-demo-video`. When resolving files with `--from`, supply the installed Capture plugin’s `skills` directory. |
| [Matt Pocock’s skills](https://github.com/mattpocock/skills/tree/fe3b143d813e0d9f0b22531e4e4c5f239745d643/skills), trusted local copies or pinned upstream | `grilling`, `codebase-design` |
| [Cursor pstack](https://github.com/cursor/plugins/tree/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack), pinned checkout or remote file | `pstack-never-block-on-the-human`, `pstack-idempotency`, `pstack-prototype` (playbook), `pstack-statechart`, `pstack-blast-radius`, `pstack-benchmark-checklist` (explicit comparison) |

From the repository root, list every source and its exact file without loading any instructions:

```sh
node skills/intake-task/scripts/skill-scope.mjs --catalog
```

[Worker launch controls](../../skills/deliver-task/references/worker-context.md) explain how to load just the selected files and verify a hard host limit. The host may still advertise other installed skills.

### Scorers and benchmarks

Run `caffeine bench init` to add starter scorers and `caffeine bench check` to validate scorer and benchmark files. Both accept `--repo DIR`. Grades are report only; intake does not read these files. Run `caffeine score --pr 123 [--pr 456] [--scorer task-compliance] [--repo DIR] [--brief FILE] [--fresh]` to grade PRs, and `caffeine score report [--repo DIR] [--json]` to summarize saved scores. `--brief` accepts one PR; `--max-chars N` changes the limit for the rubric body, brief and diff. Scores are stored in `$XDG_STATE_HOME/caffeine/scores` (or `~/.local/state/caffeine/scores`). See [repository settings](../../skills/intake-task/references/repo-config.md#scorers-and-benchmarks).

Herdr and Orca accept a [confirmed PR handoff](../../docs/cli-reference.md#authorize-a-host-pr) for same-repository publication. The delivery bundle invokes the installed publisher separately.
