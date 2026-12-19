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

Describe a change in Codex or Claude Code. Caffeine drafts a brief for your approval, then runs the project checks and independent review before delivering a local change or opening an authorized pull request.

<a id="workflows"></a>
<a id="components"></a>
<a id="components-and-terms"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/core-workflow-dark.svg">
    <img src="brand/social/core-workflow.svg" alt="Blueprint defines how to work. Benchmark compares results. Upgrade applies improvements to the next Blueprint." width="520">
  </picture>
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

Caffeine installs for that assistant and suggests project setup changes. Reply `Apply all`, `Only 1 and 3`, or `Skip all`. Every option ends with a suggested first task and a check you can discuss in chat. [Chat setup guide](docs/install-workdesk.md)

<a id="install-from-a-terminal"></a>
<a id="1-check-your-tools"></a>
<a id="2-install-and-verify-coffee-bean"></a>
<a id="2-install-and-verify-coffee-bean-factory"></a>
<a id="2-install-and-verify-caffeine"></a>
<a id="install-options"></a>

### Install with npm or Bun

On macOS or Linux with Node.js 24 or later, run this in a terminal to install the minimal release for Codex and Claude Code. [getcaffeine on npm](https://www.npmjs.com/package/getcaffeine)

```sh
npx getcaffeine@latest install
```

With Bun, use this command.

```sh
bunx getcaffeine@latest install
```

Append `codex` or `claude` after `install` to set up one assistant. Run `caffeine where` to check the installation path, then open a new chat in your project. [Install options](docs/cli-reference.md#install-options)

<details>
<summary>Build the full version from source</summary>

The script builds from `main` and links both assistants. It needs a Unix shell, curl, Git, and Node.js 24 or later with npm. [Installation prerequisites](docs/cli-reference.md#install-from-a-terminal)

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh
```

</details>

<a id="3-try-a-brief-in-chat"></a>

## Try a request

Paste this follow-up into the same chat. To start a new request later, use `$intake-task` in Codex or `/intake-task` in Claude Code.

```text
Use intake-task in intake-only mode. Turn the first task into a plan.
Tell me who it helps and how to test it. Keep it in chat.
```

<a id="your-first-pull-request-in-three-steps"></a>
<a id="optional-lark-plugin"></a>

## Choose your setup

| What you want | What you need | Start here |
| --- | --- | --- |
| Plan a change in chat | One signed-in assistant | [Chat setup](#set-up-from-chat) |
| Keep a reviewed change in your project | A configured runtime, worker roles, and project checks | [Local delivery walkthrough](docs/executable-blueprints.md#try-it) |
| Open a reviewed pull request (PR) | A configured runtime and authorization to commit, push, and publish | [Paseo](docs/delivery-handbook.md) · [Herdr and Orca](docs/cli-reference.md#authorize-a-host-pr) |
| Start in a group conversation | A Slack or Lark connection and a delivery host | [Chat plugins](docs/plugins.md) |

Before work starts, Caffeine summarizes the change and tests in a brief. Confirm the brief and specify whether Caffeine may create an issue, commit, push, or open a PR. [Delivery permissions](skills/deliver-task/references/safety-boundaries.md#1-authorization)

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

The tables describe the Git install from `main`. For a prebuilt archive, use the README at your installed tag. [Releases](https://github.com/0xroylee/caffeine/releases)

Choose a runtime during installation or select **Set up later**. Run `caffeine runtime list` to see detected tools and `caffeine runtime link` to set the machine default. Install the runtime and sign in to your model tools separately.

### Choose a runtime

| Runtime | Harnesses | Default or example models | PR branch scope |
| --- | --- | --- | --- |
| [Paseo](docs/delivery-handbook.md#set-up-a-paseo-host) | Claude Code coordinates, Codex builds, Pi reviews by default | Sonnet 5.5 or Opus 5.5, GPT-6.1 Terra or GPT-6 Luna, GPT-6.2 Sol | Same repository or fork |
| [Herdr](docs/runtime-adapter-plan.md#native-claude-code-and-codex-delivery) | Claude Code, Codex or Pi by role | For example, Claude Sonnet, GPT Sol, or the host's configured Pi model | Fresh branch in the issue's repository |
| [Orca](docs/orca.md#switch-a-local-delivery) | Claude Code, Codex or Pi by role | For example, Claude Sonnet, GPT Sol, or the host's configured Pi model | Fresh branch in the issue's repository |

Use Sonnet for native Claude Code review. Unsupported fast mode warns and uses standard speed. Unsupported effort blocks unless the route allows a downgrade. [Model defaults and alternatives](skills/intake-task/references/routes.default.json) · [Configure roles](skills/intake-task/references/routes.md) · [Host capability limits](docs/runtime-adapter-plan.md#native-claude-code-and-codex-delivery)

<a id="what-has-been-tested"></a>

### Built-in Blueprint presets

| Preset | Outcome | Paseo verification | Herdr verification | Orca verification |
| --- | --- | --- | --- | --- |
| `delivery` | Reviewed local change or separately authorized PR | Live GitHub PR. Local delivery tested with a simulated host. | Live local delivery and PR workflow with a local Git remote and file publisher. GitHub tested with a controlled double. | Tested with a controlled double |
| `review` | Read-only review report | Tested with simulated hosts | Tested live through a linked default | Tested with a controlled double |
| `triage` | Read-only ticket recommendation | Tested with simulated hosts | Tested live through a linked default | Tested with a controlled double |

Review and triage use a selected or linked runtime. Without a runtime choice, they use Claude directly. Pass `--direct` to select that path explicitly. [Advisory presets](docs/executable-blueprints.md#review-and-triage)

Save a preset, runtime, and role choices together in a project or personal [named Blueprint](docs/executable-blueprints.md#named-blueprints). From the project root, preview a one-run override to see the runtime, requested roles, and required checks before starting a worker. The preview shows effective role settings when it can resolve them.

```sh
caffeine blueprint preview delivery --repo . --runtime herdr
```

Herdr and Orca require trusted check commands and dedicated worker slots. Caffeine hands the reviewed result to the configured publication plugin. GitHub is the default. [Host setup and test evidence](docs/runtime-adapter-plan.md#native-claude-code-and-codex-delivery) · [Tested runtime versions](docs/runtime-adapter-plan.md#v1-support-targets) · [Publication settings](docs/plugins.md#select-the-publication-plugin)

<a id="everyday-commands"></a>

## Common commands

| To do this | Run |
| --- | --- |
| Check what's installed | `caffeine --version` |
| See the workflow and active jobs in a full build | `caffeine board` |
| See where local runs accumulate or fail | `caffeine board --runs <runs-directory>` |
| Inspect a saved run | `caffeine board --run <run-directory> --snapshot` |
| Run a read-only review using an existing TLA-ts model suite | [TLA review worker brief](docs/executable-blueprints.md#review-tla-ts-models) |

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
- [Warp Open Factory Spec 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/131a6e04ef01c287967a0470a55a9cf48b05b907/SPEC.md) · [Preview and share Caffeine’s review Blueprints](docs/executable-blueprints.md#open-factory-review-blueprints)
- [Lark progress and reports](runtime/lark/README.md#check-progress-and-reports) · [Terminal board](#common-commands) · [Local jobs](docs/runtime-adapter-plan.md#run-local-jobs)
- [Review decisions](skills/deliver-task/references/review.md#decide-and-act) · [Screenshots and recordings](skills/deliver-task/references/review.md#visible-ui-captures) · [Budgets](skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)
- [Project settings](skills/intake-task/references/repo-config.md) · [Feature map](docs/feature-map.md) · [Brand kit](brand/README.md)

For a confirmed brief, use `/deliver-task` in Claude Code, `$deliver-task` in Codex, or `/skill:deliver-task` in Pi.

<a id="set-up-a-product-project"></a>

For scripted project setup, run `node scripts/setup-project.mjs /path/to/project` from a persistent Caffeine checkout with a signed-in Codex CLI. [Setup script](scripts/setup-project.mjs)

### Work with skills and benchmarks

<a id="update-the-readme"></a>

- `/update-readme Make the setup steps easier to follow`. [README skill](skills/update-readme/SKILL.md)
- <a id="create-or-improve-a-skill"></a>`/author-skill Improve intake-task so a status question stays in chat`. [Authoring guide](skills/author-skill/SKILL.md)
- <a id="review-a-skill"></a>`/review-skill Review skills/intake-task for how it handles dependent questions`. [Review guide](skills/review-skill/SKILL.md)
- <a id="label-a-pull-request"></a>`/label-pr-by-area Suggest labels for <PR URL>`. [Labeling guide](skills/label-pr-by-area/SKILL.md)
- <a id="try-a-workflow-comparison"></a><a id="harvest-a-benchmark-task"></a>[Compare two skill versions](CONTRIBUTING.md#benchmark-two-versions-of-a-skill) · [Harvest a benchmark task](CONTRIBUTING.md#harvest-a-benchmark-task)

## Contributing

See the [contribution guide](CONTRIBUTING.md) for source builds, checks, and releases. For changes to recovery, run `bun run test:recovery` from the repository root to test Paseo and Herdr.
