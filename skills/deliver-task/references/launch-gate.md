# Launch gate: preflight, route verification, sending the assignment

Before launching any role, [scope its skills and MCP tools](worker-context.md) and record the requested limits in the run record.

## Token first

Generate the attempt token before the launch call (`<ROLE><n>-<8 hex>`), write it to the run directory, and use it in the preflight prompt. A placeholder in the preflight is a recorded deviation.

## Preflight

Every fresh role starts with a harmless preflight prompt: identify the role and the attempt token, require a brief `READY <token>` reply, and prohibit tools, repository work, implementation and delegation until the assignment arrives. This is an instruction, not enforced isolation. Launch in the background and save the returned agent ID immediately.

Use these CLI examples for a Claude planner and for Pi. Other Claude roles use `--mode auto`. For a file-based Claude worker, use the [scoped launch](worker-context.md#apply-the-limit-at-launch).

```text
PASEO run --no-wait --json --workspace <workspace_id> --title "<run>/<role>/<attempt>" --provider claude --model <selected-Claude-model> --thinking <effort> --mode plan "<preflight prompt>"
PASEO run --no-wait --json --workspace <workspace_id> --title "<run>/<role>/<attempt>" --provider pi --model <selected-Pi-model> --thinking <effort> "<preflight prompt>"
```

Set the Paseo mode at every launch:

| Role | Mode |
| --- | --- |
| Coordinator, Claude builder or fixer, other Claude worker | `auto` |
| Claude planner | `plan` |
| Codex | `auto-review` |
| Pi | no mode flag |
| OpenCode builder | `build`, with `auto_accept` on; boundaries held by instruction only |
| OpenCode reviewer | `plan` |

Do not launch a role in `default` mode. That mode sends every new tool's permission prompt to the person.

Use the selected model from the role table. Do not give Pi Claude-specific modes. Preserve configured permissions. Save the launch receipt and extract the agent ID even when a workspace notice precedes the JSON. The coordinator launch in `kickoff.md` uses the same preflight and the same verification.

For a Codex build or fix with Fast enabled, launch through Paseo `create_agent` with `provider: "codex/<selected-model>"`, the worktree's `workspaceId`, the preflight as `initialPrompt`, and `settings: {modeId: "auto-review", thinkingOptionId: "<selected-effort>", features: {service_tier: "priority"}}`. Read the installed provider's feature schema. If it exposes the older boolean for Fast, use `features: {fast_mode: true}`. Use the selected provider's equivalent if another fast-capable route was requested. Fast and reasoning effort are separate settings. For an explicit standard-speed override, request the provider's standard tier and verify it on the worker turn.

For an OpenCode builder, use `create_agent` with `provider: "opencode/<model>"` and `settings: {modeId: "build", thinkingOptionId: <effort>, features: {auto_accept: true}}`; omit `thinkingOptionId` for `none`. For a reviewer, use `paseo run --provider opencode --model <model> --thinking <effort> --mode plan` (omit `--thinking` for `none`).

Catalog checks report availability only; a recorded mismatch still stops the run (verify exit 4 / pick exit 1). Before each role’s first launch, prefer `caffeine route pick --pin <routes.json> --role <role>`. At kickoff, `--all` checks every worker role; `--role` checks one. Ask the requester about approval only for roles this run uses. Launch only a selected route. For `needs-approval`, ask the requester and record their exact words with `pick --role <role> --approve <candidate> --approval "<words>"`; use `--decline` if refused. Approval applies only to the named candidate. If it becomes unusable, approval exits 6; the next pick checks later candidates and may ask again.

### Pin each reviewer before launch

With a route pin, run `caffeine route pick --pin <routes.json> --role review --attempt <READY-token>` separately for each reviewer, even after a shared kickoff pick. Use a fresh token and launch only the selected route. For a blocked or approval-pending selection resolve the decision first and pick again with a new token. Serialize journal writes. After recording the selected route and launch receipt, reviewers can start concurrently.

Verify the initial READY with that same token and agent ID. After compaction request [fresh proof](recovery.md) from the same agent. A later fallback for a sibling leaves the original launch selection intact. Never reuse a prior launch token for a replacement or to bypass a failed selection. Lark requires a successful verification for every required checkpoint reviewer.

## Verify the route from runtime evidence

```text
PASEO wait <agent_id> --timeout 60 --json
PASEO inspect <agent_id> --json
PASEO logs <agent_id> --tail 20 --json
```

Confirm fresh identity, workspace, the `READY <token>` reply, provider, exact model, thinking and mode. `inspect` exposes `Provider`, `Model`, `Thinking`, `Mode`, `Cwd`, `Status` (Paseo 0.15.2; use the current version's fields). Run `routes.mjs verify --agent <agent_id> --token <token> --pin <routes.json> --role <role>` and stop on any exit other than 0. Exit 4 means a mismatch: stop and report; never re-pick. For an unpinned route, use `--provider <provider> --model <model> --effort <effort> [--mode <mode>] [--fast]` instead. Mode is inspect-only evidence.

- Claude: joins the READY response to its API request for model and effort.
- Codex: checks the READY turn context and daemon service tier.
- Pi: checks the READY message and preceding model and thinking changes.
- OpenCode: checks the READY message model and selected variant. Verification is tested on fixtures only.

### Claude record selection

Each row names the actor, the moment, the record and the stop condition. The actor records the matched `requestRef`, model and effort in the run record. An unmatched request is not evidence. The actor stops and reports on a missing or mismatched record.

| Case | Actor and moment | Record to select | Stop and report if |
| --- | --- | --- | --- |
| Launch (coordinator or Claude worker) | The invoker, after `PASEO wait` returns the READY turn. | The assistant record whose text is `READY <token>`. A single trailing period and surrounding whitespace are tolerated. | No record has the exact token, or the model or effort differ from the selected route. |
| Reused invoker checks itself at kickoff (managed or unmanaged) | The invoker, in its current kickoff turn, before substantive work. | The record that issued the command: the last printed record. | The model or effort differs from the selected coordinator route. |
| Self model or effort update | The coordinator, as the next action after the `update_agent` result, with no tool call between. | The record that issued the command: the last printed record. Its `requestRef` is the first request after the update. | The last `requestRef` equals the request that called `update_agent`, or the observed model or effort differs from the target. |
| Controller model or effort update | A separate controller, after `update_agent` on the idle coordinator. The tokened acknowledgement is the next and only turn. | The first distinct `requestRef` after that prompt. | The first request is missing, or its model or effort differs from the target. |
| Separate verifier checks a reused invoker | A verifier that does not own the session, before substantive work. | The exact response to the tokened prompt that the verifier sent. | The token is not matched, or the model or effort differ from the selected route. |

Facts for the two self rows: the transcript writes the assistant record that issued a tool call before the tool result. The last printed non-sidechain record is the record that issued this command. Run the command with N=5 for a self check. For a self update, each earlier row with the old `requestRef` shows the old effort.

Rules for every row: match the token or a transcript link to the exact sent prompt. A timestamp after a queued send alone is not evidence. Do not queue a message from a session to itself. For a model change, also match the Claude session ID before and after the update. Repeat the check at kickoff and after each model or effort change on the same session.

Run this read-only command with a Claude session ID or Paseo agent ID and a count N. Inspect the transcript to match the prompt and response when another verifier sends it.

```sh
python3 -I - <session-or-agent-id> <N> <<'PYCODE'
import json, sys
from pathlib import Path
h=Path.home(); key=sys.argv[1]; n=int(sys.argv[2])
a=list((h/'.paseo/agents').glob('*/'+key+'*.json'))
if len(a)>1: raise SystemExit('Ambiguous agent ID')
s=json.loads(a[0].read_text())['runtimeInfo']['sessionId'] if a else key
p=list((h/'.claude/projects').glob('*/'+s+'.jsonl'))
if len(p)!=1: raise SystemExit('Expected one transcript')
r=[json.loads(x) for x in p[0].open()]; q={x['id']:x for x in r if x.get('type')=='api-request'}
rows=[x for x in r if x.get('type')=='assistant' and not x.get('isSidechain')]
print("assistant_records", len(rows))
for x in rows[-n:]:
 ref=x.get('requestRef'); req=q.get(ref,{})
 print(x.get('timestamp'), ref, x.get('message',{}).get('model'), req.get('params',{}).get('output_config',{}).get('effort'))
PYCODE
```

Unknown or mismatched explicit settings block release: stop the owned worker and report the gap.

## Send

For a Caffeine managed coordinator’s first assignment, use the [initial handoff command](../../intake-task/references/handoff.md#send-the-initial-assignment). For a worker assignment, write the assignment to a UTF-8 file and use `PASEO send <agent_id> --prompt-file <absolute_path> --no-wait --json`. A send receipt proves enqueue; idle state or process exit alone does not prove acceptance.

## Wait

A finish notification can fail to arrive, as it did twice from a Codex worker in run `capture-desk-138-20261202`. Wait for every sent assignment with a check that ends when the worker does: run `PASEO wait <agent_id> --timeout <s> --json`, or poll with a background watcher that reads a `label<TAB>agent_id` list, inspects each agent every 30 s, and exits when any is idle, errored or has a pending permission; the harness re-invokes you when it exits. Keep a wait running whenever a worker is busy; a turn that only waits for a notification can stall the run. A wait timeout leaves the assignment active: keep the same agent and assignment, do not resend. A permission or question state needs an authorized response; never grant new permissions just to finish a stage. Claude Code stops a background command after 2 hours at most. For a wait that can last longer, use a Paseo heartbeat as in `kickoff.md` (Launch and receipt, step 7).

The parent answers its children's permission prompts in the same turn. After each launch and at each status check, run `PASEO permit ls --json` and answer the requests of the agents that you started:

- Allow an input that the assignment or a standing rule authorizes.
- Deny every other input with the reason, and tell the worker to report it as a blocker.
- Do not leave a permission prompt for the person.

Observed durations with fast mode on this Mac: bounded corrections 2–12 min, a 187-file codemod with build and tests about 25 min; Sol xhigh reviews 15–45 min.
