# Caffeine CLI reference

For a guided install, [start in Codex or Claude Code](../README.md#quick-start). To install from a terminal, follow the steps below.

[Install options](#install-options) · [Commands](#commands) · [Accounts and permissions](#faq) · [Troubleshooting](#troubleshooting)

## Install from a terminal

The default installer links both assistants. To install for one, see [install options](#install-options) first.

### 1. Check your tools

Use a Unix shell with `sh`, `curl`, Git, and [Node.js](https://nodejs.org/en/download) 24 or later with npm. Sign in to either [Claude Code](https://code.claude.com/docs/en/quickstart) or [Codex](https://developers.openai.com/codex/cli/). See [tested environments](../README.md#what-has-been-tested) for platform limits.

```sh
curl --version
git --version
node --version
npm --version
```

Each command should print a version. Check that Node reports `v24` or newer.

<a id="2-install-and-verify-caffeine"></a>

### 2. Install and verify Caffeine

The installer downloads Caffeine to `~/.caffeine`. Keep this folder in place because both assistants link to its skills and worker profiles. The installer adds `caffeine` to `~/.local/bin`. If Bun is missing, npm downloads a temporary copy to build the commands.

[Other install options](#install-options) include a single assistant, a clone, and a prebuilt release.

```sh
curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh
```

When you see `Caffeine is ready`, check the installation in the same terminal.

```sh
caffeine where
caffeine --help
```

Expect the full path to your Caffeine folder, then a list of commands starting with `Usage: caffeine update`. If the shell can't find `caffeine`, [add it to your PATH](#troubleshooting).

For a manual same-repository PR, continue with [Authorize a host PR](#authorize-a-host-pr). For the managed Paseo queue, follow [Paseo host setup](delivery-handbook.md#set-up-a-paseo-host). To try Caffeine with one assistant first, use the chat example below.

### 3. Try a brief in chat

Open a new assistant session in a project with a `README.md`. Paste the example for your assistant into chat.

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

### Install options

- **npm or Bun.** On macOS or Linux with Node.js 24+, run a command against the minimal release from your project directory. [npm package guide](../scripts/npm/README.md)

  ```sh
  npx getcaffeine@latest blueprint list
  bunx getcaffeine@latest blueprint list
  ```

  To link the command and skills, replace `blueprint list` with `install [codex|claude|all]`. `install` defaults to both assistants and uses a new directory at `~/.caffeine` or `CAFFEINE_HOME`. After linking, run `caffeine --version`.

- **One assistant.** Append `-s -- codex` or `-s -- claude` after `sh` in the install command. Use the same name for updates, such as `caffeine update codex`.
- **Custom location.** Replace the final `sh` with `CAFFEINE_HOME=/path/to/folder sh`.
- **From a clone.** Run `git clone https://github.com/0xroylee/caffeine.git && cd caffeine && ./install`. Keep the checkout in place.
- **Minimal release.** For a fresh install with Node.js 24+, curl and tar, use the command below once the [latest release](https://github.com/0xroylee/caffeine/releases/latest) includes `caffeine-node-minimal.tar.gz`. It checks the download against the release checksum before extracting it. No source build is required. Append `codex` or `claude` to select one host. The minimal CLI keeps delivery, all three runtimes, jobs, checkpoints, Blueprint, Benchmark and Upgrade. Use `caffeine checkpoint show --run DIR` for progress. Choose the full release for the board, performance reports or chat plugins.

  ```sh
  curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh | sh -s -- --minimal
  ```

- **Manual archive install.** Download `caffeine-node.tar.gz` (full) or `caffeine-node-minimal.tar.gz` and the matching `SHA256SUMS` from [Releases](https://github.com/0xroylee/caffeine/releases). Verify the selected archive, replacing the filename below for minimal. Extract it into a permanent folder and run `./install` there with Node.js 24 or later. Both archives include skills, worker profiles and guides. Links to omitted files open the matching GitHub revision. Use a clone for development.

  ```sh
  archive=caffeine-node.tar.gz
  awk -v file="$archive" '$2 == file' SHA256SUMS | shasum -a 256 -c -
  ```

- **Upgrade or roll back a prebuilt install.** Move the old installation aside, extract the verified version into the same path and rerun `./install`.
- **Earlier installations.** Run `skill-mono update` once to install `caffeine`.

Run `caffeine --version` to see the installed version and short commit. Git installations show `dev` and track their branch through `caffeine update`. A published archive shows its release version, such as `v0.1.0`, and stays there until you replace it.

## Upgrade an existing installation

Coffee Bean Factory is now Caffeine. For a Git installation, run `bean update` once from your usual terminal. If you installed for one assistant, add `codex` or `claude` after `update`. Check `caffeine --version` and `caffeine where`. Keep your existing checkout in place. Existing `bean` links still work. Fresh installs add only `caffeine`.

On a fresh interactive install, choose Paseo, Herdr, Orca or Set up later. Set `CAFFEINE_RUNTIME` to `paseo`, `herdr`, `orca` or `later` to answer in an unattended install. Without an answer or terminal, setup is deferred until you link a runtime. Updates preserve your choice.

A new delivery started with `caffeine blueprint run delivery` checks the command line first, followed by the task, selected Blueprint, committed repository preference, linked machine default and sole installed runtime. With multiple runtimes installed and no choice, the command exits 3, lists them and points to `caffeine runtime link NAME`. With none installed and no choice, it exits 3 and reports that none were found. Local runs default to the controller. On Paseo, pass an external `--checks FILE` or register trusted checks for the checkout. Pass `--coordination agent` to `caffeine blueprint run` or `caffeine delivery start` to use a separate Paseo coordinator for local delivery. Saved runs use their original pins. All three runtimes accept a [confirmed controller handoff](#authorize-a-host-pr) for a fresh same-repository branch. Ready tickets, forks and existing Paseo coordinator runs use the managed handoff.

Use `CAFFEINE_HOME` and `CAFFEINE_REPO` to customize the installer. The old `COFFEE_BEAN_HOME` and `COFFEE_BEAN_REPO` still work. For runtime settings, replace the `COFFEE_` prefix with `CAFFEINE_`. The new names take precedence.

Caffeine reads existing project settings under `.coffee-bean/` and recognizes `x-coffee-bean`. New projects use `.caffeine/` and `x-caffeine`. Keep one settings directory per project. If you rename it, move the entire directory together and commit the change. Existing host settings and saved runs stay in place.


### Authorize a host PR

Use a clean checkout and keep the handoff, trusted checks and run evidence outside it. The checkout boundary includes symlinks and case aliases that resolve into it. Register the checks file for this checkout in the host settings. Herdr and Orca also need dedicated slots. Paseo uses role jobs. After the requester confirms the issue, commit, push and PR scope, save the confirmed permissions.

```json
{
  "repo": "owner/project",
  "issueUrl": "https://github.com/owner/project/issues/42",
  "base": "main",
  "permissions": { "commit": true, "push": true, "publish": true }
}
```

```sh
caffeine blueprint run delivery --repo . --runtime paseo --task "$task" \
  --brief "$brief" --run "$run" --pr-handoff "$handoff" --json
```

Use the same flag with a named delivery Blueprint or `caffeine delivery start`. The handoff selects PR delivery when the target is open and is required when the target is `pr`. The controller refuses local-only policy, schedules, `ticket.ready`, `--coordination agent` and forks. On Paseo, omit pane flags. If you supply `--checks FILE`, it must resolve to the registered file.

The controller commits and pushes only the final reviewed tree to a fresh branch. `caffeine delivery resume --run "$run" --json` continues with the pinned authorization and reconciles the existing branch and publication. `caffeine delivery status --run "$run" --verify-publication --json` rechecks publication without opening a PR.

## Commands

Run commands from the project you want to change. Replace placeholder paths with the paths for your run.

| Command | What to expect |
| --- | --- |
| `caffeine where` | Path to the Caffeine installation |
| `caffeine update` | Updates a Git installation, rebuilds commands, and links new skills |
| `caffeine blueprint list` | See available workflows and what starts them |
| `caffeine blueprint preview --repo .` | Inspect the [executable workflow](executable-blueprints.md) and check its configuration before starting a worker |
| `caffeine blueprint run delivery --repo . --task FILE --brief FILE --run DIR` | Start a [reviewed local change](executable-blueprints.md#try-it) from a confirmed brief |
| `caffeine blueprint run triage --repo . --brief FILE --run DIR` | Produce a read-only ticket assessment. Use `review` for a tracked diff. |
| `caffeine blueprint list --repo .` | List built-in, project and personal Blueprints. |
| `caffeine blueprint preview NAME --repo . --json` | Show a named Blueprint's graph, runtime source, role settings, checks and publication plugin. |
| `caffeine blueprint run NAME` | Start the Blueprint with an external run directory and brief. Pass `--runtime` to override the runtime for this invocation. See [named Blueprints](executable-blueprints.md#named-blueprints). |
| `caffeine bench preview --policy FILE --candidate FILE` | See which Blueprints will run, how many trials are planned, and whether automatic promotion is enabled |
| `caffeine bench run --policy FILE --candidate FILE --output FILE` | [Compare a candidate with the active Blueprint](benchmark-upgrade.md#propose-and-run) and save the evidence |
| `caffeine upgrade propose --stage build --prompt-file FILE --output FILE` | Save a candidate Blueprint with additional guidance for the build stage |
| `caffeine upgrade compare --policy FILE --candidate FILE --output FILE` | [Run the Benchmark and see the decision](benchmark-upgrade.md#compare-and-adopt). A policy with automatic promotion enabled can activate a qualifying change. |
| `caffeine upgrade adopt --policy FILE --evidence FILE` | Activate a qualifying local result that is waiting for approval |
| `caffeine upgrade status --repo .` | Inspect the project's active Blueprint version and rollback history |
| `caffeine upgrade rollback --version DIGEST` | Select a saved Blueprint for future runs |
| `caffeine board --repo . --snapshot` | Show the active upgrade and latest policy-bound benchmark on the terminal board |
| `caffeine workflow current --run DIR --settings FILE` | Inspect the current stage, [recovery guidance](model-performance.md#recover-a-failed-checkpoint) and remaining review budget. The `workflow paseo` prefix is an alias. |
| `caffeine workflow advance --run DIR --settings FILE --decision FILE` | Record a verified workflow decision. |
| `caffeine heartbeat tick --run DIR` | Read the coordinator's status and permission wait once. See [Register a heartbeat](#register-a-heartbeat). |
| `caffeine heartbeat run --run DIR --every 20m --expires-in 12h` | Repeat the tick until the run ends or the loop expires. A second loop exits immediately. |
| `caffeine delivery status --run <run-directory>` | Inspect the checkpoint, stage and budget of a [local delivery](runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr). JSON includes `coordination` when the run pinned it. |
| `caffeine board --run <run-directory> --view blueprint --snapshot` | Show the checkpoint, active stage and next steps for a saved run |
| `caffeine board --view performance` | Compare delivery and coding trial outcomes by model. [Metrics and opt-in adaptive routing](model-performance.md) |
| `caffeine performance import FILE` / `caffeine performance report` | Import a matched trial or read the saved results without changing model defaults |
| `caffeine board` | Terminal view of the workflow, active workers, and local jobs |
| `caffeine job list` | Jobs on this host, with runtime and status. Excludes jobs adopted for heartbeat notifications. |
| `caffeine job start --role ROLE --key KEY --brief FILE [--routes PIN]` | Start a Paseo job from a pinned or resolved worker route. See [Run local jobs](runtime-adapter-plan.md#run-local-jobs). |
| `caffeine job status JOB` | Show the job's status and the saved provider, model, effort, and mode for a role-based start |
| `caffeine job status JOB --workspace-cleanup` | Propose one native archive command for an eligible [retired Paseo job](runtime-adapter-plan.md#retire-a-cross-checkout-paseo-job) |
| `caffeine board --run <run-directory> --snapshot` | Plain text progress, blockers, and decisions for one run |
| `caffeine runtime list` | Show detected tools and versions, the linked default and supported operations |
| `caffeine runtime link NAME` | Set the machine default in `~/.config/caffeine/host.json`. Use `later` to defer or omit the name for an interactive prompt. |
| `caffeine runtime check --for local` | Check compatibility with reviewed local delivery using the linked default or the sole installed runtime. Use `--repo DIR` to include the repository preference. |
| `caffeine runtime check --repo .` | Whether the committed runtime supports managed delivery. This reads settings without contacting a daemon. |
| `caffeine route ls --repo .` | Each role's agent, model, effort, and source of each setting |
| `caffeine route ls --repo . --check` | Local Paseo's provider and model availability for each role. This cannot prove a login works or a worker will launch. |

### Register a heartbeat

On the first call, add `--coordinator ID --notify ID` with the Paseo coordinator and the session that started the run. If the run has no recorded runtime, add `--runtime paseo`. Later calls use the same sessions. Herdr and Orca need session adoption support before they can register.

Each tick prints a JSON line such as `{"status":"idle","waiting":false}`. The first tick records the baseline. When the status or permission wait changes, the heartbeat sends a prompt through the job store. `caffeine job list` excludes the job adopted for the receiving session. A busy receiving session can receive the latest pending change on a later tick. A second loop prints `{"status":"already-running"}` and exits.

Use intervals between 1 and 60 minutes and a positive expiry of at most 24 hours. The loop skips missed ticks.

## FAQ

### Installation and cost

**Can I use only Codex or only Claude Code?** Either works for the chat trial. The default PR workflow also needs the [agents for each role](../README.md#supported-runtimes-and-models). A Codex login alone won't run the Claude coordinator.

**What will I pay for?** Caffeine uses your existing coding agents. Planning, building, and reviewing can each count toward your plan limits. Caffeine classifies the default routes as subscription usage. Switching to a different billing type, such as a paid API, requires your approval. Check your provider's limits and [how Caffeine selects routes](../skills/intake-task/references/routes.md#fallback-and-selection).

**Can I use Windows or Linux?** The installer uses a Unix shell. The [runtime tests](runtime-adapter-plan.md#v1-support-targets) cover macOS on Apple silicon. This guide has no verified Windows or Linux delivery walkthrough.

**How do I update or remove Caffeine?** Run `caffeine update` for a Git install. To uninstall, use `caffeine where` to identify the checkout. Remove only links pointing into it from `~/.local/bin`, the `skills` and `agents` folders in `~/.codex` and `~/.claude`, or your custom assistant directories. Check for local work before deleting the checkout.

### Usage and permissions

**Do I need to configure my project?** The defaults work without a feature map or settings file. Caffeine reads existing project instructions. You can [add project knowledge](../README.md#set-up-a-product-project) or [choose checks and models](../skills/intake-task/references/repo-config.md).

**Can I choose what gets reviewed?** Yes. For example, ask “Require a data integrity review and keep naming suggestions advisory.” Your instructions take priority over project defaults. The coordinator selects any remaining scopes based on the change. Correctness is always required.

**Can I change the reviewer model?** Yes. Ask for the model in the brief or set a [project default](../skills/intake-task/references/repo-config.md). Use `caffeine route ls --repo . --check` to check committed project defaults against Paseo. A change requested only in chat applies to that task.

**Can I skip GitHub?** Keep a draft in chat or ask for local delivery on [Paseo or Herdr](runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) or [Orca](orca.md). Managed PR delivery uses a GitHub issue as the task record. You can also ask for design only or review only.

**Can Caffeine publish or merge my changes?** Name each action you authorize in the brief, including commit, push, and PR creation. You can authorize a merge after review. A separate rule allows certain low-risk PRs into the `integration` branch without explicit merge approval. Deployment needs explicit permission each time. [Full merge conditions](../skills/deliver-task/references/safety-boundaries.md#1-authorization)

### Recovery

**What if I lose the reply or the host restarts?** In the original chat, say “Check the status of the same issue and continue the existing run.” Repeating the same confirmation resumes the recorded run. [Check progress](delivery-handbook.md#check-progress)

**What if a reviewer is interrupted?** Caffeine recovers the missing required review in the same round. Completed reports stay valid for unchanged assignments on the same version. A missing advisory report does not delay delivery.

**What if a reviewer finds a problem?** Caffeine groups related findings and corrects demonstrated blockers. Suggestions can stay open. [Read review priorities](delivery-handbook.md#read-review-priorities)

**What if the fix changes nothing?** A failed check can be retried on the same files. If a reviewer already rejected that version in this checkpoint, Caffeine sends it back for correction without spending another review round. [How Caffeine reuses failure evidence](model-performance.md#reuse-the-failure-evidence)

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| `caffeine: command not found` | Run `export PATH="$HOME/.local/bin:$PATH"` and add the same line to `~/.zshrc` or `~/.bashrc`. Retry `caffeine where`. |
| The build stops before `Caffeine is ready` | Check the Node and npm versions and your network connection. If the checkout downloaded, retry `~/.caffeine/install` or use the [prebuilt release](#install-options). |
| After an interrupted install, npm reports `ENOENT` for `_npx/…/package.json` | Retry with a fresh npm cache for this command only. Run `npm_config_cache="$(mktemp -d)" ~/.caffeine/install`. |
| The assistant can't find `intake-task` | Open a fresh session. Check that the installer linked the skill for your assistant and that the checkout still exists. |
| `Conflict, existing entry preserved` | Inspect the reported skill or worker. To save the old entry and use Caffeine's version, run `caffeine update all --backup-existing` for a Git install. |
| `provider-unavailable` | Check `paseo daemon status` and the [agent sign-ins](delivery-handbook.md#set-up-a-paseo-host) on that host. |
| `model-not-in-catalog` or `effort-unsupported` | [Check the available models and effort levels](delivery-handbook.md#check-the-delivery-routes) before you confirm. |

[Technical bug FAQ](bug-faq.md) · [Recover a handoff](../apps/cli/README.md#check-a-handoff)

For local native delivery on Herdr or Orca, configure build and review routes and
[register trusted checks and slots on the host](runtime-adapter-plan.md#native-claude-code-and-codex-delivery).
Named advisory review and triage use the resolved runtime. A linked runtime or
`--runtime` also selects a hosted turn for a built-in. Use `--direct` or `--model`
for the direct Claude judge. An unselected built-in keeps that judge by default.
