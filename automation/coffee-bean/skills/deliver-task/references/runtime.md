# Select the runtime

A runtime owns the worker session. Coffee Bean owns the delivery rules. Check the requested operation before launching a managed coordinator or worker. Questions, intake-only briefs and existing unmanaged sessions require no new launch.

| Runtime | Managed delivery | Local job |
| --- | --- | --- |
| Paseo | Supported, default | Supported |
| Herdr | Unsupported | Pi only, opt in on the host |
| Orca | Unsupported | Unsupported |

## New delivery

Use the explicit task runtime first, then the committed repository preference, then Paseo. Treat “deliver this with Herdr” as a runtime request. A language version, model or request to view a terminal does not select the runtime. Put a requested runtime in the [task settings](../../intake-task/references/repo-config.md#runtime-selection). Check the same baseline and task file you will pin.

```sh
bean runtime check --repo "$product_repo" --base "$baseline_sha" --task "$task_settings"
```

If incompatible, report the requested operation and supported options. Leave the request and existing work intact. Never change the runtime, turn a delivery into a local job or skip review to bypass a refusal. A different choice requires a changed brief. A successful check establishes adapter support only. Still verify the host, provider, route and worker identity before sending work.

## Resume

Read the original run record first. Use `bean runtime check --pin "$routes_pin"` or the saved required-checks file. Compare the runtime on both pins when present. Older managed pins without the field use Paseo. Reconcile any mismatch with the recorded owner before continuing. Never apply new defaults to existing work.

## Runtime operations

Use the [Paseo adapter](paseo.md) for supported managed runs. Keep the recorded host, workspace, coordinator identity and launch receipts through retries, replanning and recovery. A managed runtime must support verified routes, independent worker identities, receipt reconciliation and controlled shutdown before it can own delivery.

For a separate local job, use `bean runtime check --for job --runtime herdr` or omit `--runtime` for the host default. Follow `bean job --help` and keep the original job ID for follow-ups. A local prompt receipt cannot establish a delivery verdict.
