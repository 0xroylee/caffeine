<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-hero-dark.svg">
  <img src="brand/social/readme-hero.svg" alt="coffee bean. Requests in. Reviewed pull requests out." width="100%">
</picture>

Coffee Bean is an agent factory for Claude Code and Codex. You describe a change in your coding assistant, Lark or a GitHub issue. Bean asks only the questions you need to answer, then plans, builds, tests and reviews the change, and sends you the pull request.

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean/main/install.sh | sh
```

## What you get

| | |
| --- | --- |
| <img src="brand/mascot/poses/automation.svg" width="96" alt=""> | **Automation.** One request goes to one reviewed PR. Start it from Claude Code, Codex, a GitHub issue or a Lark group. A coordinator plans and delegates, workers build and test, and an independent reviewer checks the result before anything is published. |
| <img src="brand/mascot/poses/blueprint.svg" width="96" alt=""> | **Blueprint.** Paseo and Herdr follow the same [executable blueprint](docs/executable-blueprints.md). Add a QA stage and preview it with `bean blueprint preview --repo .`. Run `bean board` to see each stage, who owns it and which workers are active. |
| <img src="brand/mascot/poses/benchmark.svg" width="96" alt=""> | **Benchmarking.** For skill authors. Compare two versions of a skill or workflow on the same cases. Behavior is scored first, then tokens and time. |

## Features

**Delivery**

- One confirmed brief becomes one reviewed PR. The coordinator plans, builds or delegates, runs your repo's checks and freezes the result for review.
- You can stop earlier: brief only (`intake-only`), design only, review only, or a reviewed local diff with no PR. [Delivery routes](automation/coffee-bean/README.md#start-a-task)
- For a visible change, the correctness reviewer checks a screenshot or recording of the exact candidate. [UI review](automation/coffee-bean/skills/deliver-task/references/review.md#visible-ui-captures)

- For a [local Herdr delivery](docs/runtime-adapter-plan.md#deliver-a-local-change-with-herdr), Pi implements the change in one pane and reviews it in separate read-only sessions. Coffee Bean runs the required checks and leaves the reviewed diff in your checkout.

**You stay in control**

- Nothing is built until you confirm the brief. You approve commit, push and PR creation once, up front. Merging stays with you unless your brief allows a merge after a passing review. Deploying stays with you.
- A review finding blocks delivery only when it shows evidence of a broken requirement, behavior or repository rule. P2 and P3 findings are advisory by default. [Review priorities](docs/delivery-handbook.md#read-review-priorities)
- The coordinator assigns one to three reviewers per checkpoint. Correctness and required checks always gate delivery. You can [configure required or advisory scopes](automation/coffee-bean/skills/intake-task/references/repo-config.md#review-scopes).
- When a fix fails again, the coordinator investigates the cause and continues within the approved budget. [What changed in checkpoint reviews](docs/updates.md#adaptive-checkpoint-reviews) · [Review decisions](automation/coffee-bean/skills/deliver-task/references/review.md#continue-the-checkpoint)
- Each unit of work has a token and time budget, with one automatic 50% token extension. [Budgets](automation/coffee-bean/skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)

**Recovery**

- If you confirm twice, or a launch or send reply goes missing, Bean resumes the original run. It doesn't start a second one. [Handoff checks](automation/coffee-bean/README.md#check-a-handoff)

**Lark**

- Mention Coffee Bean in a group and describe the task. The bot asks its questions in the thread, files the issue and posts the PR link there. The configured requester can attach PDFs, images, email and text files.
- Send `進度` for a thread's status, `工作清單` for the queue, and `日報` or `週報` for daily and weekly reports. The host can also post reports on a schedule. [Progress and reports](automation/coffee-bean/lark/README.md#check-progress-and-reports)

**Project knowledge**

- A feature map links each outcome in your product to its entry point and checks. Planners read it to see what a request touches, and a map worker keeps it in sync. [Set up a product project](#set-up-a-product-project)
- The bug FAQ records recurring symptoms with their cause and a prevention check. [bug-faq skill](skills/bug-faq/SKILL.md)
- Set required checks and optional review scopes in `.coffee-bean/factory.yaml`. Choose each role’s model and effort in its worker frontmatter. [Repo settings](automation/coffee-bean/skills/intake-task/references/repo-config.md)

<a id="default-delivery-path"></a>

## How it works

```mermaid
flowchart LR
    Request["Request<br>assistant, Lark or issue"] --> Intake["intake-task<br>asks, writes the brief"]
    Intake --> Confirm{"You confirm"}
    Confirm --> Coordinator["Coordinator<br>plans, builds or delegates"]
    Coordinator --> Checks["Your repo's checks"]
    Checks --> Required["Correctness and required scopes"]
    Checks -.-> Advisory["Advisory scopes"]
    Required --> Reviewer{"Checkpoint verdict"}
    Advisory -.-> Reviewer
    Reviewer -->|"next checkpoint"| Coordinator
    Reviewer -->|"blocker"| Coordinator
    Reviewer -->|"local Herdr pass"| Local["Reviewed local diff"]
    Reviewer -->|"integrated pass"| PR["Pull request"]
    PR --> Merge{"You merge, or Bean merges if your brief allows it"}
```

Intake runs in your assistant or in the Lark bot. It reads the code, asks about the decisions only you can make, and hands the confirmed brief over exactly once. For Lark and PR delivery the coordinator and its workers run as agents on a [Paseo](https://paseo.sh) host. Independent reviewers inspect the same frozen version in parallel. The coordinator combines their findings into one decision. The coordinator's model depends on the task. [Coordinator selection](automation/coffee-bean/skills/intake-task/references/handoff.md#choose-the-coordinator)

[How Coffee Bean works](docs/architecture.md) explains each layer and what Bean leaves to Claude Code, Codex, Pi, Paseo and Herdr. The [delivery handbook](docs/delivery-handbook.md#from-request-to-pr) has the full flow with every route, plus how to check progress and resume a run.

## Components

| Component | Where | What it does |
| --- | --- | --- |
| Intake | [`intake-task`](automation/coffee-bean/skills/intake-task/SKILL.md) | Turns a request or issue into a confirmed brief and hands it off once |
| Delivery workflow | [`deliver-task`](automation/coffee-bean/skills/deliver-task/SKILL.md) | Coordinator instructions for plan, build, test, review and PR |
| Lark listener | [`automation/coffee-bean/src/lark`](automation/coffee-bean/lark/README.md) | Thread interviews, issue filing, progress and reports |
| Board | `bean board` | Terminal view of the blueprint, threads, agents, local jobs and checkpoint progress |
| Local jobs | `bean job` | Runs a job on Paseo or in a dedicated [Herdr](https://herdr.dev) session, one backend per job. [Design](docs/runtime-adapter-plan.md) |
| `bean` CLI | [`scripts/bean`](scripts/bean) | Install, update, board, checkpoint, runtime, delivery, job and where |
| Supporting skills | [`skills/`](skills) | Feature maps, automation design, PR labels, bug FAQ, skill authoring and review, repo instructions |
| Map worker | [Claude](agents/claude/feature-map-sync.md) · [Codex](agents/codex/feature-map-sync.toml) | Reviews or syncs a product feature map |

## Works with

| | Supported | Planned |
| --- | --- | --- |
| **Coding assistants** | Claude Code, Codex | |
| **Models** | Claude, Codex, Pi (`openai-codex`), and DeepSeek and GLM via OpenCode. OpenCode route verification is tested on fixtures only. | |
| **Start work from** | Claude Code, Codex, GitHub issues, Lark | Slack, Linear |
| **Publish to** | GitHub pull requests | |
| **Install** | One `curl` command, or `git clone` | `npx coffee-bean` |

## Your first pull request in three steps

<a id="on-demand-invocation"></a>

**Before you start:** you need Git, Node.js 24 or later with npm, and a signed-in Claude Code or Codex. To get PRs delivered, you also need a [Paseo](https://paseo.sh) host with your assistant and GitHub signed in.

**1. Install.** Paste the command above into a terminal. It downloads Coffee Bean to `~/.coffee-bean` and gives both assistants the skills. It also adds the `bean` command.

**2. Ask.** Open Claude Code or Codex in the project you want to change and describe the change.

```text
/intake-task Add a "Cancel order" button that refunds orders cancelled before shipment.
```

In Codex, type `$intake-task` instead of `/intake-task`. You can also paste a GitHub issue URL in place of the description.

**3. Confirm.** Bean checks the code, asks about the decisions only you can make, and shows a brief. When the brief is right, reply:

```text
I confirm this brief. Implement it, run the checks and get an independent review. After it passes, open the PR and send me its URL.
```

Bean replies with the PR link. Merging and deploying stay your call. Each needs its own approval, unless your brief also allows a merge after a passing review.

New to all this? The [delivery handbook](docs/delivery-handbook.md) walks a small issue through to its first PR. To start from Lark instead, [set up the listener](automation/coffee-bean/lark/README.md#install-the-listener).

## Everyday commands

For a confirmed brief, use `/deliver-task` in Claude Code, `$deliver-task` in Codex or `/skill:deliver-task` in Pi. [`run-paseo-workflow`](automation/coffee-bean/skills/run-paseo-workflow/SKILL.md) remains an alias for existing commands and saved handoffs. Resume with the same run record.

| Command | What it does |
| --- | --- |
| `bean update` | Updates a Git checkout, builds its Node commands and links new skills. Run it from any folder. |
| `bean board` | Opens the delivery blueprint in the terminal. Needs Node.js 24 or later. [More](automation/coffee-bean/lark/README.md#open-the-terminal-board) |
| `bean board --run <run-directory>` | See passed checkpoints, review rounds, blockers, token usage and any decision you owe. Add `--snapshot` for plain text. Works without Lark. |
| `bean checkpoint show --run <run-directory>` | Read the latest saved JSON. The coordinator [saves a revision](automation/coffee-bean/skills/deliver-task/references/checkpoints.md) when progress changes. |
| `bean runtime check --repo .` | Check the committed delivery runtime before dispatch. Use `bean runtime check --for job --runtime herdr` to check local Pi job settings. [Compatibility and precedence](docs/runtime-adapter-plan.md#check-runtime-compatibility) |
| `bean blueprint preview --repo .` | Validate and inspect the effective [workflow and policy](docs/executable-blueprints.md) without starting a worker. |
| `bean workflow paseo` | Initialize, inspect or advance a managed Paseo workflow using verified evidence. |
| `bean delivery` | Start, resume, inspect or correct a [local Herdr delivery](docs/runtime-adapter-plan.md#deliver-a-local-change-with-herdr). |
| `bean job` | Starts and continues a local job through Paseo or a dedicated Herdr session. The board's Workers page shows each job's backend, receipt and actions. [More](docs/runtime-adapter-plan.md#run-local-jobs) |
| `bean bench init` / `bean bench check` | Add starter scorers or validate scorer and benchmark files. [More](automation/coffee-bean/skills/intake-task/references/repo-config.md#scorers-and-benchmarks) |
| `bean bench harvest --pr N` | Copy a merged pull request's issue brief into a draft benchmark task. [More](#harvest-a-benchmark-task) |
| `bean route ls` | Shows each role's effective route (provider, model, effort) and where each field came from. Add `--check` to check the routes against local Paseo. [More](automation/coffee-bean/skills/intake-task/references/routes.md) |
| `bean route pick` | Selects an available pinned worker route and records fallback and approval decisions. [More](automation/coffee-bean/skills/intake-task/references/routes.md#fallback-and-selection) |
| `bean where` | Prints where Coffee Bean is installed. |
| `/intake-task` or `$intake-task` | Turns a request or issue into a confirmed brief, then delivers it. |

### Harvest a benchmark task

Use `bean bench harvest --pr N [--suite slug] [--issue M] [--slug task-slug] [--prompt-file FILE] [--criteria-file FILE] [--repo DIR]` after `bean bench init`. Harvest reads GitHub and writes a draft under `.coffee-bean/benchmarks/`; read the task before committing it. When a PR closes several issues, select the task issue with `--issue`.

Harvest never overwrites an existing task. In an existing suite, write each `tasks` entry on its own line.

The brief's success criteria section can be headed `How will we know it worked`, `How we'll know it worked`, `Acceptance`, or `Acceptance criteria`. Harvest omits those criteria and delivery-only sections from the prompt. The delivery-only headings are `Checks for the PR`, `Checks for the pull request`, `Routes`, `Coordinator`, `Delivery`, `Authorization`, `Pointers`, and `Left to the planner`. Headings can be Markdown headings or bold labels. Use the file options to supply either field directly.

<a id="install-on-a-paseo-host"></a>

<details>
<summary><b>Install options and troubleshooting</b></summary>

- **Only one assistant:** `curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean/main/install.sh | sh -s -- codex`, or use `claude` in place of `codex`. Use the same name when updating: `bean update codex`.
- **Install somewhere else:** set `COFFEE_BEAN_HOME=/path/to/folder` before `sh`.
- **Install from a release:** download `coffee-bean-node.tar.gz` from [Releases](https://github.com/0xroylee/coffee-bean/releases), extract it into a permanent directory, and run `./install` in that directory. The prebuilt commands run with Node.js 24 or later. To upgrade, put the new archive at the same installation path and run `./install` again.
- **From a clone:** `git clone https://github.com/0xroylee/coffee-bean.git && cd coffee-bean && ./install`. Keep the folder in place, because the skills link back to it.
- **`bean: command not found`:** run `export PATH="$HOME/.local/bin:$PATH"` and add that line to your shell profile (`~/.zshrc` or `~/.bashrc`).
- **"Conflict, existing entry preserved":** you already have a skill or worker with the same name. Run `bean update all --backup-existing` to back up yours and use Coffee Bean's.
- **Still have `skill-mono`:** it points to `bean`. Run `skill-mono update` once to install `bean`.

</details>

## What has been tested

Supervised live runs went from [issue #17 to PR #21](https://github.com/0xroylee/coffee-bean/pull/21) and from a Lark request to [PR #41](https://github.com/0xroylee/coffee-bean/pull/41), with one host recovery. Separate live tests recovered the original run after a lost reply. A fully unattended issue-to-PR run hasn't been verified yet. [Test record](automation/coffee-bean/README.md#what-has-been-tested)

<a id="set-up-a-product-project"></a>

## Set up a product project

For a product feature map, paste the [project setup prompt](docs/install-workdesk.md) into your assistant from the product checkout. It runs the [setup script](scripts/setup-project.mjs), checks the resulting map and offers to create or enhance `AGENTS.md`.

## Build on Coffee Bean

<a id="create-or-improve-a-skill"></a>

- **Create or improve a skill.** `/author-skill Improve intake-task so a status question stays in chat.` [Authoring guide](skills/author-skill/SKILL.md)

<a id="review-a-skill"></a>

- **Review a skill.** `/review-skill Review skills/intake-task for how it handles dependent questions.` [Review guide](skills/review-skill/SKILL.md)

<a id="label-a-pull-request"></a>

- **Label a pull request.** `/label-pr-by-area Label <PR URL> by affected modules and features`. Say "suggest labels" for a read-only preview. [Labeling guide](skills/label-pr-by-area/SKILL.md)

<a id="try-a-workflow-comparison"></a>

- **Benchmark two versions of a skill.** [Comparison prompts](CONTRIBUTING.md#benchmark-two-versions-of-a-skill) · [Planning benchmark examples](examples/benchmarks/planning/README.md)

Building from source and publishing a release are in [CONTRIBUTING](CONTRIBUTING.md). For every skill, entry point and check, see the [feature map](docs/feature-map.md). Bean's look, logo and colours are in the [brand kit](brand/README.md).
