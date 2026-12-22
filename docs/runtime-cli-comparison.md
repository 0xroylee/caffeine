# Runtime CLI comparison

Paseo, Herdr and Orca each start an agent, send it a prompt, report its status and return its reply. Their commands and their guarantees differ. This page puts the agent commands side by side so an adapter can map one Caffeine action to each runtime. The [runtime-neutral plan](runtime-neutral-plan.md) builds on it. It was checked on 2026-12-20.

## Versions

| | Paseo | Herdr | Orca |
| --- | --- | --- | --- |
| Version read for this page | 0.21.5 | 0.9.0 | 1.4.315 |
| How it was read | Help text of the installed CLI | Help text of the installed CLI. Cells marked "docs" come from the 0.9.5 docs | Help text of the installed CLI, then a [live probe](#orca-live-probe) |
| Version Caffeine has tested | 0.20.3 | 0.9.0 | 1.4.310 and 1.4.315 for local Pi delivery |

The tested versions come from the [V1 support targets](runtime-adapter-plan.md#v1-support-targets). The Paseo and Herdr columns were not run against a live agent. The Orca column was.

## Agent commands

| Action | Paseo 0.21.5 | Herdr 0.9.0 | Orca 1.4.315 |
| --- | --- | --- | --- |
| What an agent is | An object with its own ID in a workspace | The recognized process inside a pane | A chat or terminal agent in a worktree |
| Start | `paseo run --provider P --title T --label k=v --no-wait "PROMPT"` | `herdr pane split --current --cwd DIR`, then `herdr agent start NAME --kind KIND --pane ID` | `orca repo add --path DIR` once for a checkout Orca does not know, then `orca agent launch --agent ID --worktree path:DIR --surface chat --prompt "PROMPT" --json` |
| Harnesses | `paseo provider ls`. Available on the machine used were claude, codex, opencode and pi | `--kind` takes 23 values, including claude, codex, opencode and pi | `orca agent installed --json`. On the machine used it listed 10, including claude, codex, opencode and pi |
| Model and effort | `--model M --thinking T` | Harness flags after `--` | `--model M --effort L`. Effort needs a model |
| Permission mode | `--mode`, with values set by each provider such as plan or auto | Harness flags after `--` | No flag on `orca agent launch`. Orca uses the global `agentPermissionDefault`, which ships as full access, with optional per-agent `agentPermissionOverrides`. The probe saw full access for both harnesses (`--dangerously-skip-permissions` for Claude Code and `danger-full-access` for Codex) |
| List | `paseo ls --label k=v --json` | `herdr agent list` | `orca agent list --json`. It leaves out a chat that has had no turn yet and a chat whose repo entry was removed |
| Status | `paseo inspect ID --json`. Fields include `Status`, `Model`, `Thinking`, `Mode` and `PendingPermissions` | `herdr agent get TARGET`. The status is idle, working, blocked, done or unknown | `orca agent show orca_session_id:ID --json`. The state is working, done, waiting or blocked. The probe saw the first three |
| Send a prompt | `paseo send ID --prompt-file F --behavior queue --no-wait` | `herdr agent prompt TARGET TEXT`. Herdr types the text into the terminal | `orca agent send orca_session_id:ID "TEXT" --json`. Chat agents only. It returns a request ID. A busy chat queues the message |
| Wait for the turn to end | `paseo wait ID --timeout S`. Returns when the agent is idle | `herdr agent wait TARGET --until STATUS`. Herdr does not track turns | `orca agent wait REQUEST_ID --timeout S`. The prompt given at launch has no request ID, so it cannot be waited on |
| Read the reply | `paseo logs ID --filter text --json`. Each message has an ID | `herdr agent read TARGET --lines N`. Terminal text | `orca agent read orca_session_id:ID --json`. The conversation. A queued message is missing until its turn starts |
| Native session ID | Saved as `runtimeInfo.sessionId` in the agent file under `~/.paseo/agents`. `paseo import ID --provider P` adopts an existing session | `agent_session` in `herdr agent get`, after `herdr integration install KIND` | No command reports it. Orca passes `--session-id` to Claude Code, and the Codex thread ID is in the rollout file |
| Retry key after a lost reply | None | None | `--retry-launch OPERATION_ID` accepts an ID the caller makes up. `--retry-request REQUEST_ID` replays a stored send receipt using its request ID |
| Answer a permission prompt | `paseo permit ls`, `paseo permit allow`, `paseo permit deny` | No command. The status shows blocked, and `herdr agent send-keys` presses keys | Nothing for an agent started with `agent launch`. `orca orchestration deny` covers experimental orchestration workers only |
| Stop or remove | `paseo stop`, `paseo archive`, `paseo delete` | `herdr pane close` | `orca terminal close --terminal H` closes a terminal agent. `orca worktree rm` stops a chat by deleting its linked worktree. No command stops a chat in a repo's main checkout |
| New worktree | `paseo run --new-workspace worktree --new-branch B` | `herdr worktree create` | `orca worktree create --name N --agent ID`. The worktree lands in `~/orca/workspaces/REPO/N` on branch `GITUSER/N` |
| Parent to sub-agent link | Recorded as `ParentAgentId` | None. Agents group by workspace, tab and pane | `--parent-worktree` on the worktree |
| Recurring prompt | `paseo heartbeat create --cron E --expires-in D`. It prompts the same agent | None | `orca automations create --trigger T`. Each run starts a fresh terminal unless `--reuse-session` is set |
| Identity | Agent ID | Name plus pane ID. The name is free again after the agent exits, per the docs | `orca_session_id`. It survives an app restart. Orca never refuses an old one. After a send to a chat whose folder was removed, only `agent wait` returned a structured `refused` verdict. `agent read` showed the missing folder as an error entry. The CLI source shows that a surviving client can receive the request ID in `error.data.orchestrationRequestId` after a lost send reply. If the client dies before printing the ID, the caller lacks it for `agent wait` and can see the error with `agent read` |
| Must be running | Paseo daemon | Herdr server | Orca app, or `orca serve`. With the app closed, every agent command fails with `runtime_unavailable` and the harness process keeps running |

## What the differences mean

Proof that a reply belongs to a prompt comes from a different place on each runtime. Paseo gives message IDs. Orca gives a request ID for every message sent with `agent send`, and none for the prompt given at launch. Herdr gives terminal text, so the proof has to come from the harness's own transcript.

Paseo is the only one that records which agent started which. It is also the only one that can prompt the same agent on a timer. Orca's automations start a new terminal for each run.

Herdr needs a pane before it can start an agent, and it needs the integration for a harness before it reports that harness's session ID. On the machine used, `herdr integration status` reported every integration as not installed.

Paseo and Herdr let the caller choose the permission mode for each agent. Orca applies its settings at launch, so modes can differ by harness and the caller has no flag to set the mode for one launch.

## Orca live probe

The probe ran on 2026-12-20 against Orca 1.4.315 in a disposable checkout. It made six chat launches, two terminal launches and eleven sends, on `claude-haiku-5-5` and `gpt-6.2-sol` at low effort. It covers the Orca half of [item 2](runtime-neutral-plan.md#item-2-probe-agent-commands-on-herdr-and-orca) of the plan.

| Case | Result | What the probe saw |
| --- | --- | --- |
| Two workers in one checkout | Pass | Each prompt appeared once, in its own conversation and native transcript, and not in the other |
| Lost reply on launch | Pass | The caller chose the operation ID. Rerunning the exact command returned the same agent whether or not the first attempt had arrived. Changed arguments were refused |
| Lost reply on send | Partly | Replay with a saved request ID sent nothing twice. A client killed before the reply prints nothing, so the ID is lost. Reading first and resending only when the prompt was absent gave one delivery in the one case run. It was not tested under a race |
| Identity | Fail | A send to a chat whose worktree was removed returned `accepted`. Only `agent wait` reported `refused`. `agent list` and `agent show` left out some live agents. No prompt reached a wrong agent |
| App restart | Pass | A chat kept its session ID and its harness process across a quit and reopen |
| Permission prompt | Finding | Every launch ran with full access. A shell command ran without asking |

The terminal launches stopped at a first-run menu of the harness, so `terminal send` was not tested.

### Decision

On 2026-12-20 the requester decided that Caffeine keeps setting the permission mode for every worker. Claude Code and Codex workers on Orca stay on headless turns, where Caffeine limits a builder to its checkout and keeps a reviewer read-only. [Item 5](runtime-neutral-plan.md#item-5-orca-workers-as-orca-agents) waits until `orca agent launch` can set the mode for one launch.

An adapter built later also has to handle four other gaps the probe found.

- A send has no retry key the caller can choose. If the adapter has the request ID, it can replay the exact command with `--retry-request`. If the client dies before printing the ID, the adapter has to read before it resends, and it must be the only sender to an idle agent.
- `agent list` is not a full inventory, so the adapter cannot prove that no second agent exists by listing.
- A chat in a repo's main checkout cannot be stopped from the CLI.
- The native session ID has to be found from the harness process or its transcript.

## Sources

- Paseo and Herdr: `--help` on each command named above, plus `paseo provider ls` and `herdr integration status`.
- Herdr docs: [agent automation](https://herdr.dev/tui/docs/agent-automation/).
- Orca: `--help` and `orca agent-context` on the installed CLI, and the live probe above.
- Orca docs: [CLI reference](https://orca.dev/docs/cli/reference), [automations](https://orca.dev/docs/cli/automations), [orchestration](https://orca.dev/docs/cli/orchestration) and the [changelog](https://orca.dev/changelog).
