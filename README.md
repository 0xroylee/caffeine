<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-hero-dark.svg">
  <img src="brand/social/readme-hero.svg" alt="Coffee Bean Factory. Requests in. Reviewed pull requests out." width="100%">
</picture>

Coffee Bean Factory turns your request into a tested, independently reviewed pull request (PR) using AI coding agents you already work with.

[Quick start](#quick-start) · [Choose your setup](#choose-your-setup) · [Supported runtimes and models](#supported-runtimes-and-models) · [FAQ](#faq) · [Troubleshooting](#troubleshooting)

<a id="what-you-get"></a>
<a id="features"></a>

<a id="why-coffee-bean"></a>

## Why Coffee Bean Factory

| | |
| --- | --- |
| <img src="brand/mascot/crew/sketch.svg" width="72" alt=""> | **Agree on the result first.** Describe a change in Claude Code, Codex, or Lark. Bean reads your project and asks about open decisions. You confirm a short brief that says what to change and how to test it. |
| <img src="brand/mascot/crew/scout.svg" width="72" alt=""> | **Get a second opinion.** A separate agent reviews the exact version that passed your project's checks. If the reviewer shows that a requirement is broken, Bean works on a fix and repeats the checks and review. |
| <img src="brand/mascot/crew/bean.svg" width="72" alt=""> | **Pick up where you left off.** Check progress from chat or the terminal. If a reply goes missing, Bean can resume the same run without starting a second one. |

In [PR #41](https://github.com/0xroylee/coffee-bean/pull/41), the first review found two problems. One correction fixed both. The second review passed, and Bean returned the PR link to the original Lark thread.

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

The installer downloads Coffee Bean Factory to `~/.coffee-bean`. Keep this folder in place because both assistants link to its skills and worker profiles. The installer adds `bean` to `~/.local/bin`. If Bun is missing, npm downloads a temporary copy to build the commands.

[Other install options](#install-options) include a single assistant, a clone, and a prebuilt release.

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean/main/install.sh | sh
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
| Keep a reviewed change in my checkout | A configured Paseo host or Herdr with an implementer and one to three Pi reviewers | [Ask for local delivery on Paseo](docs/delivery-handbook.md#try-a-small-issue) or [set up Herdr](docs/runtime-adapter-plan.md#deliver-a-local-change-with-herdr) |
| Start from a group conversation | Lark listener and Paseo for delivery | [Connect a Lark group](automation/coffee-bean/lark/README.md#install-the-listener) |

Already have a configured host? Start a new request with `$intake-task` in Codex or `/intake-task` in Claude Code. Paste a GitHub issue URL and ask for a brief. The [first PR walkthrough](docs/delivery-handbook.md#try-a-small-issue) shows what to confirm.

<a id="default-delivery-path"></a>

## How it works

```mermaid
flowchart TD
    Request["You describe the change"] --> Brief["Bean drafts a brief"]
    Brief --> Confirm["You confirm the brief"]
    Confirm -->|Brief only| Done["Stop in chat"]
    Confirm -->|Implementation| Tests["Reuse or generate acceptance tests"]
    Tests --> Build["An agent builds or fixes the change"]
    Build --> Checks["Run project checks"]
    Checks -->|Fail| Build
    Checks -->|Pass| Review["A separate agent reviews the change"]
    Review -->|Blocker| Build
    Review -->|Pass| Result["Reviewed local changes or authorized PR"]
```

One agent, the coordinator, plans the work. It can make the change itself or assign it to another agent. The brief can [define supported cases and cap review rounds](docs/executable-blueprints.md#policy). When existing checks could miss a required outcome, the coordinator [writes a focused test](automation/coffee-bean/skills/deliver-task/references/acceptance.md) and runs it against the starting version when the entry point is available. Reviewers check the same version. If required evidence is missing or the budget runs out, Bean reports what still needs attention. [Detailed workflow and review rules](docs/delivery-handbook.md#from-request-to-pr)

<a id="components"></a>

### Where the agents run

```mermaid
flowchart TD
    Chat["Claude Code or Codex"] --> Bean["Coffee Bean Factory"]
    Lark["Lark listener"] --> Managed["Bean on Paseo"]
    Bean --> Managed
    Bean --> Local["Bean on Herdr"]
    Managed --> Agents["Claude Code, Codex, Pi, or OpenCode"]
    Local --> Pi["Pi builder and Pi reviewer"]
    Agents --> PR["GitHub PR"]
    Agents --> Diff["Local changes"]
    Pi --> Diff
```

<a id="works-with"></a>

## Supported runtimes and models

| Layer | What Coffee Bean Factory works with |
| --- | --- |
| **Runtimes** | [Paseo](https://paseo.sh) runs PR delivery, Lark delivery, local reviews, and jobs. [Herdr](https://herdr.dev) runs local Pi reviews and opt-in Pi jobs. |
| **Coding agents** | Claude Code, Codex, Pi, and OpenCode run tools and work with files. Start a chat request in Claude Code or Codex. |
| **Models** | Models reason about your code. Claude runs through Claude Code, GPT through Codex or Pi, and DeepSeek or GLM through OpenCode. OpenCode route verification is tested on fixtures only. |

A **route** selects an agent, model, and reasoning effort for a role. The default Paseo workflow uses these accounts.

| Role | Agent | Default model | Sign in with |
| --- | --- | --- | --- |
| Coordinate and plan | Claude Code | Claude Sonnet 5.5 for short runs, Opus 5.5 for long runs and planning | Claude account with model access |
| Build and fix when delegated | Codex | GPT-6.1 Terra, or GPT-6 Luna for mechanical edits | ChatGPT with Codex access |
| Review independently | Pi | GPT-6.2 Sol through `openai-codex` | ChatGPT with Codex access, signed in through Pi |

Check the [complete defaults and alternatives](automation/coffee-bean/skills/intake-task/references/routes.default.json) or [configure roles](automation/coffee-bean/skills/intake-task/references/routes.md). The Paseo coordinator requires Claude Code.

<a id="what-has-been-tested"></a>

**What has been tested?** Supervised runs delivered [issue #17 as PR #21](https://github.com/0xroylee/coffee-bean/pull/21) and [a Lark request as PR #41](https://github.com/0xroylee/coffee-bean/pull/41) with one host recovery. Fully unattended delivery remains unverified. [Runtime tests](docs/runtime-adapter-plan.md#v1-support-targets) cover specific versions on Apple silicon macOS. Herdr tests used a local model simulator. Other platforms and versions need separate verification.

<a id="everyday-commands"></a>

## Common commands

Run the repository checks from the project you want to change.

| Command | What to expect |
| --- | --- |
| `bean where` | Path to the Coffee Bean Factory installation |
| `bean update` | Updates a Git installation, rebuilds commands, and links new skills |
| `bean blueprint preview --repo .` | Inspect the [executable workflow](docs/executable-blueprints.md) and check its configuration before starting a worker |
| `bean workflow paseo` | Advance a managed workflow or [recover a failed checkpoint](docs/model-performance.md#recover-a-failed-checkpoint) using verified evidence |
| `bean delivery` | Start, inspect, resume or correct a [local Herdr delivery](docs/runtime-adapter-plan.md#deliver-a-local-change-with-herdr) |
| `bean board --view performance` | Compare delivery and coding trial outcomes by model. [Metrics and opt-in adaptive routing](docs/model-performance.md) |
| `bean performance import FILE` / `bean performance report` | Import a matched trial or read the saved results without changing model defaults |
| `bean board` | Terminal view of the workflow, active workers, and local jobs |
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

**Can I change the reviewer model?** Yes. Ask for the model in the brief or set a [project default](automation/coffee-bean/skills/intake-task/references/repo-config.md). Use `bean route ls --repo . --check` to check committed project defaults against Paseo. A change requested only in chat applies to that task.

**Can I skip GitHub?** Keep a draft in chat or use [local Herdr delivery](docs/runtime-adapter-plan.md#deliver-a-local-change-with-herdr). Managed PR delivery uses a GitHub issue as the task record. You can also ask for design only or review only.

**Can Bean publish or merge my changes?** Name each action you authorize in the brief, including commit, push, and PR creation. You can authorize a merge after review. A separate rule allows certain low-risk PRs into the `integration` branch without explicit merge approval. Deployment needs explicit permission each time. [Full merge conditions](automation/coffee-bean/skills/deliver-task/references/safety-boundaries.md#1-authorization)

### Recovery

**What if I lose the reply or the host restarts?** In the original chat, say “Check the status of the same issue and continue the existing run.” Repeating the same confirmation resumes the recorded run. [Check progress](docs/delivery-handbook.md#check-progress)

**What if a reviewer finds a problem?** Bean addresses demonstrated blockers and runs the checks again. Suggestions can stay open. [Read review priorities](docs/delivery-handbook.md#read-review-priorities)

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
- **From a clone.** Run `git clone https://github.com/0xroylee/coffee-bean.git && cd coffee-bean && ./install`. Keep the checkout in place.
- **Stable archive.** Extract `coffee-bean-node.tar.gz` from [Releases](https://github.com/0xroylee/coffee-bean/releases) into a permanent folder. Run `./install` there with Node.js 24 or later. To upgrade or roll back, verify the chosen archive with `shasum -a 256 -c SHA256SUMS` in the download directory. Move the old installation aside, extract into the same path and rerun `./install`. This keeps files removed between versions out of the new installation.

Run `bean --version` to see the installed version and short commit. Git installations show `dev` and track their branch through `bean update`. A published archive shows its release version, such as `v0.1.0`, and stays there until you replace it.
- **Earlier installations.** Run `skill-mono update` once to install `bean`.

</details>

<a id="build-on-coffee-bean"></a>

## Advanced documentation

- [Architecture and components](docs/architecture.md) · [Delivery handbook](docs/delivery-handbook.md) · [Release notes](docs/updates.md)
- [Lark progress and reports](automation/coffee-bean/lark/README.md#check-progress-and-reports) · [Terminal board](automation/coffee-bean/lark/README.md#open-the-terminal-board) · [Local jobs](docs/runtime-adapter-plan.md#run-local-jobs)
- [Review decisions](automation/coffee-bean/skills/deliver-task/references/review.md#decide-and-act) · [Screenshots and recordings](automation/coffee-bean/skills/deliver-task/references/review.md#visible-ui-captures) · [Budgets](automation/coffee-bean/skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)
- [Project settings](automation/coffee-bean/skills/intake-task/references/repo-config.md) · [Feature map](docs/feature-map.md) · [Contribution guide](CONTRIBUTING.md) · [Brand kit](brand/README.md)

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
