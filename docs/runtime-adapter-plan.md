# Herdr and Paseo worker backends

**Design and acceptance plan.** The requester confirmed that Herdr and Paseo can each own jobs, with one backend per job. Claude Opus 5.5 High coordinated the design through Paseo at baseline `5d070cd`. Local dispatch, the Workers board and reviewed local diffs are available. The later Orca adapter has controlled-double coverage and isolated local delivery probes with real Pi processes and a deterministic loopback model. [Orca setup and evidence](orca.md) · [Intake](../skills/intake-task/SKILL.md) · [Workflow](../skills/deliver-task/SKILL.md)

## Goal and success

An operator on one host can start a job on Herdr or Paseo. They can see which system owns it and which actions it supports. Every follow-up goes only to that owner. This matters when two workers share a checkout, or when one Pi session is visible in both systems. A prompt sent to the wrong worker changes another job, and a duplicated launch spends a second model session on the same work.

Success means four things. Each confirmed write reaches the single worker identified by the job record. A lost response never leads to a second launch or a second prompt. Saved history stays readable when either backend is down. Existing Lark delivery jobs behave as they do today.

Confirmed Lark and Slack starts share one queue and select the delivery runtime. Existing Paseo runs retain their owner and verifier. The local CLI can read those jobs and directs operators to their Lark thread for actions. [Delivery wiring](../plugins/lark/src/bridge.ts) · [Queue seam](../packages/messaging/src/delivery-queue.ts)

## Local Pi adapters

The [job selector](../packages/delivery/src/jobs.ts) uses the pinned runtime ID to find the adapter. Herdr and Orca extend the job interface with [local delivery settings](../packages/core/src/jobs/runtime.ts). The controller enforces the project's reviewer requirements, trusted check locations and evidence rules.

- [Herdr](../packages/runtimes/src/herdr-runtime.ts) requires explicit panes and checks, verifies the original pane on resume and checks the pinned Herdr environment before reading Pi evidence. Independent reviewers may run concurrently when project policy allows.
- [Orca](../packages/runtimes/src/orca-runtime.ts) can allocate fresh slots and supply a host checks file. Each launch checks the dedicated terminal inventory, so required reviews run one at a time. Pending advisory work stays skipped on resume. Only a confirmed pre-dispatch failure releases the request for retry.

The [job store](../packages/core/src/jobs/store.ts) checks replayed requests before reserving a new pane or slot. Its persisted keys keep their existing format. Reading saved jobs does not load the live adapters.

## V1 support targets

Start with the exact versions below on a single macOS arm64 host. Add a version to the supported release matrix after it passes the adapter acceptance cases on the real runtime.

Pi is the first fixture provider because both backends can run it and its native log records distinct user and assistant entries. The common provider isolates routing differences between Herdr and Paseo. The adapter contract accepts evidence from each provider through its own adapter.

| Runtime | V1 target | Evidence today |
| --- | --- | --- |
| Herdr | **0.9.0** with **Pi 1.7.0** (also **1.10.0** for `caffeine delivery`) and Herdr's bundled Pi integration in a dedicated local Herdr session | Start, continuation and prompt receipt recovery passed in the loopback sandbox. Local delivery exercises real Pi file tools and reviewer restart with a loopback model. Live model quality remains unmeasured. |
| Paseo | **0.20.3** with the local daemon | Start, continuation and prompt receipt recovery passed with a Pi worker in the loopback sandbox. The planned Claude launch profile still needs its own adapter acceptance check. |
| Orca | Dedicated **1.4.310** or **1.4.315** profile with **Pi 1.10.0** | Isolated local deliveries passed with a deterministic loopback model. **1.4.302** was used for the recorded pane attribution benchmark. The duplicate session case reproduced in all three trials. [Probe details](orca.md) |

The Caffeine package requires Node.js 24 or later and Bun 1.4.4 or later. The design environment uses Node.js 24.7.0 and Bun 1.4.4. V1 acceptance covers the pinned backend versions above. Other versions, platforms, remote hosts and Herdr agent types need their own compatibility runs. [Package requirements](../package.json)

## Blueprint verification

| Preset | Outcome | Paseo verification | Herdr verification | Orca verification |
| --- | --- | --- | --- | --- |
| `delivery` | Reviewed local change or separately authorized PR | Live GitHub PR through the managed handoff. Local delivery controller start, correction and receipt recovery tested with a simulated host. | Live local delivery and PR workflow with a local Git remote and file publisher. GitHub tested with a controlled double. | Tested with a controlled double |
| `review` | Read-only review report | Tested with simulated hosts | Tested live through a linked default | Tested with a controlled double |
| `triage` | Read-only ticket recommendation | Tested with simulated hosts | Tested live through a linked default | Tested with a controlled double |

## Check runtime compatibility

Use `caffeine runtime check` before starting work. It reads settings locally, without launching an agent, connecting to a daemon or creating a job. It reports whether Caffeine supports the operation. Live host and model availability still need their own checks.

| Runtime | Lark and PR delivery | Local review | Local job |
| --- | --- | --- | --- |
| Paseo | Default | Existing workflow | Claude or Pi |
| Herdr | Confirmed handoff, fresh same-repo branch. Tested live with a local Git remote and a file-based publication plugin. GitHub PRs tested with a controlled double. | Claude Code, Codex or Pi in separate sessions | Pi 1.7.0, opt in via `workers.yaml` |
| Orca | Confirmed handoff, fresh same-repo branch (fixture) | [Claude Code, Codex or Pi](orca.md) · fixture | Opt-in Pi only |

```sh
caffeine runtime check --runtime paseo
caffeine runtime check --repo . --base HEAD
caffeine runtime check --repo . --task /path/to/task.json --json
caffeine runtime check --pin /path/to/routes.json
caffeine runtime check --for local --runtime herdr
caffeine runtime check --for job --runtime herdr
```

Without `--repo` or `--pin`, the delivery check uses `--runtime`, the linked machine default or the sole installed runtime, in that order. With no choice and multiple installed runtimes, it exits 3, lists the runtimes and points to `caffeine runtime link NAME`. With none installed it exits 3 and reports that none were found. An installed runtime must be on PATH and return a version successfully. With `--repo`, the task file or explicit `--runtime` takes priority over the committed [factory runtime](../skills/intake-task/references/repo-config.md#runtime-selection). Use one override at a time. The check ignores uncommitted edits. On resume use the saved route or required-checks file. An older pin without a runtime continues on Paseo. The runtime check reads the runtime and rejects a delivery target that conflicts with the requested operation. The normal route, receipt and publication checks still apply.

For a new local job, the runtime comes from the command line, the host’s `defaultBackend` in `workers.yaml`, the machine default set by `caffeine runtime link NAME`, or the sole installed runtime, in that order. With no choice and zero or multiple installed runtimes, the command exits 3. A replayed start key uses its saved runtime when the backend is omitted. Exit 0 means compatible, 3 means incompatible or disabled, and 1 indicates invalid arguments or a settings error. Add `--json` for machine-readable output. A refusal never starts a different runtime.

## Local delivery on Paseo and Herdr

Paseo, Herdr and [Orca](orca.md#switch-a-local-delivery) use one controller by default. Each run pins its runtime and coordination strategy and uses the confirmed brief, checks, reviewer policy and attempt budget.

| Command | Local controller | Paseo with `--coordination agent` |
| --- | --- | --- |
| `caffeine delivery start` | Pin checks and worker routes. Use Paseo role jobs or dedicated Herdr and Orca slots. | Pin the routes and return the first coordinator assignment. |
| `caffeine delivery status` | Inspect the saved stage and verify a frozen candidate. | Read journal decisions and verify a frozen candidate. |
| `caffeine delivery resume` | Reconcile the original jobs and continue the saved stage. | Return the next coordinator assignment and recovery instructions. |
| Correction | Pass the focused correction brief to `caffeine delivery correct`. | Record the fix with `caffeine workflow paseo advance`. |

Run from the clean project root. For a Node project with a required check named `test`, an external checks file can contain `{"test":["node","--test"]}`.

```sh
work=$(mktemp -d)
printf '%s\n' '{"runtime":"paseo","requiredChecks":["test"]}' > "$work/task.json"
printf '%s\n' '{"test":["node","--test"]}' > "$work/checks.json"
caffeine runtime check --for local --repo . --task "$work/task.json"
caffeine delivery start --repo . --run "$work/run" --brief "$HOME/confirmed-brief.txt" \
  --task "$work/task.json" --checks "$work/checks.json" --json
caffeine delivery status --run "$work/run" --json
```

For local delivery on Paseo, an external `--checks FILE` takes priority over the trusted checks registered for the checkout in host settings. The controller runs those commands and pins the receipts to the frozen tree. Paseo controller jobs use standard speed. Preview and start report the conversion of inherited Fast defaults. Named Blueprints also warn when they normalize Fast on providers without Fast support. For other explicit Fast requests, set `fast: false` before starting. Omit `mode` on Pi controller routes. One reviewer handles the required scopes. Paseo’s timeline exposes no tool-call paths, so the controller uses the report footer and a frozen-tree check to bind the report to the candidate. If a role job waits on permission, status and resume name the role and agent so you can answer the prompt in Paseo and resume the run. Use [agent coordination](../skills/deliver-task/references/runtime.md#paseo-agent-coordination) when a separate coordinator needs to dispatch workers and record decisions.

Add `--checkpoints FILE` with an ordered JSON array of goals. The default is one checkpoint covering the brief, with up to 20 implementation attempts unless policy or `--max-attempts` limits it. Inspect `checkpoint`, `goal`, `stage`, `checks` and `recovery` in the JSON response. Exit 0 means a pass, 1 requests changes, 2 means pending work or incomplete evidence, and 3 reports a refusal or error. Local evidence leaves a reviewed diff for the operator.

### Publish a reviewed PR with the controller

Use the [manual PR handoff](cli-reference.md#authorize-a-host-pr) on Paseo, Herdr or Orca. Register the canonical checkout and external checks file under `repos` in the host's `caffeine/host.json`. The entry's `slots` object can be empty for Paseo. The controller runs the registered commands and uses the same commit, push and publication receipts on all three runtimes. Continue with `caffeine delivery resume --run DIR` after an interruption. Managed Paseo workflow initialization takes a separate run directory. The coordinator route remains available for managed Paseo tickets and forks.

## Deliver a local change with Herdr

Use one clean, dedicated Git checkout for the run. Choose a trusted project and approved check commands. They execute on the host with the operator's permissions and can run project code. Keep the external run folder and worker state private. Run the CLI outside Herdr.

Install Herdr's Pi integration with `herdr integration install pi`. Configure the host in `~/.config/caffeine/workers.yaml`. Replace the example provider and model with the authorized Pi route. To choose Paseo for standalone jobs, set `defaultBackend: paseo` in that file.

```yaml
schemaVersion: 1
backends:
  herdr:
    enabled: true
    session: caffeine
    provider: your-provider
    model: your-model
    tools: [read, edit, write, ls]
```

Start the dedicated server with `herdr --session caffeine server` in another terminal. From the product checkout create two empty workspaces. Use each returned `root_pane.pane_id` below. The example assumes a project with a Node test suite and a confirmed brief saved outside the checkout.

```sh
herdr --session caffeine workspace create --cwd "$PWD" --label implementer
herdr --session caffeine workspace create --cwd "$PWD" --label reviewer
work=$(mktemp -d)
printf '%s\n' '{"runtime":"herdr","requiredChecks":["test"]}' > "$work/task.json"
printf '%s\n' '{"test":["node","--test"]}' > "$work/checks.json"
caffeine runtime check --for local --repo . --task "$work/task.json"
caffeine delivery start --repo . --run "$work/run" --brief "$HOME/confirmed-brief.txt" \
  --task "$work/task.json" --checks "$work/checks.json" \
  --implementer-pane w1:p1 --reviewer-pane w2:p1
caffeine delivery status --run "$work/run" --json
caffeine board --run "$work/run" --snapshot
```

Supply one argv array for each required ID from the committed factory and task combined. The CLI pins those commands, the baseline and the Herdr profile. It checks each session's provider, model, thinking level and active tools. Both roles run with thinking off and without shell access. Only the implementer can edit. The reviewer must read the frozen diff and return a report bound to the assignment and tree. Each round keeps the diff, check logs, receipts and any review evidence under `round-N/`. If the combined prompt exceeds 12,000 bytes, Caffeine splits the assignment into numbered files there. The worker must read every part on this turn. Caffeine compares the tool results with the saved text. Reviewers must also read the diff. Resume checks the assignment against the pinned content. A pass leaves the index and HEAD alone. The local record cannot authorize publication.

- Use `caffeine delivery resume --run "$work/run"` for pending work. For a settled incomplete review, resume requests one new report on the same tree and round. The previous attempt stays in its own JSON file. The reviewer can read the diff and check logs. A pending turn keeps its original key. No background coordinator is required. A call polls for 30 seconds by default. `--wait-ms 0` advances one step. An individual launch or check can take longer.
- For a confirmed blocker, the coordinator writes a focused correction and runs `caffeine delivery correct --run "$work/run" --brief "$work/fix.txt"`. The sessions retain their evidence across rounds. The default local limit is 20 implementation attempts per checkpoint. Use `--max-attempts` to lower it. Each correction requires new checks and review. Preserve the evidence if a result is unknown or the budget runs out.
- Exit 0 means the current tree passed, 1 indicates changes needed, 2 indicates pending work or insufficient evidence, and 3 signals a refusal or operational error. Check the phase and reason with `--json`. A board snapshot shows historical progress. Use `status` to verify the current tree.
- Close the dedicated Pi sessions and panes after the run. Retain the private worker state to inspect the result. New jobs use fresh panes.

For multiple goals, add `--checkpoints goals.json` with a JSON array of strings in execution order. Repeat `--reviewer-pane` for up to three reviewers at the same checkout. Each pane needs its own empty workspace. Use [workflow policy and review scopes](executable-blueprints.md#policy) to set the limits. Multi-checkpoint evidence is grouped under `CP1/`, `CP2/` and so on.

Run the [opt-in end-to-end test](../tests/runtime/workers/herdr-delivery.py) from a built source checkout with `python3 tests/runtime/workers/herdr-delivery.py`. It uses a disposable home and checkout, real Herdr and Pi processes, and scripted model responses on loopback. It requires no provider credentials.

## Run local jobs

Run `caffeine job --help` for syntax. The bundled CLI requires Node.js 24 or later. Set `CAFFEINE_WORKER_CONFIG` to your YAML file or use the default path shown below. The local job store uses SQLite in `CAFFEINE_WORKER_STATE`. Each job pins its checkout, backend, runtime options, worker binding and latest observation. Each operation stores its stable key, unique prompt marker, state and receipt. A transaction serializes request-key lookup and operation allocation. Conditional updates claim launch and send separately before the native calls.

Use `caffeine job start --role build --key KEY --brief FILE` to launch the resolved Paseo worker route. Add `--routes PIN` to use a saved Paseo route and its recorded route approvals. Role starts support Claude, Codex and Pi at standard speed. The `plan` and `plan-specialist` roles also accept Antigravity `gemini-4-neon` with mode `plan`. Set `fast: false` for a role such as the built-in `build` that defaults to fast mode. `caffeine job status JOB` shows the saved role, provider, model, effort, and mode. Paseo labels the agent with its job ID and role so a retry can find the same agent after a lost launch reply.

```
Launch: new → attempted → bound | refused
        attempted + missing backend evidence → launch unknown
Send:   ready → submitting → accepted → completed
        submitting → refused (confirmed rejection)
        submitting + missing backend evidence → remain submitting
```

A disabled or unavailable worker refuses a new follow-up before saving it. Replaying a completed key with the original text still returns its receipt. [Send and retry tests](../tests/runtime/workers/jobs.test.ts)

Retrying the same start key returns the original job even if the default has changed. New text under a saved key is refused. A job accepts one unresolved prompt at a time. Recovery reads evidence and never blindly replays a claimed effect. Unreadable data stays on disk. Herdr sends through a private Pi endpoint whose session ID and generation must match the binding saved for that operation. [Job store](../packages/core/src/jobs/store.ts) · [Pi endpoint](../runtime/workers/herdr-submit.ts)

**Proof of acceptance and completion.** For Paseo, find the unique matching input in the bound agent's timeline. Record `messageId` for a `user_message` or `callId` for a completed `agent_message` tool call. Check the text view first and the full timeline when the input is absent. Correlate the timeline and any native session evidence by the bound session and unique operation marker. Keep the Paseo and native message IDs in separate fields. A Paseo continuation received a different timeline ID from its Pi entry in the sandbox. For Herdr, read the Pi session file reported by the integration and match the user entry containing `[caffeine <jobId>/<op> <nonce>]`. Completion requires a result attributable to that entry and a fresh settled observation. Leave completion pending when intervening activity makes attribution ambiguous. Treat `prompt --wait` and terminal text as observations.

### Retire a cross-checkout Paseo job

Keep the worker available while you still need follow-ups. When its operations are complete, get the bound agent ID from `caffeine job status JOB --json`. Verify that you have the agent you intend to retire, then archive that agent with `paseo archive AGENT_ID` on the job's host. Add `--host HOST` when the job pins an explicit endpoint.

Run `caffeine job status JOB --workspace-cleanup` for a standalone job. The flag requires complete receipts from the initial operation through the last follow-up. On the saved Paseo host, both agent listings must confirm the workspace launch label. Role launches must also have their original job and role labels. Ordinary launches omit those two labels. A second agent claiming the same job blocks cleanup even when it belongs to a different workspace. Inspect must agree on the bound agent's archived status, timestamp, route, and absolute checkout.

The workspace must be active and local, and its path must match the saved checkout. A second local workspace at the same physical checkout blocks cleanup even when its path uses a symlink. Caffeine checks all agents and background workspaces, then reads `paseo terminal ls --all --json` to confirm the workspace has no terminals. Paseo stops workspace terminals during archival, including when the archive command omits `--force`.

If the evidence agrees, Caffeine prints one `paseo workspace archive` command. With `--json`, it returns the command in `archiveCommand`. A refusal exits 3.

Review the exact workspace and any work you need to keep before running the proposed command in the same Paseo host context. Rerun the check if agents or terminals may have changed. Caffeine performs no archival.

Older jobs lack the launch label. To check a leftover manually, inspect the saved agent ID on its original host and list workspaces with `paseo workspace ls --background --json`. Check agent membership with `paseo ls --global --all --json` and terminal membership with `paseo terminal ls --all --json` on that same host. Confirm the exact workspace ID and checkout, preserve any remaining work, and archive only the workspace you can establish is safe to retire.

## History and older Paseo compatibility

Lark rows in `implementation_jobs` are listed as `lark:<owner>/<repo>#<issue>`, owned by Paseo, with the identity `run_id`. They are read in place with no migration and no rewrite. Older agent records with no `persistence` or `workspaceId` keep the current board rules, and a missing field cannot establish ownership. Legacy handoffs with no `deliveryVersion` keep their existing refusal. Claims made before run-length routing keep their replay rule. Attribution across systems keeps the board's rule. A Paseo Pi session shows as "also open in Herdr" only when exactly one pane matches both the checkout and the session path and exactly one saved record claims that path. Work is never routed by checkout, title prefix or first match. [Saved-record rules](../plugins/lark/src/board-view.ts)

## When one backend fails

Recovery and retries address the backend saved on the job.

| Failure | Same-backend jobs | Other backend |
| --- | --- | --- |
| Herdr server down or CLI missing | Last observation shown with its time and "Herdr unavailable". Writes refused with zero effect. Ops in flight stay `submitted` or `unknown` | Paseo jobs and Lark delivery unchanged |
| Paseo daemon down | Same treatment from saved records. Lark queue backs off with its existing `attempts`/`next_at` | Herdr jobs unchanged |
| Pane closed or agent archived | Job `lost`. History readable, writes refused | Unaffected |
| Two native matches | Job `ambiguous`. Writes refused until one match remains | Unaffected |

Recovery first checks evidence on the recorded backend. If the outcome remains unknown, retain the pending attempt and inspect its native evidence. Starting a separate job uses a new key.

## Worked examples

| Case | Expected result and check |
| --- | --- |
| **Shared checkout.** Herdr job A in pane p2 and Paseo job B use one checkout. B's Pi session is also open in pane p3 | `job send A` gives 1 prompt to p2 and 0 to B. `job send B` gives 1 `paseo send` to B's agent and 0 keys to p3. A design that routes by cwd fails here because it can pick p3 |
| **Two competing sends** to A | One claims the next operation. The other reports that an earlier operation is pending. Total prompts = 1 |
| **Same `start` twice** | Both resolve to `j-3f9a1c20`. Launches = 1 |
| **Two jobs claim pane p2** | The second is refused with "pane w1:p2 reserved by j-3f9a1c20". Launches = 1 |
| **Restart after a Paseo launch whose reply was lost** | Lookup by title finds 1 agent, which is bound. Launches = 1 |
| **Restart after a Herdr start whose reply was lost** | One `agent list` match on name, cwd and session gives `bound`. No match gives `launch-unknown`, and `start` is then refused. A later deliberate attempt uses a new key after the operator reconciles the original |
| **Herdr prompt whose reply was lost** | Nonce found in the session file means `accepted`. If the record is missing, the op stays `unknown` and resend is refused. The operator can inspect the original worker and refresh status. In the accepted-but-reply-lost fixture, prompts = 1 |
| **Herdr `agent_prompt_stalled`** | The text may have been typed, so the op becomes `unknown` and not `rejected` |
| **Herdr agent already working.** Turn 1 is active and a race passes the idle check | `--wait` returns `idle` from turn 1. Op 2 shows "accepted, not completed" until a reply follows its nonce entry. Wrongly marking it complete fails the check |
| **Default changed** from paseo to herdr after job B | B stays Paseo. Replaying B’s original start key returns B. A different start key uses Herdr |
| **Same send key after completion** | Returns the recorded result. Changing text produces a conflict. Extra prompts = 0 |
| **Unreadable job or malformed config** | Show the saved history and “Needs review” or a config error. Verify the original bytes match and write count is zero |
| **Herdr disabled** while job A exists | A is readable. Writes are refused with "backend herdr is disabled in workers.yaml". Prompts = 0 |
| **Rejected PR route** with `--backend herdr` | Refused with "Herdr cannot verify reviewer route. Use the authorized Lark delivery route". Launches = 0 |

## Feasibility probes

Run these checks against a disposable checkout and pane before enabling Herdr writes.

### Sandbox milestone

The sandbox ran the pinned Herdr, Paseo and Pi binaries with separate runtime profiles, a disposable Git checkout per run, and a fixed-response loopback model. Both backends used Pi. The test discarded the send CLI's response for one prompt per backend after recording its intent. A fresh recovery process matched the unique user entry in the saved session, without sending a prompt. The accepted-but-reply-lost fixture covers controller recovery while the runtimes remain live.

| Check | Observation |
| --- | --- |
| Two workers in the same checkout | All three completed runs had two distinct native sessions. Every ordinary prompt appeared once in the intended session and zero times in the other. |
| Lost prompt response | Both prompts per run were recovered from their original session in a fresh process. Each caused one model call. Recovery caused zero additional calls. |
| Herdr without the Pi integration | `agent get` omitted the native session path. Two prompts returned `agent_prompt_stalled` even though their user entries and replies were present in Pi. |
| Herdr with the bundled Pi integration | The named pane exposed its native Pi session path. The same fast and delayed prompts returned a settled observation after the corresponding native reply. |
| Paseo continuation | Each tested continuation had one matching message in the Paseo timeline and one in Pi. Their message IDs differed. |
| Worker replaced after validation | The replacement reused the same agent name and pane ID with a different Pi session. A prompt sent to the saved name reached the replacement. Its session had one prompt and the original session had zero. |

**Original probe decision.** Keep Herdr writes gated behind the host opt-in and session checks. Herdr 0.9.0 accepts a target and text, with optional wait settings. Its request accepts no field for the expected Pi session. The sandbox validated a candidate delivery path in which a Pi extension receives an expected session ID and process generation over a private Unix socket. It checks both values and submits in that Pi process. Herdr still owns the pane and starts the worker. Production acceptance still needs endpoint ownership and discovery, recovery after a lost launch response, daemon restart and permission coverage. Paseo and the read-only board can proceed independently. [Herdr 0.9.0 prompt request schema](https://github.com/herdrdev/herdr/blob/v0.9.0/src/api/schema/agents.rs#L179)

### Session-bound submission probe

The prototype reused the pinned Herdr and Pi versions and a fixed-response loopback model. A small Pi extension listened in a private directory and verified the expected native session ID and launch generation before calling Pi's submission method. The test deliberately reused the same socket path, Herdr agent name and pane ID. The reply to a valid submission indicates handoff to Pi. The native user entry and its assistant child provide turn evidence.

Three fresh runs completed. Nine valid socket submissions produced one user entry and one reply each. Six stale requests were rejected, with zero entries or model calls attributable to those requests.

| Case | Observation |
| --- | --- |
| Valid submission to the original worker | One native user entry and its assistant reply. |
| Replace the worker with a different Pi session | An old request was rejected with a session mismatch. The replacement received zero prompts from the old request. |
| Reopen the original Pi session in a new process | An old request was rejected with a generation mismatch. A request carrying the new binding reached the resumed session. |

This probe covers stale identity after a controlled restart or replacement. The production adapter must define how it establishes the socket and generation, validates the listener and rebinds a resumed job. Durability and idempotency still belong to the job module.

- **P1.** Does `herdr agent list` show the `start` name, or another stable ID, after a lost response? If not, a lost Herdr start can only end as `launch-unknown`.
- **P2.** Does the Pi session file record each submitted prompt verbatim and promptly, with an entry ID, followed by the reply? Herdr receipts depend on it. If it fails, prove equivalent provider-native evidence before enabling Herdr writes for that profile. Keep status and Paseo work available during that investigation.
- **P3.** Can Caffeine establish a ready shell, verify the checkout and run the allowed Pi profile inside a dedicated Herdr session with the intended tool privileges?
- **P4.** Can a pane be replaced or repurposed between validation and prompt submission? Prove selection is tied to the recorded worker under the supported runtime and pane ownership policy.
- **P5.** After a stall, does the typed text stay in the input box?

Caffeine can guarantee at most one submission attempt per effect. The Pi evidence probe determines whether the UI can confirm acceptance and completion.

## Vertical units and entry-point checks

| Unit | Smallest action through `caffeine job` | Check, and what follows a failure |
| --- | --- | --- |
| U0 probes | P1–P5 on disposable panes | Record the observations. A failed Pi receipt or target binding probe holds Herdr writes. Paseo and read-only board work can proceed |
| U1 Herdr start and status | Start in pane p2, kill the CLI during the call, rerun `status` | One launch and a bound identity. Duplicate-pane and offline cases readable and refused for writes. U3 can proceed either way |
| U2 Herdr send | Send while working, then while idle, then with the response lost | Prompt counts as in the examples. A completion taken from an earlier turn fails |
| U3 Paseo local jobs and `lark:` listing | Paseo job B in A's checkout, sends to both | Exact routing. `lark:` writes refused. Existing dispatch, delivery-queue and paseo-delivery tests still pass |
| U4 Board owner column | `caffeine board --herdr --snapshot` | Shows owner, actions and observation time. Zero native writes |

Group Herdr start and continuation together. Group Paseo local jobs and Board integration together. Confirm PR boundaries against the size and dependencies of the implementation. [Herdr board test](../tests/runtime/lark/board-herdr.test.ts) · [Dispatch tests](../tests/runtime/dispatch-once.test.ts) · [Queue tests](../tests/runtime/lark/delivery-queue.test.ts)

## Feature map

- **`workflow.board` (affected).** The Workers page shows the owner and supported actions. The optional `lark.board` integration adds group records.
- **`lark.delivery` (affected, shared flow at risk).** It gains read-only `lark:` listing with no change in behavior.
- **`task.intake` (affected, shared flow at risk).** Its dispatch claim and receipt formats are reused unchanged.
- **`worker.route`.** An operator starts a job on a selected backend and continues it through its owner.

[Feature map](feature-map.md)

<a id="orca-later"></a>

## Orca identity

The [Orca adapter](orca.md) uses direct Pi identity and a dedicated checkout to enforce deletion and uniqueness checks. The recorded counterexample still applies. Its public lookup reported one match while two panes shared a session, so it would need an identity that a duplicate cannot satisfy.

## Evidence and scope

The bundled CLI was exercised against Herdr 0.9.0, Paseo 0.20.3 and Pi 1.7.0 in separate local runtime profiles with one disposable checkout. The harness discarded both launch responses and one Paseo submit response after the corresponding backend calls succeeded. It recovered all three records, ran one continuation per backend, and verified the saved owners and receipts in the Workers snapshot. After restarting the dedicated Herdr runtime, it resumed the same Pi session, rejected a request with the old generation and sent one valid continuation. A replacement worker in the same pane received zero instructions from the old job.

Paseo may strip trailing whitespace from a prompt file. The receipt check accepts the exact prompt or its right-trimmed form only when one user entry matches across both forms. It also covers a turn with 108 tool items and multiple assistant messages. It looks up the full text timeline and leaves completion pending if an intervening user message makes the result ambiguous. [Paseo receipt regression test](../tests/runtime/workers/paseo-runtime.test.ts)

Baseline verification used Bun 1.4.4 and passed 10 existing tests for Herdr board attribution, Paseo delivery and worker interruption. [Herdr agent automation](https://herdr.dev/tui/docs/agent-automation/) · [Paseo CLI](https://paseo.sh/docs/cli) · [Runtime CLI comparison](runtime-cli-comparison.md)

The saved Orca observations reproduced the hold decision in three trials.

## Native Claude Code and Codex delivery

Herdr and Orca can mix Claude Code, Codex, and Pi across roles. Use `provider: claude`, `provider: codex`, or `provider: pi` with a `provider/model` identifier for Pi. Planning uses the Blueprint stage’s plan or plan-specialist route and a planner slot. A configured build-mechanical route uses the fixer slot for corrections. Otherwise corrections reuse the build route. Use the model IDs reported by the native transcripts and set effort explicitly. The adapter verifies model and effort at READY and again on assignment turns. If the CLI cannot accept the requested effort, Caffeine pauses unless the route permits a downgrade. Native fast requests are saved with a warning and run at normal speed. Prefer Claude Sonnet for native review. Sonnet 5.5 High passed live on Herdr, while Haiku 5.5 Low twice omitted the required footer and correctly stayed at `INSUFFICIENT_EVIDENCE`. Haiku passed live for planning and building with a Codex Sol Low reviewer.

A separate live Herdr 0.9.0 run used the named Blueprint `ship`, with Claude Code Sonnet 5.5 High for planning and review and Codex GPT-6.2 Sol Low for building. It committed the reviewed tree, pushed one fresh branch to an isolated local bare Git remote and published through the file-based test plugin. A read-only status check verified the remote commit and tree. The GitHub PR path for Herdr and Orca uses controlled doubles.

Another live Herdr probe used the linked default for standalone review on Claude Code Haiku 5.5 Low and triage on Codex GPT-6.2 Sol Low. Each rerun returned the identical saved report and left the checkout unchanged. The probe measured routing and replay. Sonnet remains the recommendation for required native delivery review.

Under `repos` in the host's `caffeine/host.json`, register the canonical checkout, an absolute trusted checks file outside it, and the reserved slots for each host. For example:

```json
{
  "schemaVersion": 1,
  "repos": {
    "example/project": {
      "checkouts": ["/work/project"],
      "checksFile": "/trusted/project-checks.json",
      "slots": {
        "herdr": {"implementer": "w1:p1", "reviewers": ["w1:p2"], "advisory": "w1:p3", "planner": "w1:p4", "fixer": "w1:p5"},
        "orca": {"implementer": "build", "reviewers": ["review"], "advisory": "inspect", "planner": "plan", "fixer": "fix"}
      }
    }
  }
}
```

Enable the desired host in `workers.yaml`. Herdr uses a reserved pane already in the checkout. Orca requires its dedicated profile selected by `ORCA_USER_DATA_PATH`. Delivery stores the resolved route and slot assignments. With no native role route, local delivery continues to use the configured Pi profile.

On Herdr, delivery with explicit native-managed routes skips advisory scopes and records the reason in the review plan's `skipped` field. This applies to Claude Code, Codex, and explicit Pi routes. Default Herdr Pi delivery and saved legacy Pi runs keep their concurrent optional reviewers. Orca documents the same advisory skip in [Evidence and recovery](orca.md#evidence-and-recovery).

Native turns run one process per prompt. Herdr pane actions use their exit status. The worker records its exit separately because a launch response alone cannot prove completion. Herdr 0.9.0 can briefly list an exited worker in its top-level `agent` field. Caffeine waits for that pane to settle after its own recorded exit and requires an empty pane before sending. A known interruption can use a fresh key within the attempt budget. A native review with a missing footer line or text after its verdict can receive one formatting retry within that budget. Review retries keep the original frozen diff and check receipts. An uncertain dispatch remains pending for reconciliation. Claude reviewers use restricted read tools and Codex reviewers use the read-only sandbox.

| Harness | Runtime | Fast and effort evidence |
| --- | --- | --- |
| Claude Code | Herdr | Standard speed with a warning if fast is requested. The session transcript must match the pinned model and effort. The Herdr integration has fixture coverage and an opt-in live probe. |
| Codex | Herdr | Standard speed with a warning if fast is requested. The rollout and turn context must match the pinned model and effort. The Herdr integration has fixture coverage and an opt-in live probe. |
| Claude Code or Codex | Orca | The same fast and effort rules apply. Both harnesses have CLI double coverage. Orca is pending live verification. |
| Pi | Herdr or Orca | Mixed delivery verifies the pinned model and thinking level through the Pi socket. A fast request warns and uses standard speed. |
| Claude Code, Codex, Pi or Antigravity (planning only) | Paseo | Local controller routes follow the [standard-speed policy](#local-delivery-on-paseo-and-herdr). [Fast Implement Gemini](executable-blueprints.md#fast-implement-gemini) uses Neon in plan mode. Hosted advisory passes the selected Claude effort as Paseo thinking in plan mode. |

Named review or triage uses the Blueprint's resolved runtime. A linked runtime or an explicit `--runtime paseo|herdr|orca` also selects hosted advisory for a built-in preset. `--hosted` selects a hosted turn even on a host without a linked runtime. When a native route needs billing approval, the run reports the exact candidate and the `caffeine route pick` command for approval. Repeat the original Blueprint command to continue that request. Use plain `caffeine route ls` to inspect a native pin and the run's worker evidence to check its verified route. When delivery ends, Caffeine checks the slots of every native job it started, including any advisory reviewer from a saved run. Later acquisition can release a slot after evidence settles or inventory becomes available. Active and uncertain turns retain their slots. `--direct` or `--model` uses the tool-free Claude judge and requires its own run directory. Hosted advisory produces a standalone report. An unselected built-in still uses the direct judge.

The opt-in Herdr probe accepts a checkout and two distinct reserved panes in the selected session:

```sh
CAFFEINE_LIVE_NATIVE=1 bun tests/runtime/workers/native-harness-live.ts /work/project caffeine w1:p1 w1:p2
```

The native Orca path is covered by injected I/O and CLI doubles. Live native Orca verification is pending.
