<h1 align="center" id="caffeine">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/lockup-dark.svg">
    <img src="brand/logo/lockup.svg" alt="Caffeine" width="340">
  </picture>
</h1>

<p align="center"><strong>Keep your workflow. Build for 100×.</strong></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#blueprint">Blueprint</a> ·
  <a href="#benchmark">Benchmark</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#references">References</a> ·
  <a href="https://github.com/0xroylee/caffeine/releases">Releases</a>
</p>

<a id="what-you-get"></a>
<a id="features"></a>
<a id="why-coffee-bean"></a>
<a id="why-coffee-bean-factory"></a>
<a id="why-caffeine"></a>

Give Caffeine a task or a GitHub issue. Once you approve the brief, a coding agent makes the change. Caffeine runs your project's checks and asks a different agent to review the diff. Keep the change in your checkout or authorize a pull request.

Save your workflow as a **Blueprint** and run it locally on Paseo, Herdr, or Orca. You choose the model for each role. To try a different model, use **Benchmark** to compare it on the same tasks and **Upgrade** to adopt it for future runs.

<a id="workflows"></a>
<a id="components"></a>
<a id="components-and-terms"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/core-workflow-dark.svg">
    <img src="brand/social/core-workflow.svg" alt="Blueprint defines how to work. Benchmark compares results. Upgrade applies improvements to the next Blueprint." width="360">
  </picture>
</p>

<a id="on-demand-invocation"></a>
<a id="install-on-a-paseo-host"></a>
<a id="set-up-from-chat"></a>

## Quick start

### 1. Install Caffeine

Open **Codex** or **Claude Code** in your project or an empty folder. Paste this prompt into chat.

```text
Set up Caffeine for this assistant using this guide.
https://github.com/0xroylee/caffeine/raw/main/docs/install-workdesk.md
Ask before changing my project. Then suggest a first task in chat.
```

Caffeine installs for the assistant you’re using. Review its numbered suggestions for your project. Reply `Apply all`, `Only 1 and 3`, or `Skip all`. You’ll get a suggested first task even if you skip all edits. [Setup guide](docs/install-workdesk.md)

<a id="3-try-a-brief-in-chat"></a>
<a id="try-a-request"></a>

### 2. Run intake

Paste this into the same chat. You can replace “the task you suggested” with a request or an issue URL.

```text
Use intake-task in intake-only mode for the task you suggested.
Ask me about anything that changes the scope. Draft a brief with the goal,
what will change, and how we’ll verify it. Keep it in chat and stop for my approval.
```

You should see a brief you can revise without changing files or creating an issue. In a new chat, start with `$intake-task` in Codex or `/intake-task` in Claude Code.

<a id="your-first-pull-request-in-three-steps"></a>
<a id="optional-lark-plugin"></a>
<a id="choose-your-setup"></a>

To build, choose a [runtime](#supported-runtimes-and-models) and confirm the brief. For a [local change](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr), tell Caffeine which checks to run. For a [pull request](docs/delivery-handbook.md), specify whether the agent may create an issue, commit, push, or open the PR.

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

## FAQ

### What does 100× mean?

Our goal is to help one developer ship 100× more work. For example, one agent can triage a bug while another builds a feature and a third reviews an unrelated pull request. Your actual speedup depends on how much work can [run in parallel](skills/deliver-task/references/kickoff.md#parallel-units).

### Can I start with the workflow I already have?

Yes. Keep your repo, tests, and coding agents. Start with the [review preset](#built-in-blueprint-presets) to check a diff against a brief without editing files. When you want agents to build changes too, use `delivery` with your existing project checks.

### How do I edit the workflow or try a new model?

Edit `.caffeine/factory.yaml` to add a check, change the runtime, or save a [named Blueprint](docs/executable-blueprints.md#named-blueprints). To try a new model for one task, ask for it in the brief. To make it the default for builds, set `harness.model` in [`.caffeine/workers/build/worker.md`](skills/intake-task/references/repo-config.md). After committing, run `caffeine route ls --repo .` to check which model each role will use.

### How can I reduce token use?

Caffeine gives each worker a focused brief and sends only new information when that worker resumes. Set a [fresh-token cap](skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts) to budget uncached input and output across builds, reviews, and fixes. Only you can raise a cap you set.

### Does every agent load every skill?

Each role starts with its [default skills](skills/intake-task/references/skill-policy.json). Caffeine loads others on demand, such as a screenshot skill when a reviewer needs visual evidence. It skips skills already loaded in that worker’s session.

### Can I limit which MCP tools a worker uses?

Yes. Caffeine starts each assignment with zero task-specific MCP servers and adds access only for authorized work, such as updating an issue. Some launchers also expose inherited tools. If you need a strict allowlist, Caffeine [checks what the worker can access](skills/deliver-task/references/worker-context.md#apply-the-limit-at-launch) before handing over the task.

### How do I know whether a change is worth keeping?

Use [Benchmark](#benchmark) to replay the same tasks with both Blueprints. Compare quality, regressions, fresh tokens, and time. A faster version that breaks a test fails the comparison. [Upgrade](docs/benchmark-upgrade.md#compare-and-adopt) can apply a qualifying version to future runs with your approval or automatically under your team’s policy.

### Which runtimes can I use?

You can run local deliveries and prompt trials on [Paseo, Herdr, or Orca](#supported-runtimes-and-models). Run `caffeine runtime list` to see what's installed. Comparing different workers in a Blueprint trial requires Paseo.

### Do I need a separate agent to coordinate the work?

No. For local delivery, Caffeine starts the workers, runs checks, and keeps track of what finished. If a run stops, `caffeine delivery resume --run DIR` picks up where it left off.

On Paseo, add `--coordination agent` to `caffeine delivery start` or `caffeine blueprint run delivery` to have an agent direct local work. Tickets from the managed queue and pull requests from forks use a coordinator. For a manual pull request from a branch in the same repository, use the controller with a confirmed `--pr-handoff` file.

<a id="how-it-works"></a>
<a id="default-delivery-path"></a>
<a id="delivery-loop"></a>

## Blueprint

A **Blueprint** defines the stages of a task and when to move on. The built-in `delivery` Blueprint requires checks and an independent review at each checkpoint. A failed check sends the change back to the builder. If a review report goes missing, Caffeine can request it again on the same code.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/delivery-loop-dark.svg">
    <img src="brand/social/delivery-loop.svg" alt="Plan, build, check and review each checkpoint. Fix failures and rerun checks. Missing evidence returns to review. Deliver after the final pass." width="520">
  </picture>
</p>

After the final review passes, Caffeine returns the local change or opens a pull request with your permission.

<details>
<summary>How local delivery works</summary>

Paseo, Herdr, and Orca host the agents. Caffeine uses the same controller on all three to assign work and track which version of the code passed each check.

```mermaid
flowchart LR
    B[Blueprint] --> C[Caffeine controller]
    C <-->|Jobs and results| R[Paseo, Herdr or Orca]
    C -->|Checks and review pass| D[Reviewed local diff]
```

If a reviewer disconnects after your tests pass, Caffeine can reuse the test results when you resume. If the code changes, the checks and review have to run again.

[See the full architecture](docs/architecture.md#where-caffeine-sits)

</details>

### Example of a QA stage

Suppose a greeting must use the customer’s name. In the [example factory](tests/runtime/workers/qa-factory.yaml), the `quality` stage runs the project’s `greeting` check. A pass moves the change to independent review. A failure sends it to repair, then back through the checks.

```yaml
quality:
  worker: coordinator-long
  displayName: Greeting QA
  prompt: Verify the greeting.
  to: [{when: pass, stage: inspect}, {when: fail, stage: repair}]
  x-caffeine: {action: qa, check: greeting}
```

This is one entry under `blueprint.stages`. Follow the [project setup example](docs/executable-blueprints.md#preview-a-custom-delivery) to register the check. To see your own committed workflow with Herdr selected for one run, preview it from the project root.

```sh
caffeine blueprint preview delivery --repo . --runtime herdr
```

Look for `checks` in the preview. A pass leads to `review` in the default workflow or `quality` in the example. Preview starts no workers.

<details>
<summary>See a real delivery and how to read a run</summary>

<a id="how-to-read-a-run"></a>

Each run records the brief, the checks that ran, and the Git tree the reviewer inspected. When you resume, Caffeine keeps the original runtime and coordination settings. [Read a run](docs/delivery-handbook.md#from-request-to-pr) · [Recovery](docs/delivery-handbook.md#check-progress)

In [issue #182](https://github.com/0xroylee/caffeine/issues/182), we wanted to shorten a command without breaking existing scripts. Reviewers found that a warning could stop the old command from running. After the fix, a reviewer checked both names with the same inputs. [PR #183](https://github.com/0xroylee/caffeine/pull/183) passed review and merged.

[Delivery workflow](docs/executable-blueprints.md) · [Review decisions](skills/deliver-task/references/review.md#decide-and-act)

</details>

### Built-in Blueprint presets

| Name | Description | Purpose |
| --- | --- | --- |
| `delivery` | Plans, implements, checks, and reviews a confirmed change. | Get a reviewed local change or an authorized PR. |
| `review` | Compares a diff with a brief without editing files. | Find defects and missing evidence before merging. |
| `triage` | Investigates a ticket and reports what it finds. | Decide the next step before starting implementation. |

Save a preset, runtime, and role choices as a [named Blueprint](docs/executable-blueprints.md#named-blueprints). [Review and triage](docs/executable-blueprints.md#review-and-triage) use the selected or linked runtime. If neither is set, they run Claude directly.

<a id="benchmark-and-upgrade-loop"></a>
<a id="try-a-workflow-comparison"></a>
<a id="harvest-a-benchmark-task"></a>

## Benchmark

Would asking reviewers to trace retries help them catch duplicate writes? Benchmark runs the current Blueprint and a candidate on the same tasks, then compares scores, defects, regressions, token use, and elapsed time.

Put the extra review instructions in `guidance.txt`. With a [suite, trusted runner, and team policy](docs/benchmark-upgrade.md#host-policy) in place, preview the comparison before starting a trial.

```sh
caffeine upgrade propose --stage review --prompt-file guidance.txt --output candidate.json
caffeine bench preview --policy /path/to/team-policy.json --candidate candidate.json
```

Three tasks with two samples per version take **12 runs**. Preview shows this count and whether automatic promotion is enabled. Set `autoPromote` to `false` in the policy if you want to decide after seeing the results.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/benchmark-upgrade-loop-dark.svg">
    <img src="brand/social/benchmark-upgrade-loop.svg" alt="Propose a change and compare both versions on the same tasks. Keep the current Blueprint unless the change meets policy and is approved." width="520">
  </picture>
</p>

[Upgrade](docs/benchmark-upgrade.md#compare-and-adopt) can adopt the new version for future runs if it meets [your project's policy](docs/benchmark-upgrade.md#host-policy) and you approve it or enable automatic adoption. Runs in progress keep their original Blueprint. You can [roll back](docs/benchmark-upgrade.md#status-rollback-and-retries) later.

<a id="works-with"></a>
<a id="where-the-agents-run"></a>

<a id="choose-a-runtime"></a>
<a id="what-has-been-tested"></a>

## Supported runtimes and models

A **runtime** hosts the workers. Use `caffeine runtime link` to choose a default, or select **Set up later** during installation.

| Runtime | Local delivery | PR branches |
| --- | --- | --- |
| <img src="https://paseo.sh/favicon.svg" width="24" height="24" alt=""> [Paseo](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) | Agent sessions in a Paseo workspace. Optional [coordinator agent](#do-i-need-a-separate-agent-to-coordinate-the-work) | Same-repository branch via the controller, or fork via a coordinator agent |
| <img src="https://raw.githubusercontent.com/herdrdev/herdr/fc0f99a5c54e40e60270c4f91c20ebaef03bb924/assets/logo.svg" width="24" height="24" alt=""> [Herdr](docs/runtime-adapter-plan.md#native-claude-code-and-codex-delivery) | Dedicated terminal panes | Fresh branch in the issue's repository |
| <img src="https://orca.dev/icon.png" width="24" height="24" alt=""> [Orca](docs/orca.md#switch-a-local-delivery) | Reserved terminal slots in a dedicated profile | Fresh branch in the issue's repository |

The local controller needs [trusted check commands](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr). On Paseo, pass `--checks FILE` with a file outside the checkout or register the commands on the host. Herdr and Orca also need dedicated worker slots.

On all three runtimes, a manual delivery Blueprint can publish a fresh same-repository branch after independent review. Supply `--pr-handoff FILE` with the confirmed issue and permission to commit, push and open a PR. The controller uses the checks registered for the checkout. [Authorize a host PR](docs/cli-reference.md#authorize-a-host-pr)

If you use v0.3.0, [build this checkout](CONTRIBUTING.md#build-from-source) to try the shared controller on Paseo.

An **AI harness** runs the model and gives it tools. Install and sign in to each harness you use. These examples come from Caffeine’s [default routes](skills/intake-task/references/routes.default.json).

| AI harness | Example models | Typical role |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/lobehub/lobe-icons/c71762f85b4eb965f369de91a1063cd5cebbd623/packages/static-svg/icons/claudecode-color.svg" width="24" height="24" alt=""> [Claude Code](https://code.claude.com/docs/en/quickstart) | <img src="https://claude.com/icon.svg" width="18" height="18" alt=""> Claude Sonnet 5.5, Opus 5.5 | Coordinate and plan |
| <img src="https://raw.githubusercontent.com/lobehub/lobe-icons/c71762f85b4eb965f369de91a1063cd5cebbd623/packages/static-svg/icons/codex-color.svg" width="24" height="24" alt=""> [Codex](https://developers.openai.com/codex/cli/) | <img src="https://developers.openai.com/favicon.png" width="18" height="18" alt=""> GPT-6.1 Terra, GPT-6 Luna | Implement and fix |
| <img src="https://pi.dev/favicon.svg" width="24" height="24" alt=""> [Pi](https://pi.dev/) | <img src="https://developers.openai.com/favicon.png" width="18" height="18" alt=""> GPT-6.2 Sol, GPT-6.3 Astra | Review independently |

Use Sonnet for native Claude Code review. See [role configuration](skills/intake-task/references/routes.md) and [tested runtime combinations](docs/runtime-adapter-plan.md#blueprint-verification).

<a id="everyday-commands"></a>
<a id="common-commands"></a>

## Commands

These tables list command names for a full installation. For required arguments and examples, see the [CLI reference](docs/cli-reference.md#commands). Minimal builds omit reporting and messaging. Core-only builds include reporting.

### Installation and routing

| Command | Description |
| --- | --- |
| `caffeine --help` | List commands and usage. |
| `caffeine --version` | Show the installed version and commit. |
| `caffeine where` | Print the installation directory. |
| `caffeine update` | Update a Git install, rebuild the CLI, and link new skills. |
| `caffeine runtime list` | Show detected runtimes, versions, and the current default. |
| `caffeine runtime link` | Choose a default runtime or defer setup. |
| `caffeine runtime check` | Check whether the selected runtime supports an operation without starting a worker. |
| `caffeine route ls` | Inspect the harness, model, and effort for each role. |
| `caffeine route pin` | Save the resolved role settings for a run. |
| `caffeine route pick` | Select a candidate from the pinned routes and flag required approvals. |
| `caffeine route verify` | Check a worker’s actual settings against the expected route. |

### Blueprints and delivery

| Command | Description |
| --- | --- |
| `caffeine blueprint list` | List presets, named Blueprints, and triggers. |
| `caffeine blueprint preview` | Inspect stages, routes, and checks before starting work. |
| `caffeine blueprint run` | Start a delivery, review, triage, or named workflow. |
| `caffeine delivery start` | Start a reviewed change from a confirmed brief and task file. |
| `caffeine delivery status` | Show the current stage, remaining budget, and any Paseo worker waiting for permission. |
| `caffeine delivery resume` | Continue the saved run with the same runtime and coordination settings. |
| `caffeine delivery correct` | Give the local controller a brief describing what to fix after review. |
| `caffeine heartbeat tick` | Check the coordinator once and notify the starting session if the coordinator’s state changed. |
| `caffeine heartbeat run` | Repeat the tick at a set interval until the run ends or the loop expires. |
| `caffeine checkpoint save` | Save a progress snapshot for a run. |
| `caffeine checkpoint show` | Read the latest saved snapshot. |
| `caffeine board` | Show the workflow, active jobs, and performance. Use `--run DIR --snapshot` for one run. |

### Workers and integrations

The four workflow commands below are for a [Paseo coordinator agent](skills/deliver-task/references/runtime.md#paseo-agent-coordination). Each takes `--run DIR` and `--settings FILE`. The local controller handles these steps for you.

| Command | Description |
| --- | --- |
| `caffeine job start` | Start a worker from a brief, such as the [TLA-ts review](docs/executable-blueprints.md#review-tla-ts-models). |
| `caffeine job list` | List local jobs and their runtimes. |
| `caffeine job status` | Inspect a job and its worker. |
| `caffeine job send` | Send a follow-up to the same worker. |
| `caffeine job resume` | Reconnect to a saved job. |
| `caffeine workflow init` | Initialize the coordinator’s workflow from a checkpoint list. |
| `caffeine workflow current` | Read the current assignment and recovery guidance. |
| `caffeine workflow advance` | Record a decision and compute the next stage. |
| `caffeine workflow escalate` | Request a stronger route for an eligible correction. |
| `caffeine plugin slack listen` | Start the Slack listener. |
| `caffeine plugin lark listen` | Start the Lark listener. |

### Benchmarks, upgrades, and reports

Older scripts may use the deprecated `benchmark` alias for `bench`.

| Command | Description |
| --- | --- |
| `caffeine bench init` | Add missing starter scorers and factory settings. |
| `caffeine bench check` | Validate scorer, suite, and task files. |
| `caffeine bench harvest` | Turn a merged PR and its issue into a draft benchmark task. |
| `caffeine bench preview` | Show the trial count, runner, and promotion settings. |
| `caffeine bench run` | Run matched trials and save the results. Policy can enable automatic adoption. |
| `caffeine bench compare` | Check saved trial results against the current suite and runner. |
| `caffeine upgrade propose` | Create a candidate Blueprint with new stage guidance. |
| `caffeine upgrade compare` | Run the comparison and apply the team’s promotion policy. |
| `caffeine upgrade adopt` | Activate an eligible candidate using verified local evidence. |
| `caffeine upgrade status` | Show the active version and rollback history. |
| `caffeine upgrade rollback` | Restore a saved version for future runs. |
| `caffeine score --pr N` | Grade a pull request against a scorer rubric. |
| `caffeine score report` | Summarize saved PR scores. |
| `caffeine performance import` | Import a matched trial for reporting. |
| `caffeine performance report` | Compare saved performance samples by model. |

<a id="installation-and-cost"></a>
<a id="usage-and-permissions"></a>
<a id="recovery"></a>
<a id="troubleshooting"></a>
<a id="build-on-caffeine"></a>
<a id="advanced-documentation"></a>

## Documentation

| Topic | Caffeine guides |
| --- | --- |
| Getting started | [Install in chat and try a task](docs/install-workdesk.md) · [Open your first pull request](docs/delivery-handbook.md) |
| Workflows | [Delivery, review, and triage](docs/executable-blueprints.md) · [Preview and share review Blueprints](docs/executable-blueprints.md#open-factory-review-blueprints) |
| Performance | [Benchmark, adoption, and rollback](docs/benchmark-upgrade.md) · [Model performance and routing](docs/model-performance.md) · [Planning trial results](docs/planning-trial.md) |
| Runtimes | [Local delivery](docs/runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) · [Paseo PR setup](docs/delivery-handbook.md#set-up-a-paseo-host) · [Orca setup](docs/orca.md) |
| Integrations | [Slack and Lark](docs/plugins.md) · [Plugin contract](docs/plugin-contract.md) |
| Troubleshooting | [CLI commands, costs, and recovery](docs/cli-reference.md) · [Bug FAQ](docs/bug-faq.md) |
| Project | [Architecture](docs/architecture.md) · [Feature map](docs/feature-map.md) · [Release notes](docs/updates.md) |

## References

- <a id="set-up-a-product-project"></a>[Scripted project setup](scripts/setup-project.mjs)
- [Project settings](skills/intake-task/references/repo-config.md)
- [Delivery permissions](skills/deliver-task/references/safety-boundaries.md#1-authorization)
- [Run budgets](skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)
- [Review decisions](skills/deliver-task/references/review.md#decide-and-act)
- [Screenshots and recordings](skills/deliver-task/references/review.md#visible-ui-captures)
- [Lark progress and reports](runtime/lark/README.md#check-progress-and-reports)
- [Brand kit](brand/README.md)
- [Warp Open Factory Spec 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/131a6e04ef01c287967a0470a55a9cf48b05b907/SPEC.md)

## Contributing

See the [contribution guide](CONTRIBUTING.md) for source builds, checks, and releases. For recovery changes, run `bun run test:recovery` from the repository root. For Herdr and Orca recovery cases, also run `bun test ./tests/runtime/workers/turn-host.test.ts -t 'recovery case'`.
