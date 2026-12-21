# Launch gate: preflight, route verification, sending the assignment

Before launching any role, [scope its skills and MCP tools](worker-context.md) and record the requested limits in the run record.

## Token first

For a worker started with `caffeine job start`, write the start key to the run directory before launch. The job ID is the READY token. For other launches, generate the attempt token before launch (`<ROLE><n>-<8 hex>`), write it to the run directory, and use it in the preflight prompt. A placeholder in the preflight is a recorded deviation.

## Preflight

On Paseo, workers are job-backed by default. Follow [Sub-agents](runtime.md#sub-agents) to start roles with `caffeine job start --role` and drive them with `caffeine job send` and `caffeine job status`.

The job supplies its own READY prompt. Give `--brief` a hold file that names the role, asks for the single word `HOLDING` and prohibits tools, repository work and delegation until the assignment. Keep the launch prompt as the only READY request.

Catalog checks report availability only; a recorded mismatch still stops the run (verify exit 4 / pick exit 1). Before each role’s first launch, prefer `caffeine route pick --pin <routes.json> --role <role>`. At kickoff, `--all` checks every worker role; `--role` checks one. Ask the requester about approval only for roles this run uses. Launch only a selected route. For `needs-approval`, ask the requester and record their exact words with `pick --role <role> --approve <candidate> --approval "<words>"`; use `--decline` if refused. Approval applies only to the named candidate. If it becomes unusable, approval exits 6; the next pick checks later candidates and may ask again.

### Exceptions to the Paseo job path

Use the direct worker launch recipes below only when the pinned route needs Fast, OpenCode or a scoped Claude launch. The pinned route's `fast` value decides whether Fast applies.

For a direct launch, start with a harmless preflight prompt that identifies the role and attempt token, requires `READY <token>` and prohibits tools, repository work, implementation and delegation until the assignment arrives. This is an instruction, not enforced isolation. Launch in the background and save the returned agent ID immediately.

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

On Paseo, outside `caffeine job`, launch a Codex build or fix with Fast enabled through `create_agent` with `provider: "codex/<selected-model>"`, the worktree's `workspaceId`, the preflight as `initialPrompt`, and `settings: {modeId: "auto-review", thinkingOptionId: "<selected-effort>", features: {service_tier: "priority"}}`. Read the installed provider's feature schema. If it exposes the older boolean for Fast, use `features: {fast_mode: true}`. Use the selected provider's equivalent if another fast-capable route was requested. Fast and reasoning effort are separate settings.

On Paseo, outside `caffeine job`, use `create_agent` for an OpenCode builder with `provider: "opencode/<model>"` and `settings: {modeId: "build", thinkingOptionId: <effort>, features: {auto_accept: true}}`. Omit `thinkingOptionId` for `none`. For an OpenCode reviewer, use `paseo run --provider opencode --model <model> --thinking <effort> --mode plan` (omit `--thinking` for `none`).

For a file-based Claude worker on Paseo, use the [scoped launch](worker-context.md#apply-the-limit-at-launch).

### Pin each reviewer before launch

For each reviewer, run `caffeine route pick --pin <routes.json> --role review --attempt <fresh token>` before launch, including before `caffeine job start --role review --routes PIN`. Record that token as the reviewer's launch attempt for `--failed-attempt` in [recovery](recovery.md#replace-a-failed-or-stuck-worker). The job start uses the current selection. For a blocked or approval-pending selection resolve the decision first and pick again with a new token. Serialize journal writes.

For a job-backed reviewer, verify the initial READY with the job ID as the token and the agent ID from `target`. Verify before changing the selected review route. For a direct launch, use the recorded launch attempt token for READY verification. After compaction request [fresh proof](recovery.md) from the same agent. Never reuse a prior launch token for a replacement or to bypass a failed selection. Lark requires a successful verification for every required checkpoint reviewer.

## Verify the route from runtime evidence

For a job-backed worker, `caffeine job status JOB --json` returns the agent ID in `target` once the job binds. Verify with that agent ID and the job ID as the token.

On Paseo, use the agent ID for direct runtime evidence.

```text
PASEO wait <agent_id> --timeout 60 --json
PASEO inspect <agent_id> --json
PASEO logs <agent_id> --tail 20 --json
```

Confirm fresh identity, workspace, the `READY <token>` reply, provider, exact model, thinking and mode. `inspect` exposes `Provider`, `Model`, `Thinking`, `Mode`, `Cwd` and `Status` (Paseo 0.15.2). Run `caffeine route verify --agent <agent_id> --token <token> --pin <routes.json> --role <role>` and stop on any exit other than 0. On exit 4, report the mismatch and stop without re-picking. For an unpinned route, use `--provider <provider> --model <model> --effort <effort> [--mode <mode>] [--fast]` instead. Mode is inspect-only evidence.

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

For a Caffeine managed coordinator’s first assignment, use the [initial handoff command](../../intake-task/references/handoff.md#send-the-initial-assignment). For a job-backed worker, write the assignment to a UTF-8 file and use the [sub-agent send command](runtime.md#sub-agents) with a prompt pointing to the absolute path. Keep its checkpoint, stage, round and assignment attempt key on retry. On Paseo outside the job path, use `PASEO send <agent_id> --prompt-file <absolute_path> --no-wait --json`. A send receipt proves enqueue. Verify acceptance from the job or runtime evidence.

## Wait

Poll job-backed workers with `caffeine job status JOB --json`. If status keeps exiting 2 with operation 1 incomplete, [repeat the original start](runtime.md#sub-agents) with the same key and arguments to submit the hold once READY arrives. Keep a check running while the worker is busy since a finish notification can fail to arrive. On Paseo outside the job path, run `PASEO wait <agent_id> --timeout <s> --json` or poll the agent for idle, error or permission wait. On timeout, keep the same worker and assignment and check status again. A permission or question state needs an authorized response. Claude Code stops a background command after 2 hours at most. For a longer wait, see the [Paseo watcher](paseo.md#coordinator).

The parent answers its children's permission prompts in the same turn. On Paseo, after each launch and at each status check, run `PASEO permit ls --json` and answer the requests of the agents that you started:

- Allow an input that the assignment or a standing rule authorizes.
- Deny every other input with the reason, and tell the worker to report it as a blocker.
- Do not leave a permission prompt for the person.

Observed durations with fast mode on this Mac: bounded corrections 2–12 min, a 187-file codemod with build and tests about 25 min; Sol xhigh reviews 15–45 min.
