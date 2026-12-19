# How Caffeine works

Caffeine turns a request into a reviewed local change or pull request. It has no agent loop, no model client and no process host of its own. Claude Code, Codex, Pi and OpenCode write the code. Paseo, Herdr and Orca host the agents. Caffeine decides what gets built, who checks it, when to stop and what may leave the machine.

This page walks through that split one layer at a time. It uses the vocabulary of akari's article [Harness, Loop and Graph](https://x.com/akarixbt/status/2129927765109416007). A harness is the space an agent works in. A loop is how long it keeps trying and when it stops. A graph is the order of steps and who picks the next one.

## Where Caffeine sits

OpenAI described the split that most agent products now make. Applications "control the interface, context, tools, and approvals while the harness handles the agent loop." Caffeine is the application in that sentence. It is neither a harness nor an orchestrator.

```mermaid
flowchart TB
    L5["5. Entry and output<br>Chat or GitHub issue → local changes or PR"]
    L4["4. Caffeine: the delivery process<br>Brief, confirmation, routes, one handoff,<br>frozen review, round limits, budgets, publish gate"]
    L3["3. Runtime<br>Paseo: hosts, workspaces, worktrees, agent sessions, timelines<br>Herdr: local Pi jobs and reviewed diffs"]
    L2["2. Harness<br>Claude Code, Codex, Pi, OpenCode"]
    L1["1. Model<br>Claude, GPT through Codex or Pi, DeepSeek and GLM through OpenCode"]
    L5 -->|"request"| L4
    Plugin["Optional messaging plugin"] -.->|"confirmed request via Paseo"| L4
    L4 -->|"runtime commands"| L3
    L3 -->|"starts agent sessions"| L2
    L2 -->|"model calls"| L1
    classDef caffeine stroke-width:3px
    class L4 caffeine
```

Project knowledge such as `AGENTS.md` and the feature map sits beside the stack. See [Beside the layers](#beside-the-layers).

Caffeine’s core owns layer 4. It uses the runtime and harness CLIs to start work and collect evidence. The [chat and ticket plugins](plugins.md) connect Slack, Lark, GitHub and Linear at layer 5. Its [intake interview](../plugins/lark/src/grill-model.ts) runs in a Pi subprocess.

## Layer 1: models

Claude, GPT models through Codex or Pi, and DeepSeek and GLM through OpenCode do the reasoning. Caffeine never sends them a token directly. OpenCode route verification has fixture coverage only.

Caffeine names a provider, model and effort for each role in the [route defaults](../skills/intake-task/references/routes.default.json). By default the coordinator runs on Claude, builders run on Codex, and the independent reviewer runs on Pi with a GPT model. Each route also records whether it bills a subscription or the API. An API route needs your explicit choice. `caffeine route ls` shows the effective route for every role and where each field came from.

## Layer 2: harnesses

A harness is the program that turns model calls into work. It reads and edits files, runs commands, manages its context window, asks for permission and starts its own subagents. Claude Code, Codex, Pi and OpenCode are harnesses. In akari's terms they own the two inner loops. The agent loop goes model, tool, result, model. The verify loop goes act, check, fix.

Caffeine leaves all of that alone. Each worker gets a role, the outcome that matters, the evidence that will settle it and the boundaries for its role. The harness decides how to get there. The workflow says so in one line: "The worker chooses how to get there." [Who does the work](../skills/deliver-task/SKILL.md#who-does-the-work)

Caffeine also keeps worker context small. Ordinary planner, builder, fixer and reviewer assignments start with zero extra skill bodies. Only intake, the coordinator and the map worker read a Caffeine skill on entry. [Worker context](../apps/cli/README.md#worker-context)

When a harness improves, Caffeine gets the improvement without a code change. Change a role's model or provider in the route file and the next run uses it.

## Shared execution

The [root Bun workspace](../package.json) contains the CLI app, seven shared packages and two optional transport plugins. Run builds, tests, Oxlint, Biome and TypeScript from the repository root. The [dependency checks](../tests/runtime/import-boundaries.test.ts) enforce these boundaries.

| Workspace | Responsibility |
| --- | --- |
| `apps/cli` | Command entry points for jobs, delivery, routes, scoring and benchmarks |
| `plugins/lark`, `plugins/slack` | Optional listeners, transport SDKs and conversations |
| `packages/core` | Blueprint, Benchmark, Upgrade, routes, scoring, checkpoints and saved job and performance data |
| `packages/plugin-contract` | First-party capability types and integration contracts |
| `packages/runtimes` | Herdr, Orca, Paseo and the Pi harness |
| `packages/delivery` | Job orchestration, recovery and review decisions |
| `packages/publication` | Reviewed pull request publication |
| `packages/messaging` | Ticket adapters, shared queue and dispatch |
| `packages/reporting` | Terminal board, performance reports and trial imports |

Messaging and reporting stay in `packages/` so callers can share their interfaces. The minimal build omits both packages and all transport plugins. The core-only build adds reporting. The full build also includes messaging, Lark and Slack.

The [build](../scripts/build.ts) selects fixed entry points and writes Node commands under `runtime/`. Standalone intake scripts travel with their skill. The root manifest records the profile and every runtime file. The [profile checks](../tests/runtime/core-only.test.ts) build without omitted workspaces and verify the remaining commands.

The [Plugin Contract v1](plugin-contract.md) describes how first-party integrations expose runtime, messaging, tracker, reporting and publication capabilities. Core decides whether a run can advance and whether publication is authorized. A capability declaration grants no permission. The [build profile](../CONTRIBUTING.md#build-from-source) determines which commands ship. The [build script](../scripts/build.ts) shares minified modules across Node commands and lists them in `.node-runtime`. The intake scripts share a separate set inside the skill so a [copied or linked skill](../tests/runtime/runtime-resources.test.ts) can run independently.

Each first-party integration owns one typed binding. Core source stays independent of reporting and messaging source and their optional packages. Scoped job and board commands load saved Lark views through one fixed loader. Board schema and display types live in reporting. Required CI checks the source boundary, including type-only references. [Import boundary test](../tests/runtime/import-boundaries.test.ts)

A [Blueprint](executable-blueprints.md) selects a preset when a trigger matches. Manual delivery and chat requests keep the same approval rules. The [Pi harness adapter](../packages/runtimes/src/pi-harness.ts) verifies native sessions and receipts independently of Herdr or Orca. The host adapters manage workers through the existing runtime contract. Paseo retains its own managed transcript verification.

A [Benchmark and Upgrade](benchmark-upgrade.md) operate on resolved delivery graphs. Matched trials run outside the target checkout. Each approved version is local to the project host. A run keeps the graph it started with.

The [executable blueprint](executable-blueprints.md) defines the stages for both runtimes. A deterministic [engine](../packages/core/src/workflow/engine.ts) consumes verified outcomes and checks the candidate tree, transition, checkpoint and round. The [Herdr controller](../packages/delivery/src/delivery.ts) and [Paseo coordinator commands](../packages/delivery/src/paseo.ts) own effect receipts and recovery. Each adapter saves a projection for the board. Publication remains a separate guarded operation.

## Layer 3: runtimes

Caffeine [checks compatibility](runtime-adapter-plan.md#check-runtime-compatibility) for the requested operation before dispatch. Paseo hosts PR delivery. It runs hosts, workspaces, Git worktrees and agent sessions for each supported provider, and it keeps every agent's timeline. Caffeine starts the coordinator with `paseo run`, passing the provider, model, effort and workspace. It queues the brief with `paseo send` and reads `paseo logs` to prove the brief arrived. [Dispatch helper](../packages/core/src/intake-task/dispatch-once.ts)

Herdr runs agents in terminal sessions. `caffeine job` can start a local job on Paseo or on Herdr, and each job keeps one backend for its whole life. Follow-ups go to the worker recorded on the job, never to whichever pane shares the checkout. Herdr jobs are off by default and run Pi only. For reviewed delivery, `caffeine delivery` binds the selected Claude Code, Codex or Pi roles to one checkpoint plan. Herdr and Orca share the controller and use the installed publisher only after a confirmed PR handoff and a final review pass. The controller stores the brief, role assignments and check commands in local worker state. It freezes the checkout with a temporary Git index, verifies checks and reads the independent report from the reviewer's native session. [Runtime adapter plan](runtime-adapter-plan.md)

Caffeine doesn't schedule processes, manage sandboxes or store transcripts. It treats the runtime's timeline as evidence. akari borrows Anthropic's split of an agent into brain, hands and session. In a Caffeine run the harness is the brain and Paseo or Herdr are the hands. The session record lives in three places Caffeine can reread after a crash: the Paseo timeline, Caffeine's run record and the GitHub issue.

<a id="layer-4-caffeine"></a>

## Layer 4: Caffeine

This is the layer Caffeine owns. It is mostly Markdown skills, plus a few small TypeScript helpers for the steps that must happen exactly once.

### The contract

[intake-task](../skills/intake-task/SKILL.md) turns a request into a brief. The brief states the goal, why it matters, the scope, the acceptance check, the delivery route and the actions you allow. Intake reads the code and the feature map first. Then it asks only about decisions that change the outcome, scope or permissions. Nothing gets built until you confirm, and you approve commit, push and PR creation once, up front.

For PR delivery, the task record is a GitHub issue in the product repo. It outlives every agent session, and anyone on the team can read it.

### The graph

Paseo and Herdr share an [executable blueprint](executable-blueprints.md). The [default graph](../packages/core/src/workflow/blueprint.ts) takes each checkpoint through Build, Checks and Review after planning. Missing required evidence stays in the same round. A blocker triggers a correction within budget. A pass advances to the next checkpoint or, after integrated verification, to delivery. The board reads the saved graph for a run. A display YAML file only changes the preview.

Caffeine checks your confirmation, the exact version under review, the independent verdict, and permission to publish. A merge requires your authorization unless the PR meets every condition for the [low-risk integration exception](../skills/deliver-task/references/safety-boundaries.md#1-authorization). Deployment needs separate permission each time. Between these decisions the coordinator can do the work itself or delegate, choose a planner, split units, and pick the checks that prove the result.

You can stop the graph early. Delivery can end at the brief, a design, a review verdict, or a reviewed local diff with no PR. [Delivery routes](../skills/deliver-task/SKILL.md#route-the-request)

### The loops

The harness owns the inner loops. Caffeine adds the outer ones and gives each one a stop rule.

| Loop | What Caffeine adds | Stop rule |
| --- | --- | --- |
| Evaluator | Independent reviewers share one frozen candidate and its check results. Required scopes must pass. | Investigate remaining blockers from round three and continue within budget. Advisory findings stay visible without holding delivery. |
| Session | Resume from the run record after a crash, a lost reply or a host restart | A repeated confirmation resumes the existing run and never starts a second one |
| Triggered | A request in chat, a linked issue or a mention through an optional plugin | Every delivery needs a confirmed brief |
| Improvement | The [bug FAQ](bug-faq.md) records causes and prevention checks. The [comparison procedure](../skills/deliver-task/references/compare-runs.md) scores two versions of a skill on the same cases | Results are reports for the skill author |

When blockers exhaust the unit budget or an explicit review cap, the coordinator saves a revised plan and links a sub-issue where authorized. Independent work continues. Each unit also has a fresh-token and wall-clock budget. Intake's estimate qualifies for one 50% token extension under the budget conditions. A limit the requester states is a hard cap. [Verdict rules](../skills/deliver-task/references/review.md#decide-and-act) · [Budgets](../skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts)

### Side effects that happen once

akari warns that a resumed step repeats any side effect that ran before the pause, so opening a PR and then pausing for approval gives you two PRs. Caffeine's helpers exist for these steps.

- [dispatch-once](../packages/core/src/intake-task/dispatch-once.ts) allows one coordinator per repo, issue, scope revision and route. If the launch reply is lost, it finds the agent it already started by its title. If the send reply is lost, it looks for the exact brief in that agent's timeline. It never sends the brief twice.
- Local delivery, Paseo and the messaging worker use [checkpoint review](../packages/core/src/intake-task/checkpoint-review.ts) to evaluate reports and check receipts without loading the GitHub publisher. A passing local review cannot authorize a PR.
- After the coordinator pushes the reviewed commit, [open-reviewed-pr](../packages/publication/src/open-reviewed-pr.ts) checks the delivery target and evidence, verifies the remote commit and tree, and opens or recovers the matching PR. On retry it checks for an existing PR before attempting a create. The [CLI helper](../apps/cli/src/open-reviewed-pr-main.ts) records the final managed Paseo decision before printing the verified URL.
- The [launch gate](../skills/deliver-task/references/launch-gate.md) checks that a new worker replied READY and that the provider's own records show the pinned model and effort. A mismatch stops the assignment.

Each of these started as a sentence in a skill and moved into code when the sentence wasn't enough. akari recommends the same move, from rules the agent has to remember to checks the environment enforces.

## Layer 5: entry and output

Start in Claude Code or Codex with `/intake-task` or `$intake-task`. Describe the change or supply a GitHub issue URL. The result can stay in the checkout or go to an authorized PR.

The [messaging plugin](plugins.md) connects Slack and Lark to the same [ticket adapters](../packages/messaging/src/config.ts), [delivery queue](../packages/messaging/src/delivery-queue.ts) and [Paseo worker](../packages/messaging/src/paseo-delivery.ts). The listeners handle their own SDKs and conversations. Lark owns cards, attachments and group records. The board and job commands load [read-only group views](../plugins/lark/src/views.ts) on demand.

The reporting plugin renders the [terminal board](../packages/reporting/src/board-main.ts) and [imports and compares trial samples](../packages/reporting/src/performance-main.ts). Core saves checkpoints and collects delivery samples independently. The [minimal build](../CONTRIBUTING.md#build-from-source) omits both plugins. All runtimes, review gates, Benchmark and Upgrade remain available. Use `caffeine checkpoint show --run DIR` for saved progress on any build.

## Beside the layers

**Project knowledge.** A product repo can carry an `AGENTS.md`, a feature map linking each outcome to its entry point and checks, a bug FAQ and optional settings under `.caffeine/`. Intake, planners and reviewers read them. In akari's terms these files are the map: short pointers to where things live.

**Settings format.** Caffeine reads optional [project settings](../skills/intake-task/references/repo-config.md) from `.caffeine/factory.yaml` and role settings from `.caffeine/workers/<role>/worker.md` at the confirmed Git revision. An old `.caffeine/config.json` blocks intake. Move its settings to the supported files and remove the old file before committing the migration.

**Borrowed skills.** Intake can use Matt Pocock's `grilling` skill for the interview, and planners and reviewers use his `codebase-design` when a module interface changes. Cursor's pstack supplies idempotency, prototype and state chart methods for planning and a blast-radius check for review. Caffeine links both collections at tested revisions instead of copying them. The Codex Capture plugin records screenshots and videos for UI review. [Allowlisted sources](../apps/cli/README.md#worker-context)

**Watching and steering.** `caffeine board` shows the blueprint and local jobs. Use `--run DIR` for saved progress or `--scope DIR` for a Lark group. `caffeine route ls` shows each role's route. `caffeine job` starts and continues local jobs by asking Paseo or Herdr to run them.

## One request through the layers

Consider a request in Claude Code to add a “Cancel order” button that refunds orders cancelled before shipment.

| Step | Caffeine decides | Runs on |
| --- | --- | --- |
| Intake | The questions to ask, the brief and the coordinator's run length | Your Claude Code or Codex session |
| Confirm | Nothing moves until you approve the brief and the allowed actions | You |
| Handoff | One coordinator for this issue and revision, with its route pinned | `paseo run` on your Paseo host, with Claude as the harness |
| Plan and build | Whether to plan with a separate planner, and the units with their acceptance checks | Codex workers in Paseo worktrees |
| Checks | Which of your repo's checks prove the result | The worker's harness, inside the worktree |
| Freeze and review | The candidate hash, a reviewer who didn't write it, and the verdict rules | A Pi agent on Paseo |
| Publish | Verify the pushed commit and reviewed tree, then open or recover the PR | GitHub, through `open-reviewed-pr` |

A corrected candidate needs a new freeze. Concurrent reviewers share a round. An interrupted reviewer can resume on the same freeze without spending another round.

## What Caffeine doesn't build

Caffeine owns three decisions. A **Blueprint** defines when engineering work starts and how to verify it. A **Benchmark** measures outcomes on comparable tasks. An **Upgrade** decides whether a tested revision can replace the active one. Run state, approval and independent review belong to the Blueprint.

For changes to Caffeine, follow the [engineering principles](../AGENTS.md#engineering-principles). Start with the smallest useful path through the existing code. For example, the manual delivery preset calls the local delivery controller and a ready ticket uses the existing delivery queue. They share workflow rules and retain their own authorization checks. A new entry point needs neither a new execution engine nor a second queue.

| Job | Owner | What Caffeine does with it |
| --- | --- | --- |
| Model inference | Model providers, through the harness | Names a model and effort per role |
| Agent loop, tool calls, file edits, context, subagents | Claude Code, Codex, Pi, OpenCode | Sends an assignment and reads the result |
| Agent processes, workspaces, worktrees, timelines | Paseo, Herdr, Orca | Calls their CLIs and reads timelines as evidence |
| Issues, branches, PRs | GitHub | Uses the issue as the task record and the PR as the output |
| Chat | Claude Code, Codex, Slack, Lark | Runs intake where the request arrives |
| Interview method | `grilling` | Loads it when a decision is open |
| Repo settings format | [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) | Reads supported fields and Caffeine extensions from the product repo |

## Why keep the layers apart

akari quotes Anthropic's Prithvi Rajasekaran: "every component in a harness encodes an assumption about what the model can't do on its own." Caffeine's rules are assumptions too. A newer model or harness can make one of them unnecessary. Because Caffeine sits on top of the harness and the runtime, we can delete a rule on a branch, rerun the comparison and see whether results got worse. If a lower layer starts doing one of Caffeine's jobs well, that job should move down to it.

What stays in Caffeine is what no single harness or runtime can see. A harness sees one session. Paseo sees its agents. Only the delivery process sees the request from brief to PR, so the confirmed brief, the independent reviewer, the round limit, the single handoff and the gate before anything is published belong there.

## Limits

- A fully unattended issue-to-PR run hasn't been verified. Supervised runs went from issue #17 to PR #21 and from a Lark request to PR #41. [Test record](../apps/cli/README.md#what-has-been-tested)
- OpenCode routes are tested on fixtures only.
- Compatibility with Warp's own product hasn't been tested.
