# Paseo managed runtime

For controller runs on Paseo, follow [local delivery](runtime.md#local-delivery) or [host PR delivery](runtime.md#host-pr-delivery). This guide covers managed handoffs and [explicit agent coordination](runtime.md#paseo-agent-coordination). Use this guide after [runtime selection](runtime.md). `PASEO` denotes the executable resolved on the selected host. Keep its identity in the run record.

## Setup

### Host and workspace

Resolve the Paseo CLI once: the execution host's configured CLI or `paseo` on PATH; on this Mac the bundled fallback is `/Applications/Paseo.app/Contents/Resources/bin/paseo`. Preserve the selected daemon (`--host` or `--home`, when applicable) across every command. Do not switch to a different daemon after a connection failure.

Inside a Paseo agent, set `backends.paseo.host` in `workers.yaml` to the local daemon's `127.0.0.1:PORT` or `localhost:PORT`, with a numeric port and no URL scheme. The job adapter refuses to call Paseo without an explicit endpoint when `PASEO_HOST` or `PASEO_HOME` is set.

Read installed `run`, `send`, `inspect`, `wait`, and workspace help. Run `PASEO provider diagnostic <provider> --json` and `PASEO provider models <provider> --thinking --json` for each selected provider. When Fast is selected, check the development model's Fast capability and verify the actual turn at launch. For Pi roles, also require `pi auth check --provider openai-codex --model <bare GPT model ID> --json` to report ready on the same host. If login is needed, ask the user to complete it without exposing credentials.

Resolve the caller's workspace or match the requested directory with `PASEO workspace ls --json`. Pass the exact workspace ID at launch.

A job started from a Paseo agent in another directory gets its own local workspace at the job's checkout.

Create a new worktree only under the [worktree reuse rules](kickoff.md#reuse-worktrees). Use `PASEO workspace create --isolation worktree --mode branch-off --base <ref> --new-branch <name>`.

### Coordinator

```text
PASEO run --no-wait --json --workspace <workspace_id> --title "<run>/coordinator/1" --provider claude --model <selected-coordinator-model> --thinking <selected-effort> --mode auto "<preflight prompt>"
```

Launch the coordinator in Paseo `auto` mode. In `default` mode, every first use of a tool sends a permission prompt to the person.

Record the Claude session ID from `runtimeInfo.sessionId` in `~/.paseo/agents/<slug>/<agent_id>.json`. Follow the [launch gate](launch-gate.md) before dispatch.

A managed invoker registers the coordinator and its own receiving agent on the first tick.

```sh
caffeine heartbeat tick --run "$run" --coordinator "$coordinator_agent_id" --notify "$invoker_agent_id"
```

Add `--runtime paseo` when the run has no recorded runtime. Schedule subsequent ticks with a Paseo heartbeat on the invoker using the prompt `caffeine heartbeat tick --run "$run"` with the saved run path. For a terminal loop, run `caffeine heartbeat run --run "$run" --every 20m --expires-in 12h`. A background shell watcher stops after 2 hours in Claude Code. The tick sends changes to the invoker, who answers permissions under [Wait](launch-gate.md#wait) and reports changes to the user. Record the Paseo heartbeat ID in the run record and use `delete_heartbeat` when the coordinator reports the end of the run. An unmanaged invoker has no heartbeat. It tells the user that status checks occur when the user asks for them.

### Change effort or model

For a managed owner, use Paseo `update_agent` on its recorded agent ID with `settings: {model: "claude-opus-5-5", thinkingOptionId: "high"}`, substituting any pinned overrides.

## Recovery

Read the run record, then inspect the recorded agent and a bounded slice of its timeline:

```text
PASEO inspect <agent_id> --json
PASEO logs <agent_id> --tail 20 --json
```

The blocking `send` can time out after ten minutes. Use `--no-wait` and reconcile the recorded attempt before retrying.

For a usable idle session, try one manual compaction through Paseo:

```text
PASEO send <agent_id> --no-wait --json "/compact Preserve the objective, accepted plan, authorization, checkpoint path, completed work, remaining tasks, and candidate identity."
PASEO wait <agent_id> --timeout 60 --json
```

### Stop and archive

Stop only an owned agent with `PASEO stop <agent_id> --json`. Verify that its turn and commands have settled before running `PASEO archive <agent_id> --json`. Confirm the archive. Preserve unrelated agents and services.
