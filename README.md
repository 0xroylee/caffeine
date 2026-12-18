<h1 align="center" id="caffeine">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/lockup-dark.svg">
    <img src="brand/logo/lockup.svg" alt="Caffeine" width="340">
  </picture>
</h1>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/delivery-handbook.md">First pull request</a> ·
  <a href="docs/cli-reference.md">CLI reference</a> ·
  <a href="https://github.com/0xroylee/caffeine/releases">Releases</a>
</p>

<a id="what-you-get"></a>
<a id="features"></a>
<a id="why-coffee-bean"></a>
<a id="why-coffee-bean-factory"></a>
<a id="why-caffeine"></a>

Describe a change in Codex or Claude Code. Caffeine turns it into a plan you can approve. Once you start delivery, a coding agent makes the change, runs your tests, and sends the result to an independent reviewer. Keep the change locally or open a pull request.

<a id="on-demand-invocation"></a>
<a id="install-on-a-paseo-host"></a>
<a id="set-up-from-chat"></a>

## Quick start

Open **Codex** or **Claude Code** in your project or an empty folder. Paste this into chat.

```text
Set up Caffeine for this assistant using this guide.
https://github.com/0xroylee/caffeine/raw/main/docs/install-workdesk.md
Ask before changing my project. Then suggest a first task in chat.
```

Caffeine installs for that assistant. In an existing project, it reads your instructions and tests. In an empty folder, it asks what you want to build.

**You choose what changes.** Reply `Apply all`, `Only 1 and 3`, or `Skip all`. Even if you skip every change, you get a first task and a way to check it in chat. [See example replies](docs/install-workdesk.md).

<a id="install-from-a-terminal"></a>
<a id="1-check-your-tools"></a>
<a id="2-install-and-verify-coffee-bean"></a>
<a id="2-install-and-verify-coffee-bean-factory"></a>
<a id="2-install-and-verify-caffeine"></a>
<a id="install-options"></a>

<details>
<summary>Install from a terminal instead</summary>

The terminal installer sets up both assistants. You'll need a Unix shell, curl, Git, and Node.js 24 or later with npm. [Check prerequisites and install options](docs/cli-reference.md#install-from-a-terminal).

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh
```

Run `caffeine where` to check the installation path. Then open a new chat in your project. [Install from a clone or release](docs/cli-reference.md#install-options) · [Troubleshoot installation](docs/cli-reference.md#troubleshooting)

</details>

<a id="3-try-a-brief-in-chat"></a>

## Try a request

Paste this follow-up into the same chat. To start a new request later, use `$intake-task` in Codex or `/intake-task` in Claude Code.

```text
Use intake-task in intake-only mode. Turn the first task into a plan.
Tell me who it helps and how to test it. Keep it in chat.
```

<a id="your-first-pull-request-in-three-steps"></a>

## Choose your setup

| What you want | What you need | Start here |
| --- | --- | --- |
| Plan a change in chat | One signed-in assistant | [Chat setup](#set-up-from-chat) |
| Keep a reviewed change in your project | A configured host with a builder, independent review, and a project check | [Paseo or Herdr](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) · [Orca](docs/orca.md#switch-a-local-delivery) |
| Open a reviewed GitHub pull request (PR) | Paseo, the agents for each role, and GitHub write access | [Try a small issue](docs/delivery-handbook.md) · [See a real PR](https://github.com/0xroylee/caffeine/pull/189) |
| Start in a group conversation | A Slack or Lark connection and a delivery host | [Chat plugins](docs/plugins.md) |

Before work starts, Caffeine summarizes the change and tests in a brief. Confirm the brief and specify whether Caffeine may create an issue, commit, push, or open a PR. [Delivery permissions](automation/caffeine/skills/deliver-task/references/safety-boundaries.md#1-authorization)

<a id="optional-lark-plugin"></a>

For a [Lark group](automation/caffeine/lark/README.md#install-the-listener), reply `confirm and start` when offered. Follow progress in the same thread.

<a id="default-delivery-path"></a>

## How it works

Caffeine splits the work into checkpoints. Each checkpoint must pass your project's checks and independent review. If a reviewer finds a blocker, Caffeine fixes it and checks the new version again.

In [issue #182](https://github.com/0xroylee/caffeine/issues/182), we wanted to shorten a command without breaking existing scripts. Reviewers found that a warning could stop the old command from running. After the fix, a reviewer checked both names with the same inputs. [PR #183](https://github.com/0xroylee/caffeine/pull/183) passed review and merged.

[Delivery workflow](docs/executable-blueprints.md) · [Review decisions](automation/caffeine/skills/deliver-task/references/review.md#decide-and-act)

<details>
<summary>See the default delivery loop</summary>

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

<a id="how-to-read-a-run"></a>

A run records the brief, each checkpoint, and the evidence tied to the Git tree reviewers inspected. The coordinator uses saved receipts to check progress and resume work after an interruption. [Read a run](docs/delivery-handbook.md#from-request-to-pr) · [Recovery](docs/delivery-handbook.md#check-progress)

</details>

<a id="components"></a>

<a id="components-and-terms"></a>

## Workflows

| Component | What you can do |
| --- | --- |
| [Blueprint](docs/executable-blueprints.md) | Run a delivery, review, or triage workflow. |
| [Benchmark](docs/benchmark-upgrade.md#propose-and-run) | Compare versions on the same tasks for quality, tokens, and elapsed time. |
| [Upgrade](docs/benchmark-upgrade.md#host-policy) | Adopt or roll back a change using benchmark evidence and your project's policy. |

<a id="works-with"></a>
<a id="where-the-agents-run"></a>

## Supported runtimes and models

[Paseo](https://paseo.sh) supports local changes and GitHub PRs. [Herdr](https://herdr.dev) and [Orca](docs/orca.md) support local changes with Pi. The [Paseo walkthrough](docs/delivery-handbook.md#set-up-a-paseo-host) lists the accounts you need.

<a id="what-has-been-tested"></a>

<details>
<summary>Default agents, models, and delivery evidence</summary>

The default Paseo workflow uses these accounts.

| Role | Agent | Default model | Sign in with |
| --- | --- | --- | --- |
| Coordinate and plan | Claude Code | Claude Sonnet 5.5 for short runs, Opus 5.5 for long runs and planning | Claude account with model access |
| Build and fix when delegated | Codex | GPT-6.1 Terra, or GPT-6 Luna for mechanical edits | ChatGPT with Codex access |
| Review independently | Pi | GPT-6.2 Sol through `openai-codex` | ChatGPT with Codex access, signed in through Pi |

Check the [complete defaults and alternatives](automation/caffeine/skills/intake-task/references/routes.default.json) or [configure roles](automation/caffeine/skills/intake-task/references/routes.md). The Paseo coordinator requires Claude Code.

| What we tested | What the results cover |
| --- | --- |
| **Models** | Claude runs through Claude Code, GPT through Codex or Pi, and DeepSeek or GLM through OpenCode. OpenCode route verification is tested on fixtures only. |
| Supervised delivery | [Issue #17 became PR #21](https://github.com/0xroylee/caffeine/pull/21). A [Lark request became PR #41](https://github.com/0xroylee/caffeine/pull/41) with one host recovery. |
| Unattended delivery after confirmation | On December 18, 2026, [PR #189](https://github.com/0xroylee/caffeine/pull/189) merged about five minutes after delivery started, with independent review and no intervention after dispatch. [PR #183](https://github.com/0xroylee/caffeine/pull/183) and [PR #185](https://github.com/0xroylee/caffeine/pull/185) also merged after review. PR #185 includes the first real Benchmark run. These examples all come from this repository. |
| Local hosts | [Runtime tests](docs/runtime-adapter-plan.md#v1-support-targets) cover specific versions on Apple silicon macOS. Herdr used a simulated model. The [Orca exercise](docs/orca.md#evidence-and-recovery) used a local test model. |

</details>

<a id="everyday-commands"></a>

## Common commands

| To do this | Run |
| --- | --- |
| Check what's installed | `caffeine --version` |
| See the workflow and active jobs | `caffeine board` |
| Inspect a saved run | `caffeine board --run <run-directory> --snapshot` |

<a id="faq"></a>
<a id="installation-and-cost"></a>
<a id="usage-and-permissions"></a>
<a id="recovery"></a>
<a id="troubleshooting"></a>

[All commands](docs/cli-reference.md#commands) · [Accounts and costs](docs/cli-reference.md#installation-and-cost) · [Permissions](docs/cli-reference.md#usage-and-permissions) · [Recovery](docs/cli-reference.md#recovery) · [Troubleshooting](docs/cli-reference.md#troubleshooting)

<a id="build-on-caffeine"></a>

<a id="advanced-documentation"></a>

## Documentation

- [Architecture and components](docs/architecture.md) · [Delivery handbook](docs/delivery-handbook.md) · [Release notes](docs/updates.md)
- [Lark progress and reports](automation/caffeine/lark/README.md#check-progress-and-reports) · [Terminal board](#common-commands) · [Local jobs](docs/runtime-adapter-plan.md#run-local-jobs)
- [Review decisions](automation/caffeine/skills/deliver-task/references/review.md#decide-and-act) · [Screenshots and recordings](automation/caffeine/skills/deliver-task/references/review.md#visible-ui-captures) · [Budgets](automation/caffeine/skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)
- [Project settings](automation/caffeine/skills/intake-task/references/repo-config.md) · [Feature map](docs/feature-map.md) · [Brand kit](brand/README.md)

For a confirmed brief, use `/deliver-task` in Claude Code, `$deliver-task` in Codex, or `/skill:deliver-task` in Pi. The [`run-paseo-workflow` alias](automation/caffeine/skills/run-paseo-workflow/SKILL.md) still works for saved handoffs.

<a id="set-up-a-product-project"></a>

<details>
<summary>Set up a project with the Codex script</summary>

For scripted setup, run `node scripts/setup-project.mjs /path/to/project` from a persistent Caffeine checkout with a signed-in Codex CLI. The [setup script](scripts/setup-project.mjs) installs for both assistants, creates or syncs the feature map with Codex, and offers to update `AGENTS.md` and `CLAUDE.md`.

For a choice of project changes or to use Claude Code alone, use [chat setup](#set-up-from-chat).

</details>

### Work with skills and benchmarks

<a id="update-the-readme"></a>

**Update this README.** In Codex, use `$update-readme Make the setup steps easier to follow.` In Claude Code, use `/update-readme Make the setup steps easier to follow.` [README skill](skills/update-readme/SKILL.md)

<details>
<summary>More skills and benchmark examples</summary>

<a id="create-or-improve-a-skill"></a>

**Create or improve a skill.** Try `/author-skill Improve intake-task so a status question stays in chat.` [Authoring guide](skills/author-skill/SKILL.md)

<a id="review-a-skill"></a>

**Review a skill.** Try `/review-skill Review skills/intake-task for how it handles dependent questions.` [Review guide](skills/review-skill/SKILL.md)

<a id="label-a-pull-request"></a>

**Label a pull request.** Use `/label-pr-by-area Label <PR URL> by affected modules and features`. Say “suggest labels” for a read-only preview. [Labeling guide](skills/label-pr-by-area/SKILL.md)

<a id="try-a-workflow-comparison"></a>
<a id="harvest-a-benchmark-task"></a>

**Benchmark a workflow.** [Compare two skill versions](CONTRIBUTING.md#benchmark-two-versions-of-a-skill) · [Harvest a benchmark task](CONTRIBUTING.md#harvest-a-benchmark-task) · [Planning examples](examples/benchmarks/planning/README.md)

</details>

## Contributing

See the [contribution guide](CONTRIBUTING.md) for source builds, checks, and releases. For changes to recovery, run `bun run test:recovery` from `automation/caffeine` to test Paseo and Herdr.
