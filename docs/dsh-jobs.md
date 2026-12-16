# Local DeepSeek Harness jobs

Use `bean job` to run DeepSeek or Z.ai GLM through DeepSeek Harness (`dsh`). This opt-in path is experimental. [Controlled CLI tests](../automation/coffee-bean/test/workers/dsh-jobs.test.ts) exercise both model families on both hosts. No combination has been verified with a live model. Reviewed delivery and default routes stay unchanged.

## Set up one host

Install the [official DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) on the host and make the `dsh` executable available to its agent launcher. Run `dsh web` and [configure models](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) in **Settings → Models**. Choose the DeepSeek API or add Z.ai with provider ID `zai`. Keep credentials and tool permissions in the harness. The readiness message and subsequent turns can incur API charges.

**Paseo** uses the community [DeepSeek Harness plugin](https://paseo.sh/plugins/geoqiao/deepseek-harness). Review the plugin before installing it on your local daemon. Confirm that the provider is available and lists your model.

```sh
paseo plugin add geoqiao/deepseek-harness
paseo provider diagnostic deepseek-harness
paseo provider models deepseek-harness --thinking --json
```

**Orca** requires a dedicated local profile with this checkout registered. Use an Orca version with [native DSH Chat](https://orca.dev/docs/agents/supported) and [agent commands](https://orca.dev/docs/cli/reference) for models, launch with `--surface chat`, list, read, send and wait. Set the profile's absolute canonical path in the shell and configuration. Use the same profile for every call. The Pi status extension and terminal slots are unnecessary for Chat.

```sh
export ORCA_USER_DATA_PATH=/absolute/path/to/dedicated-orca-profile
orca agent installed --worktree "path:$PWD" --json
orca agent models --agent dsh --worktree "path:$PWD" --json
```

## Select a route

Add the desired backend to `~/.config/coffee-bean/workers.yaml` or point `COFFEE_WORKER_CONFIG` at a separate file. Use a separate config to keep an existing Orca Pi delivery profile available. These examples show one model per host. Either model works with the same configuration fields on either host when listed.

```yaml
schemaVersion: 1
backends:
  paseo:
    enabled: true
    harness: dsh
    provider: deepseek-official
    model: deepseek-flash
    thinking: high
  orca:
    enabled: true
    dedicated: true
    userDataPath: /absolute/path/to/dedicated-orca-profile
    harness: dsh
    provider: zai
    model: glm-5.4
```

Use the exact two parts of the host's model ID. For example, `["zai","glm-5.4"]` maps to `provider: zai` and `model: glm-5.4`. Set `thinking` only to an effort listed for that model. Omit it to accept the provider default. Coffee Bean refuses missing or ambiguous models and unlisted effort choices.

## Check a job and continue it

From the registered checkout, choose a host and a fresh start key. The runtime check validates local settings only. The start command checks the host catalog, launches a readiness turn and verifies the route before sending the brief.

```sh
bean runtime check --for job --runtime paseo
bean job start --backend paseo --key dsh-example-1 --brief /path/to/brief.txt --json
bean job list
bean job status JOB --json
bean job resume JOB
bean job send JOB --key follow-up-1 "Summarize the result in one line."
```

Replace `JOB` with the returned job ID. To test Orca, use `orca` in both commands and a new start key. Check that the reported route and target remain the same after restarting the CLI. Repeating the same key and text must return the existing receipt. Repeat for each model family before claiming live compatibility.

## Recovery

- For `launch unknown` or a pending assignment, inspect the host and run `bean job resume JOB`. It can submit the original brief once if the worker became ready late. It never starts a replacement conversation. Reusing a key retains the pinned route even if the YAML changes.
- If a session is missing, reopen the original conversation on the pinned host. Paseo needs its matching agent, checkout and original READY message ID. Orca needs a unique local Chat, matching workspace and the same native DSH handle. A cleared conversation or terminal fallback cannot take the assignment.
- Orca's list and history omit model settings. Bean reads the selected model and effort from the dedicated profile's `agent-session-domain.db` in read-only mode. Missing fields or a changed schema block dispatch. This verifies the host's selection and cannot independently attest which remote model served a turn.
- If a send loses its reply, use status or resume. Paseo matches the marked user message and response. Orca checks the request ID with `agent wait` or, if the receipt was lost, searches the last 100 history entries for the unique marked turn. Keep a pending operation unresolved if history is insufficient. A fresh key could duplicate work.
