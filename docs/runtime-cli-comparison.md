# Runtime CLI comparison

Paseo, Herdr and Orca each start an agent, send it a prompt, report its status and return its reply. Their commands and their guarantees differ. This page puts the agent commands side by side so an adapter can map one Caffeine action to each runtime. The [runtime-neutral plan](runtime-neutral-plan.md) builds on it. It was checked on 2026-12-20.

## Versions

| | Paseo | Herdr | Orca |
| --- | --- | --- | --- |
| Version read for this page | 0.21.5 | 0.9.0 | Latest release 1.4.315, dated 2026-12-19 |
| How it was read | Help text of the installed CLI | Help text of the installed CLI. Cells marked "docs" come from the 0.9.5 docs | Docs only. Orca was not installed on the machine used, and its docs pages do not say which version they describe |
| Version Caffeine has tested | 0.20.3 | 0.9.0 | 1.4.310 |

The tested versions come from the [V1 support targets](runtime-adapter-plan.md#v1-support-targets). Nothing on this page was run against a live agent.

## Agent commands

| Action | Paseo 0.21.5 | Herdr 0.9.0 | Orca, docs |
| --- | --- | --- | --- |
| What an agent is | An object with its own ID in a workspace | The recognized process inside a pane | A chat or terminal agent in a worktree |
| Start | `paseo run --provider P --title T --label k=v --no-wait "PROMPT"` | `herdr pane split --current --cwd DIR`, then `herdr agent start NAME --kind KIND --pane ID` | `orca agent launch --agent ID --prompt "PROMPT" --json` |
| Harnesses | `paseo provider ls`. Available on the machine used were claude, codex, opencode and pi | `--kind` takes 23 values, including claude, codex, opencode and pi | `orca agent installed --json`. The docs name claude, codex, opencode, copilot and cursor |
| Model and effort | `--model M --thinking T` | Harness flags after `--` | `--model M --effort L`. Effort needs a model |
| Permission mode | `--mode`, with values set by each provider such as plan or auto | Harness flags after `--` | Not stated |
| List | `paseo ls --label k=v --json` | `herdr agent list` | `orca agent list --json` |
| Status | `paseo inspect ID --json`. Fields include `Status`, `Model`, `Thinking`, `Mode` and `PendingPermissions` | `herdr agent get TARGET`. The status is idle, working, blocked, done or unknown | `orca agent show orca_session_id:ID --json`. The state is working or done |
| Send a prompt | `paseo send ID --prompt-file F --behavior queue --no-wait` | `herdr agent prompt TARGET TEXT`. Herdr types the text into the terminal | `orca agent send orca_session_id:ID "TEXT" --json`. Chat agents only. It returns a request ID |
| Wait for the turn to end | `paseo wait ID --timeout S`. Returns when the agent is idle | `herdr agent wait TARGET --until STATUS`. Herdr does not track turns | `orca agent wait REQUEST_ID --timeout S`. One wait per sent message |
| Read the reply | `paseo logs ID --filter text --json`. Each message has an ID | `herdr agent read TARGET --lines N`. Terminal text | `orca agent read orca_session_id:ID --json`. The conversation |
| Native session ID | Saved as `runtimeInfo.sessionId` in the agent file under `~/.paseo/agents`. `paseo import ID --provider P` adopts an existing session | `agent_session` in `herdr agent get`, after `herdr integration install KIND` | Not stated |
| Retry key after a lost reply | None | None | `--retry-launch OPERATION_ID` and `--retry-request REQUEST_ID` |
| Answer a permission prompt | `paseo permit ls`, `paseo permit allow`, `paseo permit deny` | No command. The status shows blocked, and `herdr agent send-keys` presses keys | Only in the experimental `orca orchestration approve` and `deny` |
| Stop or remove | `paseo stop`, `paseo archive`, `paseo delete` | `herdr pane close` | `orca terminal close --terminal H` and `orca worktree rm`. No agent stop command |
| New worktree | `paseo run --new-workspace worktree --new-branch B` | `herdr worktree create` | `orca worktree create --name N --agent ID` |
| Parent to sub-agent link | Recorded as `ParentAgentId` | None. Agents group by workspace, tab and pane | `--parent-worktree` on the worktree |
| Recurring prompt | `paseo heartbeat create --cron E --expires-in D`. It prompts the same agent | None | `orca automations create --trigger T`. Each run starts a fresh terminal unless `--reuse-session` is set |
| Identity | Agent ID | Name plus pane ID. The name is free again after the agent exits, per the docs | `orca_session_id`. The docs do not say whether it survives a restart |
| Must be running | Paseo daemon | Herdr server | Orca app, or `orca serve` |

## What the differences mean

Proof that a reply belongs to a prompt comes from a different place on each runtime. Paseo gives message IDs. Orca gives a request ID for every message it accepts. Herdr gives terminal text, so the proof has to come from the harness's own transcript.

Paseo is the only one that records which agent started which. It is also the only one that can prompt the same agent on a timer. Orca's automations start a new terminal for each run.

Herdr needs a pane before it can start an agent, and it needs the integration for a harness before it reports that harness's session ID. On the machine used, `herdr integration status` reported every integration as not installed.

## Sources

- Paseo and Herdr: `--help` on each command named above, plus `paseo provider ls` and `herdr integration status`.
- Herdr docs: [agent automation](https://herdr.dev/tui/docs/agent-automation/).
- Orca docs: [CLI reference](https://orca.dev/docs/cli/reference), [automations](https://orca.dev/docs/cli/automations), [orchestration](https://orca.dev/docs/cli/orchestration) and the [changelog](https://orca.dev/changelog).
