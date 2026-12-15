# Deliver your first change with Coffee Bean Factory

Start with a small GitHub issue. In this walkthrough, you will fix a broken installation link, verify the result, and read the independent review on the pull request (PR).

[Set up a Paseo host](#set-up-a-paseo-host) · [Try a small issue](#try-a-small-issue) · [Check progress](#check-progress) · [Detailed workflow](#from-request-to-pr)

## Set up a Paseo host

A host is the computer that runs your coding agents. You can use your own computer. This walkthrough uses one machine and one user account for Coffee Bean Factory, Paseo, the agents, and GitHub. Keep the host running during delivery.

### Prepare the project and GitHub access

1. Follow the [Coffee Bean Factory quick start](../README.md#quick-start) on the host. Check that `bean where` prints the installation path.
2. Install the [GitHub CLI](https://cli.github.com/) and open a terminal in the Git checkout you want to change.
3. Run `gh auth status`. If you're signed out, run [`gh auth login`](https://cli.github.com/manual/gh_auth_login). Choose your GitHub host and follow the prompts. For HTTPS, accept the option to authenticate Git. For SSH, use a key with access to the repository.
4. Check the repository and account before you give Bean a task.

```sh
git rev-parse --show-toplevel
gh repo view --json nameWithOwner,viewerPermission
```

Expect the project path and the correct GitHub owner and name. For this walkthrough, use an account with `WRITE`, `MAINTAIN`, or `ADMIN` access. It needs to read the issue, push a task branch, and open a PR. If you ask Bean to file an issue, the account also needs permission to create issues. Repository rules can still restrict writes.

### Sign in to the coding agents

The assistant where you type a request can differ from the agents that deliver it. For the [default routes](../README.md#supported-runtimes-and-models), set up all three tools on the host. Open each tool separately. Send a short question to check that it responds, then exit before starting the next tool. These checks can use your plan allowance.

| Role | Install and open | Sign in |
| --- | --- | --- |
| Coordinator | Install [Claude Code](https://code.claude.com/docs/en/quickstart) and run `claude`. | Follow the sign-in prompt or use `/login` with an account that can use the selected Claude models. |
| Builder | Install [Codex](https://developers.openai.com/codex/cli/) and run `codex`. | Choose **Sign in with ChatGPT** with an account that has Codex access. |
| Reviewer | Install [Pi](https://pi.dev/) and run `pi`. | In Pi, run `/login openai-codex` and sign in with your ChatGPT account. Use `/model` to check for the selected review model. |

### Start Paseo

Paseo runs a background process called a daemon. If `paseo daemon status` already reports a running daemon, continue to [check the delivery routes](#check-the-delivery-routes).

Run these commands on the host. Skip the first line if you already installed the [Paseo CLI](https://paseo.sh/docs).

```sh
npm install -g @getpaseo/cli
paseo daemon start
paseo daemon status
```

Expect a running local daemon. If startup fails, check the [Paseo troubleshooting guide](https://paseo.sh/docs/troubleshooting) before continuing.

### Check the delivery routes

From the project checkout, run these checks in order.

```sh
bean runtime check --repo .
bean route ls --repo . --check
```

1. Look for `paseo supports managed delivery.` The runtime check reads the settings committed at `HEAD`. It checks whether Bean supports the operation without contacting Paseo. If your project selects Herdr, agree on Paseo for the PR or [deliver locally](runtime-adapter-plan.md#deliver-a-local-change-with-herdr).
2. Look for `"status":"ok"` on each role you plan to use. The route check queries the local daemon for providers, models, and supported reasoning effort. It lists optional roles too. Exit code 3 means at least one row failed. An available model can still fail at launch because of account access or usage limits.

If a role fails, use its `provider` value in these [Paseo CLI commands](https://paseo.sh/docs/cli). This example checks the reviewer.

```sh
paseo provider diagnostic pi
paseo provider models pi --thinking
```

- **`provider-unavailable`** — Check that the daemon can find the agent executable and that you signed in on the host.
- **`model-not-in-catalog`** — Compare the requested model ID with the provider's model list.
- **`effort-unsupported`** — Check the effort levels listed for that model.

If a required role is unavailable, restore access or [choose an available route](../automation/coffee-bean/skills/intake-task/references/routes.md) and repeat the checks. Neither check starts a worker or tests GitHub write access.

## Try a small issue

**Start in the product repository.** On your [configured Paseo host](#set-up-a-paseo-host), open Codex or Claude Code in the repository that needs the fix. Choose an existing issue and adapt the example paths and link label to your project.

**Describe the change in chat.** Replace `<issue URL>` with the issue link. In Claude Code, replace `$intake-task` with `/intake-task`.

```text
$intake-task Help me with <issue URL>. The Installation link in README.md goes to the old page. Point it to docs/install.md so a new teammate reaches the setup guide. Keep the link label. Verify that the new path resolves from README.md. Show me the brief before starting.
```

**Check the brief before confirming.** Look for the correct repository and issue, the intended link target and label, a check that resolves the new path, and the permissions you want to grant. If the plan depends on an open decision, answer in the same chat. If you want a PR, send this confirmation when the brief is right.

```text
I confirm this brief. Implement it, run the checks, and get an independent review. After it passes, commit and push to the task branch, open the PR, and send me the verified URL.
```

For a reviewed change that stays local, say “I confirm this brief. Implement, test, and review locally. Deliver the reviewed diff.” To stop at the brief, include `intake-only` in the first message. To get a plan or review an existing candidate, ask for **design only** or **review only**. [Delivery routes](../automation/coffee-bean/skills/deliver-task/SKILL.md#route-the-request)

If two outcomes would make sense to the user, a concrete example helps settle the choice. For example, when stock is 5 and a file says 3, should import leave 3 or 8? Once the outcome is clear, the coordinator can test a technical uncertainty locally. The builder and reviewer use the same example on the delivered change. A known link fix can go straight to the destination and label check. [Pre-build examples](../automation/coffee-bean/skills/deliver-task/references/plan.md#test-a-decision-before-building)

**Read the result.** Expect a completion window when the implementation plan is accepted. The coordinator decides whether to do the work directly or bring in a worker. For a PR, independent review and the required checks must cover the version that gets published. Open the returned PR link and check the target branch, diff, review, and test results. [Plan and ETA](../automation/coffee-bean/skills/deliver-task/references/plan.md#delivery-eta) · [PR delivery](../automation/coffee-bean/skills/intake-task/references/review-to-pr.md)

**Know when a PR can merge.** You can authorize a merge after review in the brief. A separate exception allows a low-risk PR into `integration` without explicit merge approval when all [authorization conditions](../automation/coffee-bean/skills/deliver-task/references/safety-boundaries.md#1-authorization) hold. Deployment requires separate permission each time.

## Start from Lark

**To file and start in one step**, open a new thread as the configured requester. Mention the bot with your request, review the latest brief and, when offered, mention it again with `確認並開始` or `confirm and start`. The bot updates its progress reply with the reviewed PR link. To file first and decide later, use the separate commands below.

Mention Coffee Bean Factory in the configured group. For an existing issue, send `釐清 #123` with the real issue number. For a new issue, describe the requested outcome and answer the bot in its thread. Team members can send `確認需求` to save a brief on the Board. The configured requester can send `確認，只建 Issue` to file their own new issue. When the bot invites the requester to start delivery, mention Coffee Bean Factory and send `開始實作` in the same thread. The PR link or the reason delivery stopped appears there. For an existing issue, respond to the bot’s latest brief before starting delivery. [Lark setup and delivery](../automation/coffee-bean/lark/README.md#take-the-issue-to-a-reviewable-pr)

**Example: request a reviewed PR.** In a Lark group configured for `0xroylee/coffee-bean-factory` with [delivery enabled](../automation/coffee-bean/lark/README.md#take-the-issue-to-a-reviewable-pr), the configured requester sends a new group message:

```text
@Coffee Bean Factory In README.md, under Advanced documentation, add a Planning trial link to docs/planning-trial.md. Keep the existing links.
```

If the bot asks what result counts as done, mention it in the thread and reply: `@Coffee Bean Factory The Advanced documentation list links to docs/planning-trial.md, and the link opens that page.` When the latest brief looks right and offers `確認並開始` or `confirm and start`, mention the bot in the same thread and send either command. This one reply files the GitHub issue and starts delivery; no separate `開始實作` is needed.

**Find the result in the same thread.** After independent review passes on the published version, the final progress reply contains `實作與驗證已完成，PR 已準備好供審查：<PR URL>`. Delivery stops at the open PR; merge or deployment requires separate authorization.

## Check progress

- To explore the blueprint, run `bean board` after installation. On the Lark listener host, open a second terminal and run `bun --env-file="$HOME/.config/coffee-bean/lark.env" run board` from `automation/coffee-bean`. Press `2` to select your thread, `1` for the flow, `3` for its history or `4` to see which agents worked on it. [Terminal board](../automation/coffee-bean/lark/README.md#open-the-terminal-board)
- In chat, say “Check the status of the same issue and continue the existing run.” In Lark, mention Coffee Bean Factory and send `進度` or `進度 #123`. If you see `pending`, check the original run before starting another. [Progress in Lark](../automation/coffee-bean/lark/README.md#check-progress-and-reports)
- Run records live under `~/.local/state/paseo-plan-build-review/` on the Paseo host. To trace a worker, run `paseo agent logs <agent-id>`. [Launch and verification guide](../automation/coffee-bean/skills/deliver-task/references/launch-gate.md)
- The coordinator continues ready work under your confirmed brief. Expect a question when delivery depends on a decision from you or needs additional permission. A verified PR link completes a request to open a PR. [Continue the confirmed work](../automation/coffee-bean/skills/deliver-task/references/kickoff.md#consume-the-confirmed-intake) · [PR completion](../automation/coffee-bean/skills/intake-task/references/review-to-pr.md)
- All parallel reviews of one checkpoint count as one round. The coordinator investigates blockers in depth from round three and continues within budget unless you set [a checkpoint review limit](executable-blueprints.md#policy). Set `workflowPolicy.recovery.maxReviewRounds` to bound retries independently of failed builds. An exhausted checkpoint keeps its evidence and cannot publish. Missing required evidence keeps the same round on the same freeze. The coordinator diagnoses recurring failures and implements revised fixes within the original scope and budget. [Review decisions](../automation/coffee-bean/skills/deliver-task/references/review.md#decide-and-act)
- The coordinator records a token and time budget for each unit. It applies one eligible token extension of 50% automatically and reports where work stopped if the limit is reached. [Budget conditions](../automation/coffee-bean/skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)

## From request to PR

This diagram follows a Paseo delivery. A checkpoint is a point where Bean checks a piece of work before continuing. To freeze a version, Bean records exactly which files the reviewer will see.

```mermaid
flowchart TD
    Chat["Codex or Claude Code"] --> Brief["Intake finds the issue and writes the brief"]
    Lark["Lark thread"] --> Brief
    Brief --> Confirm{"Which result did you confirm?"}
    Confirm -->|"Brief only"| IntakeDone["Return the confirmed brief"]
    Confirm -->|"Design, review, or implementation"| Run["Start or resume one Paseo run for the brief"]
    Run -->|"Review only"| Freeze["Freeze the version under review"]
    Run -->|"Design or implementation"| Plan["Claude checks scope, prerequisites, and acceptance criteria"]
    Plan -->|"Design only"| DesignDone["Return the plan and acceptance scenarios"]
    Plan -->|"Implementation"| Build["Give an ETA. Coordinator builds or delegates."]
    Build --> Checks["Run the agreed checks and collect required evidence"]
    Checks -->|"Verification only and checks pass"| Local["Return the local diff and evidence"]
    Checks -->|"Review required and checks pass"| Freeze
    Checks -->|"Failure that needs a fix"| Fix["Correct the failure and rerun checks"]
    Capture["Codex Capture records a screenshot or video"] -.->|"When visual evidence is needed"| Checks
    Freeze --> Review{"Required reviews and checks pass?"}
    Review -->|"Next checkpoint"| Build
    Review -->|"Pass and PR authorized"| PR["Commit and push the task branch. Return the verified PR link."]
    Review -->|"Pass and local delivery"| Local
    Review -->|"Review-only verdict"| Verdict["Return findings and verdict"]
    Review -->|"Confirmed blocker within budget"| Fix
    Review -->|"Evidence missing"| Hold["Hold delivery and collect evidence for the same version"]
    Hold --> Review
    Fix -->|"Corrected version"| Checks
    Fix -->|"Same rule fails again"| Replan["Test the cause and revise the approach"]
    Replan -->|"Within scope and budget"| Fix
    Review -->|"Budget exhausted"| Stop["Save evidence and report unresolved work"]
```

## What gets tested

For a consequential design choice, [compare two approaches](../automation/coffee-bean/skills/deliver-task/references/plan.md#compare-approaches) on the same examples. For a known fix, use its direct check. Before a file change, the coordinator [tests relevant failures](../automation/coffee-bean/skills/deliver-task/references/acceptance.md#test-filesystem-effects) such as a missing parent or a denied write. A confirmed failure becomes a regression example for later work on that behavior.

During development the implementer checks the changed behavior. At a checkpoint the coordinator verifies its acceptance cases and any affected earlier cases. Reviewers share those results on the same frozen version and investigate gaps independently. Before publication the coordinator verifies the complete required suite on the integrated version. A passing result can be reused on that version when its inputs and environment still match. Project-specific check requirements still apply.

For changes that cross components, test the user action through the relevant entry point. The [local checkpoint exercise](../examples/benchmarks/planning/README.md#exercise-checkpoint-delivery-locally) shows which parts of Coffee Bean Factory run locally and which external effects are simulated.

## Read review priorities

You can say “Require a reviewer to check retries for duplicate orders and make the architecture review advisory.” The coordinator combines your instructions with [project settings](../automation/coffee-bean/skills/intake-task/references/repo-config.md#review-scopes) and the risks in each checkpoint. A missing advisory report can be recorded without waiting. Evidence that suggests a mandatory violation goes to the correctness reviewer for verification.

A review finding has a priority from P0 to P3. Priority describes impact. Your project can define its own levels. The table shows typical impact.

| Priority | Typical impact | Example |
| --- | --- | --- |
| P0 | Critical. Data loss, a security exposure or an outage for every user. | A migration deletes saved orders. A commit exposes an API key. |
| P1 | Major. A core supported action fails or gives a wrong result, with no workaround. | Checkout charges the wrong amount. `install` exits with success but installs nothing. |
| P2 | Moderate. A limited defect, a gap in an agreed contract, or a worthwhile code improvement. | A CLI error omits a filename that the contract requires. A function name could be clearer. |
| P3 | Minor. Polish with no effect on behavior. | A typo in help text. A preferred comment style. |

**Priority does not decide what enters a correction. Evidence does.** A finding of any priority becomes a blocker only when it meets two conditions:

1. It cites an acceptance criterion, a supported behavior, or an explicit repository or ownership rule.
2. It shows expected versus observed behavior with a failing check, a matched capture or direct source proof.

A blocker gives the verdict `NEEDS_CHANGES`. Only blockers can enter a correction. Other findings are advisories. P2 and P3 findings are advisory by default, also on a changed line. [Blockers and advisories](../automation/coffee-bean/skills/deliver-task/references/review.md#assign-checkpoint-reviews) · [Correction assignment](../automation/coffee-bean/skills/deliver-task/references/implement.md#correction-assignment)

For example, a review reports two P2 findings on the same CLI error formatter.

| Finding | Rule and evidence | Decision |
| --- | --- | --- |
| `tool --config missing.yaml` prints `Error: file not found` without `missing.yaml`. | The agreed CLI error contract requires the filename. A check expects `missing.yaml` in the message and fails. | Blocker. It enters the correction. |
| Rename `fmtErr` to `formatCliError`. | No rule requires the rename. Behavior does not change. | Advisory. Record it once. It does not enter the correction. |

**When a candidate passes with only suggestions,** review ends on that candidate. Deliver the same frozen version unchanged. Record a worthwhile suggestion once in the run record or in one authorized follow-up issue. Do not apply it to the reviewed candidate, because any change needs a new freeze and uses a review round. If a required reviewer returns `NEEDS_CHANGES` but the report has only suggestions and the required checks pass, ask the same reviewer for one clarification on the same frozen version. If the conflict continues, hold publication and report the unresolved verdict. A suggestion becomes required work only when you adopt it as a scope change with its own acceptance criterion. [Review decisions](../automation/coffee-bean/skills/deliver-task/references/review.md#decide-and-act)
