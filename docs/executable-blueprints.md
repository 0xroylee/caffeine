# Executable blueprints

A project can add a QA stage, choose review concurrency and change recovery limits in its committed `.caffeine/factory.yaml`. Caffeine resolves the settings against the baseline commit. The coordinator and board read the resulting graph. An existing run keeps its original graph, checkpoint list and policy.

## Try it

Choose a preset for the work and a trigger for when it starts. All three [built-in presets](../blueprints/presets.json) support manual starts and UTC schedules. Changes to the bundled catalog take effect on rebuild.

| Preset | Result | Event |
| --- | --- | --- |
| `delivery` | A reviewed change | `ticket.ready` through the managed queue |
| `review` | A report on a tracked diff | `pull_request.opened` |
| `triage` | A recommended next step for a ticket | `ticket.created` |

Use `preview` to check a preset before starting work. It reads the committed configuration without creating a run or contacting a model.

```sh
caffeine blueprint list
caffeine blueprint preview delivery --repo . --trigger ticket.ready
caffeine blueprint run delivery --repo . --task /path/to/task.json --brief /path/to/confirmed-brief.txt --run /path/to/new-run --checks /path/to/checks.json --json
```

The manual command starts a [reviewed local delivery](runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) from a clean checkout. Supply a task such as `{"runtime":"paseo","requiredChecks":["test"]}` and a new run directory outside the checkout. With [Orca configured on the host](orca.md#switch-a-local-delivery), change only `runtime` to `"orca"` for a new run. Exit 2 means pending work or incomplete evidence. Use `caffeine delivery status --run DIR` and `caffeine delivery resume --run DIR` to continue it. A local pass leaves the reviewed changes in the checkout.

The `ticket.ready` trigger uses the existing GitHub issue and delivery queue. In a configured Lark thread the requester can reply `確認並開始` on the latest delivery-enabled brief or use `開始實作` after filing the issue separately. The listener checks the issue again before dispatch. Previewing that trigger grants no authority to publish. A ticket preview accepts only the runtime, review scopes and the worker's checks. Its task file must set `requiredChecks` to `[]` or `["confirmed-acceptance"]`. See [chat and ticket plugins](plugins.md) for team preapproval.

### Named Blueprints

Add an entry under `x-caffeine.blueprints` in the committed factory. It inherits the selected preset, including the project's delivery graph and policies.

```yaml
x-caffeine:
  blueprints:
    fast-ship:
      extends: delivery
      description: Review a local change with a dedicated build route
      runtime: paseo
      target: local
      routes:
        build:
          provider: codex
          model: gpt-6.3-astra
          effort: high
          fast: true
```

Personal entries use the same definitions under `blueprints` in `~/.config/caffeine/blueprints.yaml` (or `$XDG_CONFIG_HOME/caffeine/blueprints.yaml`) with top-level `schemaVersion: 1`. Names start with a lowercase letter and can contain lowercase letters, digits and hyphens, up to 64 characters. The three built-in names are reserved. If both scopes contain `fast-ship`, select `project:fast-ship` or `personal:fast-ship`. List reports a damaged personal file with its path while still showing the available built-in and project entries.

```sh
caffeine blueprint list --repo .
caffeine blueprint preview project:fast-ship --repo . --json
caffeine blueprint run project:fast-ship --repo . --runtime paseo --task /path/to/task.json --brief /path/to/confirmed-brief.txt --run /path/to/new-run
```

`--runtime` wins over task settings, the named Blueprint, the committed repository preference, the machine default set by `caffeine runtime link NAME`, and the sole installed runtime, in that order. If no preference applies and zero or multiple runtimes are installed, a new run exits 3. Role settings layer host, repository, Blueprint and task in that order. The run saves its effective choices for resume. Older pins without a runtime field resume on Paseo. Use `caffeine route ls --blueprint project:fast-ship --repo .` to inspect the route layers before pinning them.

Preview shows the requested route and effective settings. On Paseo, add `--check` to compare the model and effort with the local catalog. Effort stays strict unless a role opts in with `effortDowngrade: true`. For local Paseo delivery, preview with `--runtime paseo` or `--check` to see the [controller’s speed policy and warnings](runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr). API-billed routes require approval. Herdr and Orca use per-role Claude Code, Codex or Pi settings when explicitly selected. Legacy local Pi profiles still work. Named or linked review and triage use the selected runtime. `--direct` selects the direct Claude judge.

Use `target: local` for a reviewed change in the checkout. For Herdr or Orca, a named delivery Blueprint can use `target: pr` with a [confirmed PR handoff](cli-reference.md#authorize-a-host-pr). The committed repository configuration selects the publication plugin shown in preview. The [Slack and Lark queue](plugins.md#select-the-delivery-host) can select a named Blueprint on a registered Herdr or Orca host. Managed Paseo tickets use built-in `delivery`.

### Fast Implement Gemini

The [bundled example](../blueprints/fast-implement-gemini.yaml) uses the local Paseo controller. Gemini Neon High plans in Antigravity, Codex Sol Medium builds and fixes at standard speed, and Pi Astra High reviews independently. The controller runs trusted checks. A pass leaves a reviewed local diff. No Claude sign-in or PR handoff is needed.

Sign in to Antigravity with your Google AI Ultra account. Set [AI credit overages](https://support.google.com/googleone/answer/16286513?hl=en) to **Never** to stop at the subscription limit. Caffeine cannot change or verify that account setting. Check `agy usage` and `paseo provider models antigravity --thinking`. Codex and Pi must also be signed in.

From the Caffeine checkout or extracted release, install the example as a personal Blueprint. If you already have a personal file, merge just the new entry under `blueprints` in that file. Keep a single file across the current and legacy config directories.

```sh
config=${XDG_CONFIG_HOME:-"$HOME/.config"}
mkdir -p "$config/caffeine"
if [ ! -e "$config/coffee-bean/blueprints.yaml" ]; then
  cp -n blueprints/fast-implement-gemini.yaml "$config/caffeine/blueprints.yaml"
fi
caffeine blueprint list personal:fast-implement-gemini
```

From a clean target checkout, prepare the confirmed brief, task and [external checks](runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr). For example, use `{"requiredChecks":["test"]}` and `{"test":["node","--test"]}` for a project with a Node test suite. Use the same files for preview and start.

```sh
work=/absolute/path/to/prepared-inputs
name=personal:fast-implement-gemini
caffeine blueprint preview "$name" --repo . --task "$work/task.json" --check --json
caffeine blueprint run "$name" --repo . --task "$work/task.json" \
  --brief "$work/brief.txt" --checks "$work/checks.json" --run "$work/run" --wait-ms 30000
caffeine delivery status --run "$work/run"
```

Check that preview shows a planning stage, the five selected worker routes and two unused coordinator routes. The example clears inherited fallbacks and effort downgrades. Task overrides still take precedence. A project graph without a planning stage starts at build and has no plan to pass.

`passPlanToBuilder: true` opts a named local controller delivery into sharing the validated planner notes as advisory data on the first build. The brief remains authoritative. Review still receives the rationale. The option defaults to false and stays pinned on resume.

If preview blocks a route, restore the listed provider, model and effort before starting. For a pending run, resolve any permission prompt in Paseo. If the planner reports a quota stop, wait for the reset. Continue with `caffeine delivery resume --run "$work/run" --wait-ms 30000`. A confirmed quota reply consumes an attempt before replanning. Unresolved assignments reconcile against their existing receipts. For a failed check or rejected review, use `caffeine delivery correct --run "$work/run" --brief "$work/fix.txt"` with the confirmed correction.

### Review and triage

Named or linked advisory runs use the chosen runtime. The direct advisory path uses a signed-in Claude CLI and existing tool-free scorer, with `claude-haiku-5-5` by default. Choose another approved Claude model with `--model`. Named advisory previews accept the same model flag and task overrides. A model-only review override inherits its provider from the route layers. An explicit Claude model or a paired Claude route can resolve the judge without reading the host routes file. Each invocation sends the brief and, for review, the tracked Git diff against the selected base to the model. Review excludes untracked files. Use only material the model is authorized to read.

```sh
caffeine blueprint run triage --repo . --brief /tmp/ticket.txt --run /tmp/triage-1
caffeine blueprint run review --repo . --base main --brief /tmp/brief.txt --run /tmp/review-1
```

The output is a report, saved in `report.json` outside the checkout. Repeating the same request returns the saved report using its pinned Blueprint and model. If a request was interrupted before the report arrived, inspect that attempt before using a new run directory. Advisory results cannot authorize a delivery or replace independent verification.

### Open Factory review Blueprints

New factories use [Open Factory Spec 0.2.0](https://github.com/warpdotdev/open-factory-spec/tree/131a6e04ef01c287967a0470a55a9cf48b05b907). Existing `"0.1"` projects can keep their version. See [project settings](../skills/intake-task/references/repo-config.md) for migration and the supported fields.

The [TLA review](../blueprints/tla-review.yaml) and [overbuilding audit](../blueprints/agent-overbuilding-audit.yaml) each contain the value of a Factory's `blueprint` key. The version belongs in the enclosing factory or export manifest. Each stage has a worker, prompt and outgoing `to`. Labels and summaries use `displayName` and `description`. Only role labels and card tones use `x-caffeine`.

Use `caffeine board --blueprint FILE --view blueprint --snapshot` with either graph, a factory containing an inline graph, or an older board file with integer `schemaVersion: 1`. Open Factory preview supports flat stages, a single start target, local worker IDs and inline prompts. It reads the graph only. A saved run still shows its pinned graph.

For a local review, pass the graph file to `caffeine job start --brief FILE`. One worker follows the entire brief. These review graphs lack the typed actions and mandatory checks for [delivery](#what-the-project-controls). They cannot replace the delivery graph.

#### Sharing with Warp

The [export manifest](../warp-factory-component-exports.yaml) groups both graphs with a [foreman](../workers/coordinator-long/worker.md) and [review worker](../workers/review/worker.md). In a Warp environment with shared-source support, select the bundle in `imports/caffeine.yaml`. Replace `REVISION` with the 40-character commit ID containing these files.

```yaml import
source: 0xroylee/caffeine@REVISION
bundles: [reviews]
```

Use this example in the consuming Warp factory with the imported foreman as its only foreman.

```yaml consumer
schemaVersion: "0.2.0"
name: review
repositories: [{owner: acme, name: storefront}]
workerDefaults: {model: auto}
blueprint:
  extends: caffeine/tla-review
```

The published schemas cover the import, manifest, worker frontmatter and graph inside a factory. Native Warp lookup and execution remain unverified. Caffeine reads committed local settings and rejects remote imports, inherited components and hook declarations before delivery. Resolve those in a runtime that supports them.

### Review TLA-ts models

The shipped [TLA review Blueprint](../blueprints/tla-review.yaml) is an opt-in brief for a [local worker job](runtime-adapter-plan.md#run-local-jobs). Use a worker with shell and file tools. It runs only the TypeScript project's existing TLA-ts models, rechecks failures on the base when comparable, and saves a read-only review and logs outside the checkout. It works independently of delivery.

Set the paths to your TypeScript checkout and to the Blueprint in your Caffeine source checkout or extracted release. Copy the brief outside the checkout and append the comparison commit and candidate commit as YAML comments. Both may be Git refs or commit IDs.

```sh
checkout=/path/to/typescript-project
blueprint=/path/to/caffeine/blueprints/tla-review.yaml
base=origin/main
candidate=HEAD

review_dir=$(mktemp -d)
brief="$review_dir/tla-review.yaml"
cp "$blueprint" "$brief"
printf '\n# Review base: %s\n# Review candidate: %s\n' "$base" "$candidate" >> "$brief"

caffeine board --blueprint "$brief" --view blueprint --snapshot
caffeine job start --checkout "$checkout" --key tla-review-001 --brief "$brief" --json
```

Board preview is available in full and core-only builds. Omit the candidate comment to review the working tree, including local changes. Omit the base comment to compare with the merge base against the locally known default branch. With both omitted, pass the shipped YAML directly as `--brief`. For a new review, use a fresh job key. To retry a start, reuse the same key and brief contents. Use `caffeine job status JOB_ID --json` to check progress and find the bound worker. The worker's final reply gives the report and log paths.

### Events and schedules

Preview the same trigger flags you plan to run. For a scheduled preset, the preview shows the expression and whether the current UTC minute matches. JSON output includes `schedule.expression`, `schedule.timezone` and `schedule.due`. A preview with only `--trigger` checks whether the preset supports that trigger.

```sh
caffeine blueprint preview delivery --repo . --schedule '0 9 * * 1-5' --json
caffeine blueprint preview triage --repo . --trigger ticket.created --event-id linear:abc-123
```

For triage and review events, a trusted host supplies a unique, provider-qualified event ID with the prepared brief and checkout. Preview checks the flags without looking up or consuming the event. Use `--trigger ticket.created --event-id ID` for triage or `--trigger pull_request.opened --event-id ID` for review. Managed delivery stays in the queue. Only the configured integration can start work on `ticket.ready` after approval.

For a timed run, have the host scheduler invoke the command once a minute. Caffeine evaluates the five-field UTC expression using Effect Cron. For example, the following command is due on weekdays at 09:00 UTC.

```sh
caffeine blueprint run triage --repo . --brief /tmp/ticket.txt --run /tmp/caffeine-runs --schedule '0 9 * * 1-5'
```

For event and scheduled runs, create the parent directory first. Caffeine chooses a stable child directory per checkout, Blueprint name and scope, and event or scheduled minute. Editing what a named Blueprint extends does not start a second run for the same event or minute. Missed ticks are skipped. Repeated ticks cannot launch a second delivery for the same minute. Scheduled delivery uses the usual local task and approved brief. Keep managed ticket approvals in the chat integration.

### Preview a custom delivery

From a product checkout run the following commands. Preview reads committed files, requires no running host and starts no worker.

```sh
caffeine blueprint preview --repo .
caffeine blueprint preview --repo . --base HEAD --task /path/to/task.json --json
caffeine board --run /path/to/run --view blueprint --snapshot
```

Use [the complete greeting example](../tests/runtime/workers/qa-factory.yaml) with the [project worker files](../skills/intake-task/references/repo-config.md). The example uses `coordinator-long` as foreman and needs `plan`, `build` and `review` workers. Commit the files before previewing. It moves the trusted `greeting` check into its own stage between checks and review. A failed greeting goes to repair and then back through checks.

```mermaid
flowchart LR
    Plan --> Build --> Checks
    Checks -->|pass| QA[Optional QA stages]
    QA -->|pass| Review
    Review -->|missing| Review
    Checks -->|fail| Fix
    QA -->|fail| Fix
    Review -->|fail| Fix
    Fix --> Checks
    Review -->|next checkpoint| Build
    Review -->|final pass| Deliver
```

The default graph runs without a QA stage. Optional planning runs once. Each checkpoint starts at build, freezes a Git tree, runs its checks and obtains independent review. A correction replaces the candidate and requires fresh verification. Supplementing incomplete evidence on an unchanged tree retains the round. Only a review failure advances the review round. An earlier check failure consumes an implementation attempt. The final checkpoint covers the integrated tree.

### Before the first review

For new runs, `caffeine workflow paseo current` includes `buildGuidance` at build and fix stages. Herdr saves the same guidance at launch. The implementer identifies a risky assumption and prepares the smallest relevant test. The coordinator checks it before review. A retry test should show both that interrupted work can finish and that completed work survives. A simple change with sufficient coverage needs no extra test.

For Caffeine’s own recovery code, run `bun run test:recovery` from the repository root. This selects existing regression tests. Other projects use their own checks. No new stage, approval, or command permission is added. Existing runs keep their original prompts.

### Review a correction

The first review covers the full change. A reviewer who finds a blocker checks related paths for the same failure and reports them together. After a fix, `caffeine workflow paseo current` and new Herdr reviewer assignments include `reviewFocus`. In `correction` mode the reviewer starts with the paths changed since the last required rejection and checks affected callers, including unchanged ones. A renamed file lists both paths. The controller falls back to `full` for incomplete reports, unavailable comparisons or an oversized list. A replacement reviewer covers the full scope.

This changes where inspection starts. Every required reviewer still verifies the current tree and its check results. [Correction review](../skills/deliver-task/references/review.md#reviewing-a-correction) explains when earlier observations still apply.

## What the project controls

The supported Open Factory 0.2.0 subset (also accepted for 0.1 projects) uses a root `worker`, `start.to` and flat `stages`. A stage declares its worker, prompt, optional display name, typed action in `x-caffeine.action` and outgoing `to`. Use a single destination for unconditional success, or a list of `{when, stage}` entries. Conditions are the exact outcomes `pass`, `fail` and `missing`. Free text in a prompt is guidance. It cannot grant permissions or add commands.

| Action | Worker role | Required transitions |
| --- | --- | --- |
| Optional `plan` | `plan` or `plan-specialist` | Pass to build |
| `build` | `build` or `build-mechanical` | Pass to checks |
| `checks` | `coordinator-long` | Pass to QA or review, fail to fix |
| Optional `qa` | `coordinator-long` | Pass to the next QA or review, fail to fix |
| `review` | `review` | Pass to delivery after the final checkpoint, fail to fix, missing back to this review |
| `fix` | `build` or `build-mechanical` | Pass to checks |
| `deliver` | `coordinator-long` | Pass to `end` |

Use one stage of each mandatory kind. Add or reorder QA stages by connecting their edges. Each QA stage names an effective required check in `x-caffeine.check`. Caffeine excludes those IDs from the general checks stage. Evidence still covers every required ID. Unknown actions, missing workers, unreachable stages, unbounded success loops, arbitrary runners and paths around required checks or review are refused. Nested scopes and free-text conditions are outside this version.

For opt-in model selection by workload, see [adaptive routing and performance](model-performance.md#opt-in-to-adaptive-routing-on-paseo).

For new runs at a planning stage, `caffeine workflow paseo current` returns `planningGuidance` alongside the project prompt. A new Herdr run saves the same guidance for its planner. The planner includes its reasoning before the success line. The controller forwards it to independent reviewers as data. A bare success line leaves the evidence incomplete. Older pending prompts stay intact. The coordinator [evaluates the design choice](../skills/deliver-task/references/plan.md#compare-approaches). This guidance adds no stage or separate approval.

### Policy

Add the following inside the factory's existing `x-caffeine` mapping. A task can override individual fields under its own `workflowPolicy`. A task acceptance block replaces the complete repository acceptance block so old exclusions do not carry over. Task settings win over repository settings, then defaults apply. A setting never authorizes a PR or overrides host capabilities.

```yaml
workflowPolicy:
  acceptance:
    supported: ["Local CSV imports, including repeated product codes"]
    invariants: ["A rejected batch leaves every saved count unchanged"]
    excluded: ["Concurrent imports from different machines"]
  checkpoints:
    strategy: adaptive
  review:
    parallel: true
    maxReviewers: 3
  recovery:
    maxAttempts: 8
    maxReviewRounds: 3
    reviewRoundsBeforeInvestigation: 3
    repeatedFailure: replan
  delivery:
    target: local
```

- [Acceptance criteria](../skills/intake-task/references/repo-config.md#acceptance-boundaries) describe supported conditions and what must always hold. Keep checkpoint-specific details in the brief. These are instructions for test generation and independent assessment. Required checks and reviewer verdicts still establish acceptance.
- `maxReviewRounds` optionally limits completed review rounds per checkpoint to 1–1000. One parallel group counts once. Failed checks, incomplete reports and a pending adjudication consume no additional review rounds. A final pass advances. At the last allowed rejection the board shows the limit and the controller prevents another fix. Save the failed tree and outstanding findings. Omitting this option retains the existing budget rules.
- With `adaptive`, the coordinator chooses testable checkpoint goals based on the task. Both local runtimes default to one goal. With `explicit`, supply the goals with `--checkpoints`. Managed PR runs take the coordinator’s ordered checkpoint IDs.
- Choose one to three reviewers. Keep correctness required. Use [review scopes](../skills/intake-task/references/repo-config.md#review-scopes) for focus and mode. Herdr uses dedicated Pi panes and can group compatible required scopes. Sequential local review prioritizes mandatory work and records skipped advisory scopes. Paseo coordinators follow the pinned parallel setting and reviewer limit.
- `maxAttempts` sets an optional per-checkpoint implementation limit from 1 to 1000. The local CLI defaults to 20, and its flag can lower a configured limit. Investigate after two failed attempts on a checkpoint, even across different stages, or earlier if the failed-review threshold is reached. See [checkpoint recovery](model-performance.md#recover-a-failed-checkpoint). The coordinator still owns diagnosis, permission, time and token accounting across checkpoints.
- `local` excludes publication. The `pr` target uses a managed Paseo handoff or an [explicit confirmed host handoff](cli-reference.md#authorize-a-host-pr) on Herdr and Orca. Omit the target to reuse one graph on both routes. Only a separately authorized publication can open a PR.

## Execution and migration

| Route | Where work happens | Evidence |
| --- | --- | --- |
| [Local Herdr](runtime-adapter-plan.md#deliver-a-local-change-with-herdr) | A Pi implementer and one to three independent Pi reviewers. Host-approved commands run locally. | Private controller state, native session receipts and per-checkpoint artifacts |
| [Local Paseo](runtime-adapter-plan.md#local-delivery-on-paseo-and-herdr) | The controller dispatches role jobs, runs trusted checks and verifies review evidence. With `--coordination agent`, a Paseo coordinator records the decisions. | Pinned local settings, routes, check receipts and independent review reports |
| [Paseo PR](../skills/deliver-task/references/runtime.md#managed-workflow) | The managed coordinator dispatches workers, verifies their results and submits each decision to the shared engine. | Pinned settings, serialized decisions, reviewer reports and the existing PR gate |

Use `caffeine board --run DIR --view blueprint` for the saved graph. The board reads `workflow.json`, a projection of execution. Editing it cannot advance the authoritative state. The separate `caffeine board --blueprint FILE` option still previews a display-only diagram. The run takes precedence.

Old Herdr rows without workflow state keep the legacy path. Old Paseo handoffs without a workflow marker retain their publication and resume rules. Start a new run to adopt a changed graph. Keep the original run directory and worker state through recovery. Never change runtime on an in-flight run.

## Reproduce the checks

Run these checks from the root of a built checkout.

```sh
bun test ./tests/runtime/workflow/ ./tests/runtime/workers/delivery.test.ts
python3 tests/runtime/workers/herdr-delivery.py
python3 tests/runtime/workers/herdr-delivery.py --multi
```

The CLI tests exercise the Paseo coordinator commands with fixture decisions in separate processes. They do not send Lark messages or create a PR. The Herdr probes start actual Pi sessions with a deterministic loopback model. The multi-pane probe uses the same greeting blueprint, two checkpoints, two required reviewers, a correction, reviewer restart and a stale report. It verifies that recovery preserves the other review and the checks.
