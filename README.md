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

Describe a change in Codex or Claude Code. Caffeine turns it into a brief you can approve, then delivers a reviewed change locally or as a GitHub pull request.

<a id="workflows"></a>
<a id="components"></a>
<a id="components-and-terms"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/core-workflow-dark.svg">
    <img src="brand/social/core-workflow.svg" alt="Blueprint defines how to work. Benchmark compares results. Upgrade applies improvements to the next Blueprint." width="520">
  </picture>
</p>

<p align="center">
  <a href="#delivery-loop">Delivery loop</a> ·
  <a href="#benchmark-and-upgrade-loop">Benchmark and Upgrade loop</a>
</p>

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

The terminal installer sets up both assistants. You'll need a Unix shell, curl, Git, and Node.js 24 or later with npm. [Check the installation prerequisites](docs/cli-reference.md#install-from-a-terminal).

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh
```

The prebuilt minimal release uses Node.js 24 or later, a Unix shell, curl, and tar. It verifies the download checksum and installs into a new directory. This build includes Blueprint, Benchmark, Upgrade, delivery, checkpoints, and jobs.

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh -s -- --minimal
```

Use the full release for the board, performance reports, Slack, or Lark. [Download the release archives](https://github.com/0xroylee/caffeine/releases/latest)

Run `caffeine where` to check the installation path. Then open a new chat in your project. [Other install options](docs/cli-reference.md#install-options) · [Troubleshoot installation](docs/cli-reference.md#troubleshooting)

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
| Open a reviewed GitHub pull request (PR) | A configured host, independently reviewed evidence and GitHub write authorization | [Paseo quick start](docs/delivery-handbook.md) · [Herdr and Orca handoff](docs/cli-reference.md#authorize-a-host-pr) |
| Start in a group conversation | A Slack or Lark connection and a delivery host | [Chat plugins](docs/plugins.md) |

Before work starts, Caffeine summarizes the change and tests in a brief. Confirm the brief and specify whether Caffeine may create an issue, commit, push, or open a PR. [Delivery permissions](skills/deliver-task/references/safety-boundaries.md#1-authorization)

<a id="optional-lark-plugin"></a>

For a [Lark group](runtime/lark/README.md#install-the-listener), reply `confirm and start` when offered. Follow progress in the same thread.

## How it works

<a id="default-delivery-path"></a>

### Delivery loop

A [Blueprint](docs/executable-blueprints.md) defines how Caffeine delivers your change. Each checkpoint goes through the project's checks and independent review. If either finds a blocker, the agent fixes it and runs the checks again.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/delivery-loop-dark.svg">
    <img src="brand/social/delivery-loop.svg" alt="Plan, build, check and review each checkpoint. Fix failures and rerun checks. Missing evidence returns to review. Deliver after the final pass." width="520">
  </picture>
</p>

After the final review passes, Caffeine returns the local change or opens a pull request with your permission.

<details>
<summary>See a real delivery and how to read a run</summary>

<a id="how-to-read-a-run"></a>

A run records the brief, each checkpoint, and the evidence tied to the Git tree reviewers inspected. The coordinator uses saved receipts to check progress and resume work after an interruption. [Read a run](docs/delivery-handbook.md#from-request-to-pr) · [Recovery](docs/delivery-handbook.md#check-progress)

In [issue #182](https://github.com/0xroylee/caffeine/issues/182), we wanted to shorten a command without breaking existing scripts. Reviewers found that a warning could stop the old command from running. After the fix, a reviewer checked both names with the same inputs. [PR #183](https://github.com/0xroylee/caffeine/pull/183) passed review and merged.

[Delivery workflow](docs/executable-blueprints.md) · [Review decisions](skills/deliver-task/references/review.md#decide-and-act)

</details>

### Benchmark and Upgrade loop

This optional loop improves the Blueprint itself. For example, you can try a new review prompt. [Benchmark](docs/benchmark-upgrade.md#propose-and-run) runs both versions on the same tasks to compare quality, token use and elapsed time.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/benchmark-upgrade-loop-dark.svg">
    <img src="brand/social/benchmark-upgrade-loop.svg" alt="Propose a change and compare both versions on the same tasks. Keep the current Blueprint unless the change meets policy and is approved." width="520">
  </picture>
</p>

[Upgrade](docs/benchmark-upgrade.md#compare-and-adopt) can adopt the new version for future runs if it meets [your project's policy](docs/benchmark-upgrade.md#host-policy) and you approve it or enable automatic adoption. Runs in progress keep their original Blueprint. You can [roll back](docs/benchmark-upgrade.md#status-rollback-and-retries) later.

<a id="works-with"></a>
<a id="where-the-agents-run"></a>

## Supported runtimes and models

Choose a runtime during installation or run `caffeine runtime link` later. Use `caffeine runtime list` to see which tools Caffeine detects on your machine.

### Choose a runtime

| Delivery runtime | Harnesses | Default or example models | Output |
| --- | --- | --- | --- |
| Paseo | Claude Code coordinates, Codex builds, Pi reviews | Sonnet 5.5 or Opus 5.5, GPT-6.1 Terra or GPT-6 Luna, GPT-6.2 Sol | Reviewed local change (tested with simulated hosts) or GitHub PR (tested live) |
| Herdr | Claude Code, Codex or Pi by role | Claude Sonnet, GPT Sol, or the host's configured Pi model | Reviewed local change (tested live with native harnesses) or same-repository PR delivery (tested live with a local Git remote and a file-based publication plugin). GitHub PRs tested with a controlled double. |
| Orca | Claude Code, Codex or Pi by role | Claude Sonnet, GPT Sol, or the host's configured Pi model | Reviewed local change or same-repository PR (tested with a controlled double) |

Use Sonnet for native Claude Code review. See the [fast and effort limits](docs/runtime-adapter-plan.md#native-claude-code-and-codex-delivery) and [Paseo account setup](docs/delivery-handbook.md#set-up-a-paseo-host).

### Built-in Blueprint presets

| Preset | Outcome | Paseo | Herdr | Orca |
| --- | --- | --- | --- | --- |
| `delivery` | Reviewed local change or separately authorized PR | PR tested live. Local delivery tested with simulated hosts | Local delivery tested live. PR delivery tested live with a local Git remote and a file-based publication plugin. GitHub PRs tested with a controlled double. | Tested with a controlled double |
| `review` | Read-only review report | Tested with simulated hosts | Tested live through a linked default | Tested with a controlled double |
| `triage` | Read-only ticket recommendation | Tested with simulated hosts | Tested live through a linked default | Tested with a controlled double |

Review and triage use the chosen runtime when you select a named Blueprint or link a host. Without a runtime choice, they use the direct Claude judge. Use `--direct` to choose that judge explicitly. Advisory reports grant no publication authority.

1. Install Caffeine, then use `caffeine runtime list` to check the runtime tools and `caffeine runtime link` to select a default. Install and sign in to your chosen runtime and model tools separately.
2. Register trusted check commands and dedicated slots on the [native host](docs/runtime-adapter-plan.md#native-claude-code-and-codex-delivery). Save reusable role choices in a [named Blueprint](docs/executable-blueprints.md#named-blueprints).
3. Preview a one-run runtime override from your project.

```sh
caffeine blueprint preview delivery --repo . --runtime herdr
```

<a id="what-has-been-tested"></a>

<details>
<summary>Default agents, models, and delivery evidence</summary>

On Herdr, a live local run used Claude Code Sonnet 5.5 High for planning and review and Codex GPT-6.2 Sol Low for building. It passed with the optional review skipped. A separate live run used Haiku 5.5 Low for planning and building and Codex GPT-6.2 Sol Low for review. It also passed. Haiku 5.5 Low omitted the required footer twice when assigned to review. Caffeine held that run for insufficient evidence. Use Sonnet when Claude Code reviews a native delivery.

Paseo's existing managed GitHub PR path was tested live. In a separate live Herdr 0.9.0 run, the named Blueprint used Claude Code Sonnet 5.5 High for planning and review and Codex GPT-6.2 Sol Low for building. It pushed one fresh branch to an isolated local bare Git repository and published through the file-based test plugin. The read-only status check verified the remote commit and reviewed tree. The GitHub PR path for Herdr and Orca uses controlled doubles. The new Orca Blueprint combinations also use controlled doubles.

Standalone review used Claude Code Haiku 5.5 Low and standalone triage used Codex GPT-6.2 Sol Low through a linked Herdr default. Both reruns returned the identical saved report, and the checkout stayed unchanged. Those probes establish routing and replay. Use Sonnet for required native delivery review.

The default Paseo workflow uses these accounts.

| Role | Agent | Default model | Sign in with |
| --- | --- | --- | --- |
| Coordinate and plan | Claude Code | Claude Sonnet 5.5 for short runs, Opus 5.5 for long runs and planning | Claude account with model access |
| Build and fix when delegated | Codex | GPT-6.1 Terra, or GPT-6 Luna for mechanical edits | ChatGPT with Codex access |
| Review independently | Pi | GPT-6.2 Sol through `openai-codex` | ChatGPT with Codex access, signed in through Pi |

Check the [complete defaults and alternatives](skills/intake-task/references/routes.default.json) or [configure roles](skills/intake-task/references/routes.md). The Paseo coordinator requires Claude Code.

| What we tested | What the results cover |
| --- | --- |
| **Models** | Claude runs through Claude Code, GPT through Codex or Pi, and DeepSeek or GLM through OpenCode. OpenCode route verification is tested on fixtures only. |
| Supervised delivery | [Issue #17 became PR #21](https://github.com/0xroylee/caffeine/pull/21). A [Lark request became PR #41](https://github.com/0xroylee/caffeine/pull/41) with one host recovery. |
| Unattended delivery after confirmation | On December 18, 2026, [PR #189](https://github.com/0xroylee/caffeine/pull/189) merged about five minutes after delivery started, with independent review and no intervention after dispatch. [PR #183](https://github.com/0xroylee/caffeine/pull/183) and [PR #185](https://github.com/0xroylee/caffeine/pull/185) also merged after review. PR #185 includes the first real Benchmark run. These examples all come from this repository. |
| Local hosts | [Runtime tests](docs/runtime-adapter-plan.md#v1-support-targets) cover specific versions on Apple silicon macOS. Earlier Pi tests on Herdr used a simulated model. The [Orca exercise](docs/orca.md#evidence-and-recovery) used a local test model. |

</details>

<a id="everyday-commands"></a>

## Common commands

| To do this | Run |
| --- | --- |
| Check what's installed | `caffeine --version` |
| See the workflow and active jobs | `caffeine board` |
| See where local runs accumulate or fail | `caffeine board --runs <runs-directory>` |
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
- [Blueprints for delivery, review and triage](docs/executable-blueprints.md) · [Benchmark and Upgrade](docs/benchmark-upgrade.md)
- [Lark progress and reports](runtime/lark/README.md#check-progress-and-reports) · [Terminal board](#common-commands) · [Local jobs](docs/runtime-adapter-plan.md#run-local-jobs)
- [Review decisions](skills/deliver-task/references/review.md#decide-and-act) · [Screenshots and recordings](skills/deliver-task/references/review.md#visible-ui-captures) · [Budgets](skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)
- [Project settings](skills/intake-task/references/repo-config.md) · [Feature map](docs/feature-map.md) · [Brand kit](brand/README.md)

For a confirmed brief, use `/deliver-task` in Claude Code, `$deliver-task` in Codex, or `/skill:deliver-task` in Pi. The [`run-paseo-workflow` alias](skills/run-paseo-workflow/SKILL.md) still works for saved handoffs.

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

See the [contribution guide](CONTRIBUTING.md) for source builds, checks, and releases. For changes to recovery, run `bun run test:recovery` from the repository root to test Paseo and Herdr.

The npm package is in local testing. Once it is published, run `npx @0xroylee/caffeine@latest install` to set up Codex and Claude Code. To try it today, build and run it from a local tarball. [Build and test the npm tarball](scripts/npm/README.md#pack-a-published-release)
