# Runtime-neutral delivery plan

**Build plan, agreed on 2026-12-20. Item 1 is built.** Each item is one brief and one pull request through the [default delivery path](../README.md#default-delivery-path), and each starts when the requester says so.

## Goal

A team that already runs its agents on Paseo, Herdr or Orca adds Caffeine and keeps that runtime. The coordinator is a session on the runtime they use. It creates its sub-agents there, and the Blueprint decides what each one does and when the work may advance.

Today that is true only on Paseo. On Herdr and Orca, Claude Code and Codex run as one headless process per prompt, and the runtime only supplies a terminal.

## What the code does today

| Area | Today | Where |
| --- | --- | --- |
| Shared worker interface | Five actions: launch, find, observe, submit, receipt | [`RuntimeAdapter`](../packages/core/src/jobs/runtime.ts) |
| Paseo workers | The adapter calls `paseo run`, `send`, `inspect` and `logs` | [`paseo-runtime.ts`](../packages/runtimes/src/paseo-runtime.ts) |
| Herdr and Orca with Claude Code or Codex | A new headless process for each prompt, in a pane or terminal | [`turn-host.ts`](../packages/runtimes/src/turn-host.ts) |
| Herdr and Orca with Pi | Started by the runtime, prompted over a private socket | [`pi-harness.ts`](../packages/runtimes/src/pi-harness.ts) |
| Coordinator handoff | Calls `paseo ls` and `paseo run` directly | [`dispatch-once.ts`](../packages/core/src/intake-task/dispatch-once.ts) |
| Managed delivery gate | Refuses Herdr and Orca with "PR delivery requires Paseo" | [`runtime-selection.ts`](../packages/core/src/shared/runtime-selection.ts) |
| Decision recorder | Host-neutral logic that only accepts the name `paseo` | [`paseo.ts`](../packages/delivery/src/paseo.ts) |
| Runtime with nothing chosen | Uses the linked default or the sole installed runtime for local delivery and standalone jobs | See item 1 |
| Coordinator watcher | A Paseo heartbeat | [`paseo.md`](../skills/deliver-task/references/paseo.md) |

The [runtime CLI comparison](runtime-cli-comparison.md) lists the agent commands of the three runtimes and the versions read.

## Decisions

The requester settled these on 2026-12-20.

1. The runtimes are there to manage the group of agents. Calling a model through them is not the point.
2. The coordinator can be a session on Paseo, Herdr or Orca. Which one depends on what the user runs.
3. Caffeine does not assume Paseo. Support for the three can land one at a time.
4. Caffeine may build its own heartbeat for a runtime that has none. This is the explicit exception that the [engineering principles](../AGENTS.md#engineering-principles) ask for, and it covers a tick command and a loop. It does not cover a general scheduler.
5. OpenCode, GLM and DeepSeek are out of this stage. The plan covers Claude Code, Codex and Pi.

These follow from recommendations the requester did not object to. Any of them can change before its item starts.

- The coordinator creates sub-agents through `caffeine job`, so one skill text serves all three runtimes and the duplicate-send protection stays in code.
- On Herdr, a prompt that reaches a replaced agent is detected and the run stops. It cannot be prevented with Herdr 0.9.0 commands.
- The code controller in [`delivery.ts`](../packages/delivery/src/delivery.ts) stays as the path with no coordinator session.
- Fork pull requests stay on Paseo.
- Binding a Blueprint to an agent the user already started comes after item 5.
- The Lark and Slack delivery path does not change.

## Target design

One coordinator skill and one worker command serve every runtime. Three pieces sit under them.

- **Runtime adapter.** One thin file per runtime maps the five actions to that runtime's agent commands.
- **Evidence reader.** One file per harness proves from the native transcript that the saved session answered the exact prompt with the pinned model and effort. Readers exist for [Claude Code](../packages/runtimes/src/claude-harness.ts), [Codex](../packages/runtimes/src/codex-harness.ts) and Pi.
- **Job store.** The existing [store](../packages/core/src/jobs/store.ts) records each launch and send before it happens, so a lost reply is reconciled and never resent.

## Build order

| Item | Outcome | Needs |
| --- | --- | --- |
| 1 | A new run picks a runtime without assuming Paseo | Nothing |
| 2 | A recorded pass or fail for agent commands on Herdr and Orca | Herdr integrations, Orca installed, a few paid model turns |
| 3 | `caffeine job` starts a Paseo worker from a role's route | Item 1 |
| 4 | Herdr workers run as Herdr agents | Item 2 passes for Herdr |
| 5 | Orca workers run as Orca agents | Item 2 passes for Orca |
| 6 | Intake hands off to a coordinator on any ready runtime | Item 3, then 4 and 5 as they land |
| 7 | A heartbeat watches the coordinator on every runtime | Item 3 |
| 8 | The coordinator skill is the same text on every runtime | Items 6 and 7 |
| 9 | Old paths are removed one at a time | Items 4, 5 and 8 live |

Items 1 and 2 can run side by side. Items 4 and 5 are independent of each other.

### Item 1: choose a runtime without assuming Paseo

**Status:** Built.

A new run resolves its runtime in this order: command line, task, named Blueprint, repository setting, linked machine default, then the only installed runtime. With more than one installed and none chosen, the command exits 3, lists what it found and names `caffeine runtime link NAME`. With none installed and none chosen, it exits 3 and reports that none were found.

- Change `effectiveRuntime` in [`named-blueprints.ts`](../packages/core/src/workflow/named-blueprints.ts). Its last line returns Paseo with the source `legacy`.
- Change the four other fallbacks: [`runtime-main.ts`](../apps/cli/src/runtime-main.ts) lines 195 and 198, [`delivery-main.ts`](../apps/cli/src/delivery-main.ts) line 93 and [`jobs/runtime.ts`](../packages/core/src/jobs/runtime.ts) line 161.
- Reuse `detect` from `runtime-main.ts` for the installed check. Pass it in so the core package starts no process on its own.
- Leave saved runs alone. A pin with no runtime field still means Paseo, because that run did run on Paseo.
- Update the sentences that state the default in [`cli-reference.md`](cli-reference.md), [`runtime-adapter-plan.md`](runtime-adapter-plan.md), [`repo-config.md`](../skills/intake-task/references/repo-config.md) and [`runtime.md`](../skills/deliver-task/references/runtime.md). Sync the `runtime.select` row of the feature map.

Check with `bun run build`, then `bun test ./tests/runtime/workflow/named-blueprints.test.ts ./tests/runtime/workers/runtime-selection.test.ts`. The new cases are no runtime installed, one installed, two installed with a linked default, and two installed with none.

In scope: a runtime missing from PATH, and a runtime whose `--version` fails, which counts as not installed. An unusual `HOME` or `XDG_CONFIG_HOME` must not crash. Anything else about those paths goes to a follow-up.

One visible change: a machine with Paseo and Herdr both installed and no linked default now stops and asks. Running `caffeine runtime link paseo` once restores the old behaviour.

### Item 2: probe agent commands on Herdr and Orca

**Status:** The Orca half ran on 2026-12-20. See the [Orca live probe](runtime-cli-comparison.md#orca-live-probe). The Herdr half waits.

This item adds a probe and records results. It changes no product code.

The probe runs four cases on a disposable checkout for each runtime.

1. Start a builder and a reviewer with agent commands and send each one prompt. Each prompt appears once in its own transcript and not in the other.
2. Kill the caller after the send and before the reply. A fresh process finds the reply without sending again.
3. Replace an agent under the same name and pane. The identity check refuses before any prompt is sent.
4. Make an agent stop at a permission prompt. The status reports it and nothing answers it.

It also records whether Claude Code and Codex accept the pinned flags for session ID, model, effort and permission mode when Herdr starts them interactively.

- Add `tests/runtime/workers/agent-command-live.ts`, opt-in in the style of [`native-harness-live.ts`](../tests/runtime/workers/native-harness-live.ts).
- Write the results into [`runtime-adapter-plan.md`](runtime-adapter-plan.md) and replace each "not stated" cell in the [comparison](runtime-cli-comparison.md) with what the probe saw.

The requester supplies three things. Herdr needs `herdr integration install claude` and `herdr integration install codex`, which add hook files under `~/.claude` and `~/.codex`. Orca needs an install. The probe needs a few low-effort turns on `claude-haiku-5-5` and `gpt-6.2-sol`, the models the existing live probe uses.

A runtime that fails case 1, 2 or 3 keeps headless turns for Claude Code and Codex, and its adapter item waits for a new decision.

### Item 3: start Paseo workers from a role

`caffeine job start --role ROLE` resolves the provider, model and effort from the pinned routes and launches the worker through the Paseo adapter. Issue #95 asks for the same outcome. Its OpenCode part stays out of this item.

- Widen the Paseo provider list in [`jobs/runtime.ts`](../packages/core/src/jobs/runtime.ts) line 16 from `claude` and `pi` to include `codex`.
- Add `--role` to [`job-main.ts`](../apps/cli/src/job-main.ts) and resolve it with the route picker that delivery already uses.
- Label each worker with its run and role through `paseo run --label`, and find it again by label.

Check with `bun test ./tests/runtime/workers/paseo-runtime.test.ts ./tests/runtime/workers/jobs.test.ts`, then one live Codex job on Paseo with a lost launch reply.

### Item 4: Herdr workers as Herdr agents

Claude Code and Codex workers on Herdr start with `herdr agent start` and take prompts with `herdr agent prompt`. They appear in Herdr's agent list by name.

- Add `packages/runtimes/src/herdr-agent-runtime.ts` with the five actions. Launch splits a pane when none is assigned, then starts the agent. Submit checks name, pane, checkout and session, then prompts. Receipt comes from the harness evidence reader.
- Select it in the `adapter` function of [`jobs.ts`](../packages/delivery/src/jobs.ts).
- Add an observed status for an agent that waits on a permission prompt.
- Keep reserved panes from `host.json` working. They become optional.

Check with a new `tests/runtime/workers/herdr-agent-runtime.test.ts` that uses a CLI double, then `bun run test:recovery`, then one live reviewed local change.

In scope: one Herdr session, local machine, Herdr 0.9.0. Remote Herdr and other versions go to a follow-up.

### Item 5: Orca workers as Orca agents

**Status:** Waiting. On 2026-12-20 the requester decided that Caffeine keeps setting the permission mode for every worker. This item starts once `orca agent launch` can set that mode for each launch. See the [decision](runtime-cli-comparison.md#decision).

Claude Code and Codex workers on Orca start with `orca agent launch` and take prompts with `orca agent send`. Each launch and send carries Orca's retry key.

- Add `packages/runtimes/src/orca-agent-runtime.ts` with the five actions. Receipt uses `orca agent wait` on the request ID, then `orca agent read`.
- Select it in the same `adapter` function.
- Drop the dedicated profile requirement for this path if item 2 showed that the session ID is unique.

Check with a new `tests/runtime/workers/orca-agent-runtime.test.ts`, then `bun run test:recovery`, then one live reviewed local change.

In scope: chat agents on the local machine. Terminal agents need the experimental orchestration commands and stay out.

### Item 6: hand off to a coordinator on any runtime

Status for #246. Managed handoff and decision recording use the coordinator capability. Paseo supplies the adapter. Herdr and Orca support their existing local delivery paths.

Intake starts the coordinator on the chosen runtime and the recorder accepts its decisions.

- In [`dispatch-once.ts`](../packages/core/src/intake-task/dispatch-once.ts), replace the direct `paseo` calls with adapter actions that [`dispatch-once-main.ts`](../apps/cli/src/dispatch-once-main.ts) passes in. Lookup by title becomes `find`. The launch with a READY token becomes `launch`.
- In [`runtime-selection.ts`](../packages/core/src/shared/runtime-selection.ts), add a `coordinator` capability per runtime and make `deliveryRuntime` read it. It has 14 callers.
- In [`paseo.ts`](../packages/delivery/src/paseo.ts), let `validateSettings` accept any runtime with that capability. Add `caffeine workflow advance` and keep `caffeine workflow paseo` as an alias. Saved state file names stay as they are.
- Refuse a fork pull request on Herdr and Orca with a message that names Paseo.

Check with `bun test ./tests/runtime/dispatch-once.test.ts ./tests/runtime/workflow/paseo.test.ts ./tests/runtime/import-boundaries.test.ts`.

### Item 7: heartbeat

Status for #243. The tick and loop are implemented with Paseo session adoption. Herdr and Orca registration depends on session adoption from items 4 and 5.

A tick checks the coordinator once. A loop runs the tick on an interval until the run ends or the loop expires.

- Add `caffeine heartbeat tick --run DIR`. It reads the coordinator's status through the adapter, including a wait on a permission prompt. It prints one JSON line. When the state changed since the last tick, it sends one prompt to the session that started the run, through the job store.
- Add `caffeine heartbeat run --run DIR --every 20m --expires-in 12h`.
- On Paseo, the existing Paseo heartbeat prompt runs the tick. On Herdr and Orca, Caffeine starts the loop in a pane or terminal on that runtime, where the user can see it and stop it.

Check with a new `tests/runtime/workflow/heartbeat.test.ts`. The cases are no change, a change, two loops for one run, expiry, and a finished run.

In scope: intervals from 1 to 60 minutes, an expiry of at most 24 hours, and one loop per run. A second loop for the same run exits. Missed ticks are skipped. A closed or unread stdout must not crash the tick.

### Item 8: one coordinator skill

Status for #246. The shared guide uses job commands for coordinator sub-agents on Paseo and the heartbeat from item 7 for the invoker. Herdr and Orca have separate setup and recovery guides for controller delivery. Coordinator support on those runtimes depends on items 4, 5 and 6.

The coordinator follows the same text on every runtime and creates sub-agents with `caffeine job start`, `send` and `status`.

- Follow [author-skill](../skills/author-skill/SKILL.md).
- Rewrite the runtime table and local delivery section of [`runtime.md`](../skills/deliver-task/references/runtime.md).
- Trim [`paseo.md`](../skills/deliver-task/references/paseo.md) to setup and recovery. Add `herdr.md` and `orca.md` of the same shape.
- Point the watcher paragraph at the heartbeat from item 7.

Check with one reviewed local change on each ready runtime, on a project of a different kind from Caffeine. In each run the coordinator and its sub-agents are visible in the runtime, and a restart mid-review resumes the same agents.

### Item 9: remove the old paths

Each removal is its own pull request and lands only after `bun run test:recovery` and one live run pass without the old path.

1. The headless turn runner in [`turn-host.ts`](../packages/runtimes/src/turn-host.ts).
2. The private Pi socket on Herdr, if Pi passes item 2's cases as a Herdr agent.
3. The dedicated profile inventory in [`orca-identity.ts`](../packages/runtimes/src/orca-identity.ts).

The Paseo coordinator and the code controller are not on this list.

## Deferred

OpenCode as a harness, and the GLM and DeepSeek models it brings, wait for a later stage. Once items 4 and 5 are live, the work is one evidence reader on top of the existing [verifier](../packages/core/src/routes/verify/opencode.ts), one entry in the harness list in [`jobs/runtime.ts`](../packages/core/src/jobs/runtime.ts) and one in the selector in [`native-route.ts`](../packages/delivery/src/native-route.ts). All three runtimes already list OpenCode as an agent they can start.

## Risks

- **Item 2 can fail.** The earlier probes found that Herdr 0.9.0 delivered a prompt to a replaced agent, and that Orca 1.4.x missed a duplicate session. Both are recorded in [`runtime-adapter-plan.md`](runtime-adapter-plan.md) and [`orca.md`](orca.md). A failure keeps headless turns on that runtime.
- **Orca is known from its docs only.** No command in the Orca column has been run.
- **Codex on Herdr has no session ID that Caffeine chooses.** Claude Code accepts one at launch. Codex reports its own, so the Herdr integration or the Codex session files must supply it.
- **Interactive agents can stop at a permission prompt.** Headless turns never do. The controller and the heartbeat both need the waiting state from items 4 and 5.
