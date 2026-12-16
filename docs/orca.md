# Local Orca and Pi workers

For standalone jobs through DeepSeek Harness, use the [experimental Orca Chat setup](dsh-jobs.md) instead of the Pi terminal setup below.

Coffee Bean can use Orca as the terminal host for local Pi jobs and reviewed local delivery. The Pi harness supplies the native session, generation, model, tool and transcript evidence; the workflow controller uses the same checkpoint and review rules as Herdr. Orca cannot publish a PR. The live probe used Orca 1.4.310 on macOS arm64 and Pi 1.10.0 with a deterministic loopback model. It exercised actual Pi file tools, correction, independent review, stale report recovery, and a two-checkpoint run with parallel reviewers. It did not assess model quality or remote execution.

## Configure an isolated profile

Use Orca 1.4.310, Pi 1.10.0, and the matching Orca Pi status extension. Create a dedicated Orca user-data directory and run its local server under that profile. Register the checkout in Orca. The operator must reserve the profile and checkout for Coffee Bean Pi terminals: any disconnected, unknown, remote or uninstrumented terminal in the checkout prevents dispatch. Set `ORCA_USER_DATA_PATH` to the exact absolute, canonical profile directory for every start, status, send and resume.

Configure `~/.config/coffee-bean/workers.yaml` (or `COFFEE_WORKER_CONFIG`):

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
    tools: [read, edit, write]
    startTimeoutMs: 30000
```

The status extension must match the Orca build. Point to a trusted local copy, not a file in the checkout being edited. `bean runtime check --for local --runtime orca` validates local settings without starting a worker; `--for job` checks job selection. Neither verifies the server, executable or model. The first actual launch checks the pinned versions. Use `bean job start --backend orca --pane builder --key KEY --brief FILE`; the pane argument is a reserved worker slot, not an existing Orca pane. Choose a fresh slot name for each job. Coffee Bean creates its own terminal. For reviewed delivery, select `{"runtime":"orca","requiredChecks":["test"]}` in the task and use `bean delivery start` with trusted external checks and distinct, fresh `--implementer-pane` and `--reviewer-pane` slot names. The usual delivery status, resume and correction commands apply.

## Evidence and recovery

If a saved run reports an extra terminal, Bean lists its pane key and pauses before launching or sending. In that dedicated profile, run `orca terminal list --worktree "path:$PWD" --json` from the checkout. Match the reported tab and leaf to the terminal, then restore the missing Pi connection. If you independently confirm the terminal is abandoned, close it in Orca. Run `bean delivery resume --run DIR` with the original directory. This keeps the required assignment and its receipts. An unknown pane could still have a live writer, so Bean cannot safely close or ignore it automatically.

The dedicated Orca profile reserves its terminals for required reviewers. Advisory scopes are recorded as skipped because an interrupted optional launch could leave a terminal without verifiable identity. Independent correctness and all other required scopes still run.

Orca's public agent lookup can omit a duplicate Pi session. The adapter instead checks a complete stable local terminal inventory and asks every Coffee Bean Pi process for its pane, checkout, native session ID and file over a private, token-bound endpoint. It refuses an unknown terminal or duplicate identity. Before submission it repeats the inventory and sends the pinned pane, session and process generation to that same endpoint. A request key and intent are stored before submission; after a lost response Coffee Bean reconciles the exact native transcript and does not blindly resend. Resume retains the session ID, allows a new Orca pane and process generation, and refuses to relaunch while a prior prompt remains unresolved.

The [controlled tests](../automation/coffee-bean/test/workers/orca-runtime.test.ts) exercise job dispatch, lost responses, duplicate inventory, a stale generation, restart, and a managed delivery turn using doubles. The [inventory tests](../automation/coffee-bean/test/workers/orca-identity.test.ts) exercise missing and conflicting evidence. The doubles cover failure cases separately from the live probe below. The original experiment observed that Orca's public agent views missed duplicate sessions even when the direct Pi witness identified them; no public agent lookup is used for dispatch.

## Reproduce the live probe

Build Coffee Bean, put the bundled Orca CLI and Pi on PATH, and set `ORCA_PI_EXTENSION` to the absolute path of the matching Orca Pi status extension. Run from the repository root.

```sh
python3 automation/coffee-bean/test/workers/herdr-delivery.py --orca
python3 automation/coffee-bean/test/workers/herdr-delivery.py --orca --multi
```

The probe reuses the Herdr delivery fixture with a disposable Orca profile and loopback model. It checks a reviewed local diff without using a production model account. The controlled tests cover lost replies and process replacement separately.
