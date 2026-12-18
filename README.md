<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-hero-dark.svg">
  <img src="brand/social/readme-hero.svg" alt="Coffee Bean Factory. Requests in. Reviewed pull requests out." width="100%">
</picture>

Coffee Bean Factory uses your coding agents to turn a request into a tested, independently reviewed change. Keep the result in your checkout or authorize a GitHub pull request (PR).

[Quick start](#quick-start) · [Choose your setup](#choose-your-setup) · [How it works](#how-it-works) · [Components and terms](#components-and-terms) · [Supported runtimes and models](#supported-runtimes-and-models) · [FAQ](#faq) · [Troubleshooting](#troubleshooting)

<a id="what-you-get"></a>
<a id="features"></a>

<a id="why-coffee-bean"></a>

## Why Coffee Bean Factory

| | |
| --- | --- |
| <img src="brand/mascot/crew/sketch.svg" width="72" alt=""> | **Agree on the result first.** Describe a change in Claude Code or Codex. Bean reads your project and asks about open decisions. You confirm a short brief that says what to change and how to test it. |
| <img src="brand/mascot/crew/scout.svg" width="72" alt=""> | **Get a second opinion.** Independent reviewers check the exact version that passed your project’s tests. If they find a blocker, Bean fixes it and verifies the new version. |
| <img src="brand/mascot/crew/bean.svg" width="72" alt=""> | **Pick up where you left off.** Check progress from chat or the terminal. If a reply goes missing, Bean can resume the same run without starting a second one. |

<a id="on-demand-invocation"></a>
<a id="install-on-a-paseo-host"></a>

## Quick start

Try a small documentation request in a Git project with a `README.md`. You'll get a proposed change in chat. You can do this with just one assistant, without setting up GitHub, Paseo, or Herdr.

### 1. Check your tools

Use a Unix shell with `sh`, `curl`, Git, and [Node.js](https://nodejs.org/en/download) 24 or later with npm. Sign in to either [Claude Code](https://code.claude.com/docs/en/quickstart) or [Codex](https://developers.openai.com/codex/cli/). See [tested environments](#what-has-been-tested) for platform limits.

```sh
curl --version
git --version
node --version
npm --version
```

Each command should print a version. Check that Node reports `v24` or newer.

<a id="2-install-and-verify-coffee-bean"></a>

### 2. Install and verify Coffee Bean Factory

The default installer downloads Coffee Bean Factory to `~/.coffee-bean`. Keep this folder in place because both assistants link to its skills and worker profiles. The installer adds `bean` to `~/.local/bin`. If Bun is missing, npm downloads a temporary copy to build the commands.

[Other install options](#install-options) include a single assistant, a clone and prebuilt full or minimal releases.

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean-factory/main/install.sh | sh
```

When you see `Coffee Bean is ready`, check the installation in the same terminal.

```sh
bean where
bean --help
```

Expect the full path to your Coffee Bean Factory folder, then a list of commands starting with `Usage: bean update`. If the shell can't find `bean`, [add it to your PATH](#troubleshooting).

For PR delivery, continue to [set up the Paseo host](docs/delivery-handbook.md#set-up-a-paseo-host). To try Bean with one assistant first, use the chat example below.

### 3. Try a brief in chat

Open a new assistant session **in the project you want to change**. The `intake-task` skill turns a request into a brief. Paste the example for your assistant into chat.

**Codex**

```text
$intake-task intake-only. Propose a one-sentence summary at the top of README.md for a new contributor. Show the proposed sentence and how to check it. Keep this in chat. Do not edit files or create an issue.
```

**Claude Code**

```text
/intake-task intake-only. Propose a one-sentence summary at the top of README.md for a new contributor. Show the proposed sentence and how to check it. Keep this in chat. Do not edit files or create an issue.
```

Expect a sentence specific to your project and a way to check its accuracy. For example, a line-counting tool might get this brief.

> Add “Letterbox counts nonblank lines from standard input” below the title. Check that two lines of text separated by a blank line give a count of two.

Answer any questions in the same chat. With `intake-only`, confirming the brief ends the task. Your files stay unchanged.

<a id="your-first-pull-request-in-three-steps"></a>

## Choose your setup

A **runtime** manages the sessions where agents work. Your own computer can be the host.

| I want to… | What I need | Next step |
| --- | --- | --- |
| Agree on a change in chat | One signed-in assistant | [Try a brief](#3-try-a-brief-in-chat) |
| Open a reviewed GitHub PR | Paseo, the agents for each role, and GitHub access | [Set up Paseo and deliver a first PR](docs/delivery-handbook.md#set-up-a-paseo-host) |
| Keep a reviewed change in my checkout | A configured Paseo host or Herdr with an implementer and one to three Pi reviewers | [Start a local delivery](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) |
| Start from a group conversation | [Optional Lark plugin](#optional-lark-plugin) and Paseo for delivery | [Connect a Lark group](automation/coffee-bean/lark/README.md#install-the-listener) |

Already have a configured host? Start a new request with `$intake-task` in Codex or `/intake-task` in Claude Code. Paste a GitHub issue URL and ask for a brief. The [first PR walkthrough](docs/delivery-handbook.md#try-a-small-issue) shows what to confirm.

<a id="default-delivery-path"></a>

## How it works

You confirm a brief that says what should change and how to verify it. For implementation, the coordinator splits the work into **checkpoints**. Each checkpoint covers a behavior you can test. One issue can have several checkpoints in the same PR.

Paseo and Herdr share this default workflow.

```mermaid
flowchart TD
    plan["Plan checkpoints and acceptance tests"] --> build["Build the checkpoint"]
    build --> checks["Freeze the version and run required checks"]
    checks -->|Fail| fix["Fix the problem"]
    fix --> checks
    checks -->|Pass| review["Review the same version independently"]
    review -->|Missing evidence| review
    review -->|Fail| fix
    review -->|Next checkpoint| build
    review -->|Final pass| deliver["Return local changes or open an authorized PR"]
```

- **Before review**, the coordinator compares the change with the acceptance tests and checks for gaps. For example, when adding retries, interrupt a job before and after it saves a result. Verify that unfinished work resumes and completed work stays intact. [How Bean prepares tests](docs/executable-blueprints.md#before-the-first-review)
- **During review**, one to three reviewers can work in parallel on the same version. Their assessments count as one round. Correctness, required checks and all required reviews must pass. Advisory suggestions can stay open. [Choose review scopes](automation/coffee-bean/skills/intake-task/references/repo-config.md#review-scopes)
- **After a fix**, Bean reruns the checks. Reviewers start with the previous blockers, changed files and affected callers when the evidence is complete. They return to full review when the impact is uncertain. Each required reviewer verifies the new version. [How correction reviews work](docs/executable-blueprints.md#review-a-correction)

The last checkpoint verifies the combined change. A project can [add QA stages, choose review concurrency or limit review rounds](docs/executable-blueprints.md#policy). If a limit is reached with blockers open, Bean saves the evidence and reports what remains.

<a id="components"></a>

## Components and terms

| What do you want to do? | Start here |
| --- | --- |
| Run an engineering workflow | **[Blueprint](docs/executable-blueprints.md)** defines what starts delivery, review or triage and what it produces. |
| Compare two versions on the same tasks | **[Benchmark](docs/benchmark-upgrade.md#propose-and-run)** measures quality, tokens and elapsed time. |
| Adopt an improvement | **[Upgrade](docs/benchmark-upgrade.md#host-policy)** applies a tested change to future runs when the team's policy permits it. You can roll back. |

To start in a conversation, connect [Slack or Lark](docs/plugins.md) and choose GitHub or Linear for tickets. When the brief offers delivery, reply `confirm and start` to file the ticket and run the Blueprint. Follow the progress reply for the reviewed PR. The local CLI works without chat.

<details>
<summary>How agents, workers and plugins fit together</summary>

| Component | What it does |
| --- | --- |
| **Skill** | Instructions an assistant follows. `intake-task` turns a request into a brief. `deliver-task` guides the coordinator through delivery. |
| **Blueprint** | The [workflow rules](docs/executable-blueprints.md) that define each stage, who acts and what happens on pass, failure or missing evidence. A run saves its own copy. |
| **Coordinator and workers** | The coordinator plans checkpoints, assigns work and checks evidence. A worker is an agent with a specific assignment, such as implementing a change or reviewing it independently. |
| **Runtime** | Paseo, Herdr or [Orca](docs/orca.md) manages the sessions where workers run. The Orca probe uses real Pi sessions and a loopback model. |
| **Harness** | The coding tool that runs an agent, gives it access to files and executes commands. Claude Code, Codex, Pi and OpenCode are harnesses. |
| **Models** | Models reason about the task. Claude runs through Claude Code, GPT through Codex or Pi, and DeepSeek or GLM through OpenCode. OpenCode route verification is tested on fixtures only. |
| **Route** | The harness, model and reasoning effort for a role. A reviewer might use Pi with GPT. A pinned choice stays fixed when a run resumes. |
| **Board** | With no configuration, `bean board` shows the default workflow. `bean board --run <run-directory>` reads a saved run. Both work without a chat service. |
| **Plugin** | The default install includes reporting and messaging. The [minimal install](#install-options) omits both. Use `bean checkpoint show --run <run-directory>` for progress on any build. |

</details>

### How to read a run

Suppose a GitHub **issue** asks for a CSV importer. The **brief** records the agreed behavior, acceptance checks and which actions you authorize. A **run** is one recorded execution of that brief. It can resume after an interruption.

- **Unit and checkpoint.** A unit groups work that can ship together and shares a budget. Validating the file, saving rows and retrying without duplicates can be three checkpoints in one unit and one PR. Each checkpoint moves through **stages** such as Build, Checks and Review.
- **Job and receipt.** A job tracks one worker’s assignment on a runtime. A receipt records which operation the runtime accepted, so Bean can check what happened before retrying.
- **Candidate and evidence.** Bean freezes the files for review and identifies that version by its Git tree. A passing retry test and a reviewer’s report are evidence for that version.
- **Scope, round and verdict.** A scope tells a reviewer what to check. Correctness and data integrity reviewers can examine the same candidate in parallel. That counts as one round. If a required reviewer demonstrates duplicate writes, the verdict is `NEEDS_CHANGES`. A fix gets checked again. An advisory naming suggestion alone allows `PASS`.

### Where the agents run

```mermaid
flowchart TD
    Chat["Claude Code or Codex"] --> Bean["Coffee Bean Factory"]
    Bean --> Managed["Bean on Paseo"]
    Lark["Optional Lark plugin"] -.-> Managed
    Bean --> Local["Bean on Herdr"]
    Managed --> Agents["Claude Code, Codex, Pi, or OpenCode"]
    Local --> Pi["Pi builder and one to three Pi reviewers"]
    Agents --> PR["GitHub PR"]
    Agents --> Diff["Local changes"]
    Pi --> Diff
```

### Optional Lark plugin

The standard distribution includes the plugin. [Connect a group](automation/coffee-bean/lark/README.md#install-the-listener) and start the listener only if you want thread-based intake and reporting. The listener hands confirmed work to Paseo. The same checkpoint, review and publication rules apply.

Use `bean board --scope <group-directory>` to inspect saved threads or `bean job list --scope <group-directory>` to include group jobs. The board can also find the group from the [three Lark settings](automation/coffee-bean/lark/README.md#open-the-terminal-board). An explicit `--run` always reads the local run.

<a id="works-with"></a>

## Supported runtimes and models

[Paseo](https://paseo.sh) supports PR delivery, local delivery and jobs. [Herdr](https://herdr.dev) supports local delivery and opt-in jobs with Pi.

The default Paseo workflow uses these accounts.

| Role | Agent | Default model | Sign in with |
| --- | --- | --- | --- |
| Coordinate and plan | Claude Code | Claude Sonnet 5.5 for short runs, Opus 5.5 for long runs and planning | Claude account with model access |
| Build and fix when delegated | Codex | GPT-6.1 Terra, or GPT-6 Luna for mechanical edits | ChatGPT with Codex access |
| Review independently | Pi | GPT-6.2 Sol through `openai-codex` | ChatGPT with Codex access, signed in through Pi |

Check the [complete defaults and alternatives](automation/coffee-bean/skills/intake-task/references/routes.default.json) or [configure roles](automation/coffee-bean/skills/intake-task/references/routes.md). The Paseo coordinator requires Claude Code.

<a id="what-has-been-tested"></a>

**What has been tested?** Supervised runs delivered [issue #17 as PR #21](https://github.com/0xroylee/coffee-bean-factory/pull/21) and [a Lark request as PR #41](https://github.com/0xroylee/coffee-bean-factory/pull/41) with one host recovery. Managed delivery has since run unattended on this repository: [#188 as PR #189](https://github.com/0xroylee/coffee-bean-factory/pull/189) went from a confirmed brief to an independently reviewed, merged PR about 5 minutes after delivery started, with no intervention after dispatch (2026-12-18), and [#182 as PR #183](https://github.com/0xroylee/coffee-bean-factory/pull/183) and [#181 as PR #185](https://github.com/0xroylee/coffee-bean-factory/pull/185) merged after independent review. PR #185 includes the first real Benchmark run. Intake still needs a confirmed brief, and the evidence comes from runs on this repository only. [Runtime tests](docs/runtime-adapter-plan.md#v1-support-targets) cover specific versions on Apple silicon macOS. Herdr tests used a local model simulator. Other platforms and versions need separate verification.

<a id="everyday-commands"></a>

## Common commands

Run these commands from the project you want to change. Replace paths in angle brackets with the paths for your run.

| Command | What to expect |
| --- | --- |
| `bean where` | Path to the Coffee Bean Factory installation |
| `bean update` | Updates a Git installation, rebuilds commands, and links new skills |
| `bean blueprint list` | See available workflows and what starts them |
| `bean blueprint preview --repo .` | Inspect the [executable workflow](docs/executable-blueprints.md) and check its configuration before starting a worker |
| `bean blueprint run delivery --repo . --task FILE --brief FILE --run DIR` | Start a [reviewed local change](docs/executable-blueprints.md#try-it) from a confirmed brief |
| `bean blueprint run triage --repo . --brief FILE --run DIR` | Produce a read-only ticket assessment. Use `review` for a tracked diff. |
| `bean bench preview --policy FILE --candidate FILE` | See which Blueprints will run, how many trials are planned, and whether automatic promotion is enabled |
| `bean bench run --policy FILE --candidate FILE --output FILE` | [Compare a candidate with the active Blueprint](docs/benchmark-upgrade.md#propose-and-run) and save the evidence |
| `bean upgrade propose --stage build --prompt-file FILE --output FILE` | Save a candidate Blueprint with additional guidance for the build stage |
| `bean upgrade compare --policy FILE --candidate FILE --output FILE` | [Run the Benchmark and see the decision](docs/benchmark-upgrade.md#compare-and-adopt). A policy with automatic promotion enabled can activate a qualifying change. |
| `bean upgrade adopt --policy FILE --evidence FILE` | Activate a qualifying local result that is waiting for approval |
| `bean upgrade status --repo .` | Inspect the project's active Blueprint version and rollback history |
| `bean upgrade rollback --version DIGEST` | Select a saved Blueprint for future runs |
| `bean board --repo . --snapshot` | Show the active upgrade and latest policy-bound benchmark on the terminal board |
| `bean workflow paseo current --run <run-directory> --settings <settings-file>` | Inspect the current stage, [recovery guidance](docs/model-performance.md#recover-a-failed-checkpoint) and remaining review budget |
| `bean delivery status --run <run-directory>` | Inspect a local [Paseo or Herdr delivery](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) or [Orca delivery](docs/orca.md), its checkpoint, stage and remaining budget |
| `bean board --run <run-directory> --view blueprint --snapshot` | Show the checkpoint, active stage and next steps for a saved run |
| `bean board --view performance` | Compare delivery and coding trial outcomes by model. [Metrics and opt-in adaptive routing](docs/model-performance.md) |
| `bean performance import FILE` / `bean performance report` | Import a matched trial or read the saved results without changing model defaults |
| `bean board` | Terminal view of the workflow, active workers, and local jobs |
| `bean job list` | Jobs on this host, with the runtime and status of each one |
| `bean board --run <run-directory> --snapshot` | Plain text progress, blockers, and decisions for one run |
| `bean runtime check --repo .` | Whether the committed runtime supports managed delivery. This reads settings without contacting a daemon. |
| `bean route ls --repo .` | Each role's agent, model, effort, and source of each setting |
| `bean route ls --repo . --check` | Local Paseo's provider and model availability for each role. This cannot prove a login works or a worker will launch. |

## FAQ

### Installation and cost

**Can I use only Codex or only Claude Code?** Either works for the chat trial. The default PR workflow also needs the [agents for each role](#supported-runtimes-and-models). A Codex login alone won't run the Claude coordinator.

**What will I pay for?** Bean uses your existing coding agents. Planning, building, and reviewing can each count toward your plan limits. Bean classifies the default routes as subscription usage. Switching to a different billing type, such as a paid API, requires your approval. Check your provider's limits and [how Bean selects routes](automation/coffee-bean/skills/intake-task/references/routes.md#fallback-and-selection).

**Can I use Windows or Linux?** The installer uses a Unix shell. The [runtime tests](docs/runtime-adapter-plan.md#v1-support-targets) cover macOS on Apple silicon. This guide has no verified Windows or Linux delivery walkthrough.

**How do I update or remove Bean?** Run `bean update` for a Git install. To uninstall, use `bean where` to identify the checkout. Remove only links pointing into it from `~/.local/bin`, the `skills` and `agents` folders in `~/.codex` and `~/.claude`, or your custom assistant directories. Check for local work before deleting the checkout.

### Usage and permissions

**Do I need to configure my project?** The defaults work without a feature map or settings file. Bean reads existing project instructions. You can [add project knowledge](#set-up-a-product-project) or [choose checks and models](automation/coffee-bean/skills/intake-task/references/repo-config.md).

**Can I choose what gets reviewed?** Yes. For example, ask “Require a data integrity review and keep naming suggestions advisory.” Your instructions take priority over project defaults. The coordinator selects any remaining scopes based on the change. Correctness is always required.

**Can I change the reviewer model?** Yes. Ask for the model in the brief or set a [project default](automation/coffee-bean/skills/intake-task/references/repo-config.md). Use `bean route ls --repo . --check` to check committed project defaults against Paseo. A change requested only in chat applies to that task.

**Can I skip GitHub?** Keep a draft in chat or ask for local delivery on [Paseo or Herdr](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) or [Orca](docs/orca.md). Managed PR delivery uses a GitHub issue as the task record. You can also ask for design only or review only.

**Can Bean publish or merge my changes?** Name each action you authorize in the brief, including commit, push, and PR creation. You can authorize a merge after review. A separate rule allows certain low-risk PRs into the `integration` branch without explicit merge approval. Deployment needs explicit permission each time. [Full merge conditions](automation/coffee-bean/skills/deliver-task/references/safety-boundaries.md#1-authorization)

### Recovery

**What if I lose the reply or the host restarts?** In the original chat, say “Check the status of the same issue and continue the existing run.” Repeating the same confirmation resumes the recorded run. [Check progress](docs/delivery-handbook.md#check-progress)

**What if a reviewer is interrupted?** Bean recovers the missing required review in the same round. Completed reports stay valid for unchanged assignments on the same version. A missing advisory report does not delay delivery.

**What if a reviewer finds a problem?** Bean groups related findings and corrects demonstrated blockers. Suggestions can stay open. [Read review priorities](docs/delivery-handbook.md#read-review-priorities)

**What if the fix changes nothing?** A failed check can be retried on the same files. If a reviewer already rejected that version in this checkpoint, Bean sends it back for correction without spending another review round. [How Bean reuses failure evidence](docs/model-performance.md#reuse-the-failure-evidence)

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| `bean: command not found` | Run `export PATH="$HOME/.local/bin:$PATH"` and add the same line to `~/.zshrc` or `~/.bashrc`. Retry `bean where`. |
| The build stops before `Coffee Bean is ready` | Check the Node and npm versions and your network connection. If the checkout downloaded, retry `~/.coffee-bean/install` or use the [prebuilt release](#install-options). |
| After an interrupted install, npm reports `ENOENT` for `_npx/…/package.json` | Retry with a fresh npm cache for this command only. Run `npm_config_cache="$(mktemp -d)" ~/.coffee-bean/install`. |
| The assistant can't find `intake-task` | Open a fresh session. Check that the installer linked the skill for your assistant and that the checkout still exists. |
| `Conflict, existing entry preserved` | Inspect the reported skill or worker. To save the old entry and use Bean's version, run `bean update all --backup-existing` for a Git install. |
| `provider-unavailable` | Check `paseo daemon status` and the [agent sign-ins](docs/delivery-handbook.md#set-up-a-paseo-host) on that host. |
| `model-not-in-catalog` or `effort-unsupported` | [Check the available models and effort levels](docs/delivery-handbook.md#check-the-delivery-routes) before you confirm. |

[Technical bug FAQ](docs/bug-faq.md) · [Recover a handoff](automation/coffee-bean/README.md#check-a-handoff)

<a id="install-options"></a>

<details>
<summary><b>Install options</b></summary>

- **One assistant.** Append `-s -- codex` or `-s -- claude` after `sh` in the install command. Use the same name for updates, such as `bean update codex`.
- **Custom location.** Replace the final `sh` with `COFFEE_BEAN_HOME=/path/to/folder sh`.
- **From a clone.** Run `git clone https://github.com/0xroylee/coffee-bean-factory.git && cd coffee-bean-factory && ./install`. Keep the checkout in place.
- **Minimal release.** For a fresh install with Node.js 24+, curl and tar, use the command below once the [latest release](https://github.com/0xroylee/coffee-bean-factory/releases/latest) includes `coffee-bean-node-minimal.tar.gz`. It checks the download against the release checksum before extracting it. No source build is required. Append `codex` or `claude` to select one host. The minimal CLI keeps delivery, all three runtimes, jobs, checkpoints, Blueprint, Benchmark and Upgrade. Use `bean checkpoint show --run DIR` for progress. Choose the full release for the board, performance reports or chat plugins.

  ```sh
  curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean-factory/main/install.sh | sh -s -- --minimal
  ```

- **Manual archive install.** Download `coffee-bean-node.tar.gz` (full) or `coffee-bean-node-minimal.tar.gz` and the matching `SHA256SUMS` from [Releases](https://github.com/0xroylee/coffee-bean-factory/releases). Verify the selected archive, replacing the filename below for minimal. Extract it into a permanent folder and run `./install` there with Node.js 24 or later. Both archives include skills, worker profiles and guides. Links to omitted files open the matching GitHub revision. Use a clone for development.

  ```sh
  archive=coffee-bean-node.tar.gz
  awk -v file="$archive" '$2 == file' SHA256SUMS | shasum -a 256 -c -
  ```

- **Upgrade or roll back a prebuilt install.** Move the old installation aside, extract the verified version into the same path and rerun `./install`.
- **Earlier installations.** Run `skill-mono update` once to install `bean`.

Run `bean --version` to see the installed version and short commit. Git installations show `dev` and track their branch through `bean update`. A published archive shows its release version, such as `v0.1.0`, and stays there until you replace it.

</details>

<a id="build-on-coffee-bean"></a>

## Advanced documentation

**Contributing to recovery code?** From `automation/coffee-bean` in this repository, run `bun run test:recovery` for focused Paseo and Herdr regression tests. These cases also run in the full test suite. [Contribution guide](CONTRIBUTING.md)

- [Architecture and components](docs/architecture.md) · [Delivery handbook](docs/delivery-handbook.md) · [Release notes](docs/updates.md)
- [Lark progress and reports](automation/coffee-bean/lark/README.md#check-progress-and-reports) · [Terminal board](#common-commands) · [Local jobs](docs/runtime-adapter-plan.md#run-local-jobs)
- [Review decisions](automation/coffee-bean/skills/deliver-task/references/review.md#decide-and-act) · [Screenshots and recordings](automation/coffee-bean/skills/deliver-task/references/review.md#visible-ui-captures) · [Budgets](automation/coffee-bean/skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)
- [Project settings](automation/coffee-bean/skills/intake-task/references/repo-config.md) · [Feature map](docs/feature-map.md) · [Brand kit](brand/README.md)

For a confirmed brief, use `/deliver-task` in Claude Code, `$deliver-task` in Codex, or `/skill:deliver-task` in Pi. The [`run-paseo-workflow` alias](automation/coffee-bean/skills/run-paseo-workflow/SKILL.md) still works for saved handoffs.

### Set up a product project

For an optional feature map, paste the [project setup prompt](docs/install-workdesk.md) into your assistant from the product checkout. The [setup script](scripts/setup-project.mjs) installs the skills, checks the map, and offers to create or enhance `AGENTS.md`.

### Work with skills and benchmarks

<a id="create-or-improve-a-skill"></a>

**Create or improve a skill.** Try `/author-skill Improve intake-task so a status question stays in chat.` [Authoring guide](skills/author-skill/SKILL.md)

<a id="review-a-skill"></a>

**Review a skill.** Try `/review-skill Review skills/intake-task for how it handles dependent questions.` [Review guide](skills/review-skill/SKILL.md)

<a id="label-a-pull-request"></a>

**Label a pull request.** Use `/label-pr-by-area Label <PR URL> by affected modules and features`. Say “suggest labels” for a read-only preview. [Labeling guide](skills/label-pr-by-area/SKILL.md)

<a id="try-a-workflow-comparison"></a>
<a id="harvest-a-benchmark-task"></a>

**Benchmark a workflow.** [Compare two skill versions](CONTRIBUTING.md#benchmark-two-versions-of-a-skill) · [Harvest a benchmark task](CONTRIBUTING.md#harvest-a-benchmark-task) · [Planning examples](examples/benchmarks/planning/README.md)
