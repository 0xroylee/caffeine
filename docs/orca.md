# Local Orca and Pi workers

Caffeine can use Orca as the terminal host for local Pi jobs and reviewed local delivery. The Pi harness supplies the native session, generation, model, tool and transcript evidence; the workflow controller uses the same checkpoint and review rules as Herdr. Orca PR delivery uses a [confirmed handoff](cli-reference.md#authorize-a-host-pr) and a fresh branch in the same repository. Current portable Blueprint evidence for Orca uses controlled doubles. The earlier Pi probe used Orca 1.4.310 on macOS arm64 and Pi 1.10.0 with a deterministic loopback model. It exercised actual Pi file tools, correction, independent review, stale report recovery, and a two-checkpoint run with parallel reviewers. It did not assess model quality or remote execution.

The Orca 1.4.315 compatibility probes passed single and `--multi` isolated local deliveries with Pi 1.10.0, real file tools, a deterministic loopback model, and a temporary version allowance.

## Configure an isolated profile

Use Orca 1.4.310 or 1.4.315 with Pi 1.10.0 and the matching Orca Pi status extension. Create a dedicated Orca user-data directory and run its local server under that profile. Register the checkout in Orca. The operator must reserve the profile and checkout for Caffeine Pi terminals: any disconnected, unknown, remote or uninstrumented terminal in the checkout prevents dispatch. Set `ORCA_USER_DATA_PATH` to the exact absolute, canonical profile directory for every start, status, send and resume.

Configure `~/.config/caffeine/workers.yaml` (or `CAFFEINE_WORKER_CONFIG`):

```yaml
schemaVersion: 1
backends:
  orca:
    enabled: true
    dedicated: true
    userDataPath: /absolute/path/to/dedicated-orca-profile
    statusExtension: /absolute/path/to/orca-pi-status.ts
    provider: example-provider
    model: example-model
    thinking: minimal
    checksFile: /absolute/path/to/trusted-checks.json
    tools: [read, edit, write]
    startTimeoutMs: 30000
```

The status extension must match the Orca build. Point to a trusted local copy, not a file in the checkout being edited. `caffeine runtime check --for local --runtime orca` validates local settings without starting a worker; `--for job` checks job selection. Neither verifies the server, executable or model. The first actual launch checks the pinned versions. Use `caffeine job start --backend orca --pane builder --key KEY --brief FILE`; the pane argument is a reserved worker slot, not an existing Orca pane. Choose a fresh slot name for each job. Caffeine creates its own terminal.

## Switch a local delivery

Save the host configuration and the trusted checks file outside the checkout. Use the same check IDs as the task and the project's factory combined. For a Node project with one required check named `test`, the checks file can contain `{"test":["node","--test"]}`. Only enable commands you trust to run in that checkout.

Start with `{"runtime":"paseo","requiredChecks":["test"]}` in the task file. To use the configured Orca profile, change just `runtime` to `"orca"`. Use the same command for either choice from a clean checkout. Choose a fresh external run directory for each start.

```sh
caffeine blueprint run delivery --repo . --task "$task" --brief "$brief" --run "$run" --checks "$checks" --json
caffeine delivery status --run "$run" --json
caffeine delivery resume --run "$run" --json
```

The controller starts role jobs on Paseo. Orca creates a fresh builder slot and a separate reviewer slot. An explicit `--checks FILE` overrides the Orca host default. To name slots or allocate additional reviewers, supply both `--implementer-pane` and `--reviewer-pane` and repeat the reviewer flag as needed. The run saves its commands, profile and slots. Editing the task or checks file won't change an existing run.

Choose a Pi thinking level supported by your model. Managed Orca delivery defaults to `off` for existing profiles. Some models map that to `minimal`. Set `thinking: minimal` explicitly for those models. Caffeine checks the actual level along with the provider, model and tools before it sends an assignment. On a mismatch, check for an unused terminal as described below and start a fresh run with the corrected profile.

## Evidence and recovery

If a saved run reports an extra terminal, Caffeine lists its pane key and pauses before launching or sending. In that dedicated profile, run `orca terminal list --worktree "path:$PWD" --json` from the checkout. Match the reported tab and leaf to the terminal, then restore the missing Pi connection. If you independently confirm the terminal is abandoned, close it in Orca. Run `caffeine delivery resume --run DIR` with the original directory. This keeps the required assignment and its receipts. An unknown pane could still have a live writer, so Caffeine cannot safely close or ignore it automatically.

The dedicated Orca profile reserves its terminals for required reviewers. Advisory scopes are recorded as skipped because an interrupted optional launch could leave a terminal without verifiable identity. Independent correctness and all other required scopes still run.

Orca's public agent lookup can omit a duplicate Pi session. The adapter instead checks a complete stable local terminal inventory and asks every Caffeine Pi process for its pane, checkout, native session ID and file over a private, token-bound endpoint. It refuses an unknown terminal or duplicate identity. Before submission it repeats the inventory and sends the pinned pane, session and process generation to that same endpoint. A request key and intent are stored before submission; after a lost response Caffeine reconciles the exact native transcript and does not blindly resend. Resume retains the session ID, allows a new Orca pane and process generation, and refuses to relaunch while a prior prompt remains unresolved.

The [controlled tests](../tests/runtime/workers/orca-runtime.test.ts) exercise job dispatch, lost responses, duplicate inventory, a stale generation, restart, and a managed delivery turn using doubles. The [inventory tests](../tests/runtime/workers/orca-identity.test.ts) exercise missing and conflicting evidence. The doubles cover failure cases separately from the live probe below. The original experiment observed that Orca's public agent views missed duplicate sessions even when the direct Pi witness identified them; no public agent lookup is used for dispatch.

## Reproduce the live probe

Build Caffeine, put the bundled Orca CLI and Pi on PATH, and set `ORCA_PI_EXTENSION` to the absolute path of the matching Orca Pi status extension. Run from the repository root.

```sh
python3 tests/runtime/workers/herdr-delivery.py --orca
python3 tests/runtime/workers/herdr-delivery.py --orca --multi
```

The probe reuses the Herdr delivery fixture with a disposable Orca profile and loopback model. It checks a reviewed local diff without using a production model account. The controlled tests cover lost replies and process replacement separately.

## Native turns

For Claude Code or Codex delivery, use explicit build and review routes and the trusted `host.json` entries described in the [native delivery setup](runtime-adapter-plan.md#native-claude-code-and-codex-delivery). Native turns use the dedicated Orca profile and create a terminal for each headless turn. Their readiness and replies come from the native session and turn receipts. Standalone Orca jobs still use Pi.
