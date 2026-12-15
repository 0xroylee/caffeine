# Local Blueprint trials and upgrades

A project can try an append-only prompt change or a policy-approved worker change against its current delivery Blueprint. Worker substitutions require Paseo. Herdr and Orca keep fixed Pi assignments and reject worker substitutions at trial and launch. Prompt changes can run on all three. The team owns a private host policy and a trusted local executable. Promotion is opt-in and requires a complete matched execution that meets that policy. Imported evidence can be compared or used to draft a prompt; it cannot trigger promotion.

## Host policy

Create an operator-owned JSON file with mode `0600` outside the checkout. For example:

```json
{
  "repo": "/path/to/project",
  "runner": "/absolute/path/to/local-runner",
  "suite": "delivery-cases",
  "autoPromote": true,
  "minSamples": 2,
  "scorer": "task-compliance",
  "goal": { "metric": "tokens", "minimumImprovement": 0.1, "minimumScore": 90 },
  "approvedWorkers": { "build": ["build-mechanical"] }
}
```

`metric` is `tokens` or `latency`; the improvement is a fraction from 0.1 to 1. The minimum is two samples per variant per case and the suite must have at least three distinct cases. `minimumScore` is on a 0–100 scale and applies to every trial. Set `autoPromote` to `false` to collect results without changing the active version. Omit `approvedWorkers` for prompt-only changes. `scorer` is optional; when set it names a validated `.coffee-bean/scorers` rubric and is fixed by the policy. An approved replacement must also be a committed factory worker and compatible with its stage action. The graph, checks, required recovery transitions and other protected fields cannot change. Prompt additions and runner behavior are trusted operator inputs.

## Propose and run

Capture the current Blueprint as normalized JSON, and create a candidate from a prompt addition:

```sh
bean blueprint preview --repo /path/to/project --json > baseline.json
bean upgrade propose --repo /path/to/project --stage build --prompt-file guidance.txt --output candidate.json
bean benchmark run --repo /path/to/project --suite delivery-cases --baseline baseline.json --candidate candidate.json --policy /absolute/path/team-policy.json --output evidence.json --samples 2
bean benchmark compare --repo /path/to/project --runner /absolute/path/to/local-runner --evidence evidence.json
```

The benchmark reads the graph from preview JSON and ignores the display metadata for selection, routing and policy. Supply the same `--task FILE` and optional `--base REV` to propose and run when task settings affect the Blueprint or required checks. An author can also provide a digest-validated normalized candidate JSON; worker substitutions need the host policy's approval. Instead of `--prompt-file`, `upgrade propose --evidence FILE` generates a fixed prompt addition from failure case IDs in a prior report. The generated suggestion must still pass a fresh matched execution before it can be promoted.

The policy supplies the runner; `--runner` on a policy-bound run is optional and, if supplied, must match. For a comparison without a policy, `bench run` requires `--runner` and does not promote. Each invocation receives one JSON object on stdin: `{task, blueprint, sample}`. It must print one JSON object containing `score` (0–100), nonnegative integer `defects` and `regressions`, boolean `firstPass`, and positive integer `freshTokens` and `durationMs`. It must evaluate the task against its success criteria and report usage and elapsed time. When a scorer is selected, the runner receives its `body`, `labels` and `passingScore` as `scorer` in the input. Instead of `score`, it returns `judgment` ending in the existing two-line `LABEL: <value>` and `REASON: <text>` format. Coffee Bean validates the label, maps the rubric's 0–1 score to 0–100, and treats a failing label as a failed first pass. The runner still supplies the other metrics. Without a policy, select this mode with `--scorer ID`. A scorer or rubric change makes the evidence stale. Failed processes, malformed responses and missing metrics abort the batch. Each invocation starts in a fresh temporary working directory with an empty environment; this is working-directory isolation, not a filesystem or network sandbox. Use a trusted local runner that prepares any required local inputs consistently and does not publish.

Comparison checks the current suite and executable against their recorded hashes and requires one result for every case, sample and variant. It rejects failed first passes, recorded regressions, lower candidate scores, more defects, and per-pair token or runner-reported duration increases above 10%. Eligibility requires at least a 10% aggregate improvement in tokens or duration without an aggregate increase in the other. Promotion additionally requires the policy's selected metric, improvement and minimum score. The report includes mean scores, fresh tokens, runner-reported duration and observed process wall time; policy thresholds use the runner's duration, which excludes process startup if the runner chooses to report it that way. Results are limited to the supplied cases and trusted runner, and are not proof of general quality.

## Status, rollback and retries

`bean upgrade status --repo DIR` lists the active digest and immutable versions. `bean upgrade rollback --repo DIR --version DIGEST` selects an existing version. Repeating that command with the same digest is harmless. Versions and execution receipts live in private local state under `$XDG_STATE_HOME/coffee-bean/upgrades` (or `~/.local/state/coffee-bean/upgrades`), keyed by the GitHub origin owner and repository on this host. Managed delivery clones and sibling worktrees with the same GitHub origin use the same version. Other projects use the Git common directory. The host policy still names the operator checkout. A committed Blueprint change that no longer matches the recorded origin fails closed; reconcile the project state before starting another run.

A completed policy-bound execution and its promotion commit together in private state. Retrying with the same output and inputs recovers an interrupted evidence export without executing or promoting again; changing those inputs or an existing output is refused. Simultaneous duplicate invocations may both execute, but only one records the operation. Retry an invocation that reports a concurrent completion. A retry of an old operation does not undo a later rollback. A failed batch leaves no evidence output and can be retried. Evidence exports are not authenticated: keep them in trusted storage and use the local execution receipt, rather than an imported file, for promotion.

Preview and new delivery settings resolve the active version when the committed origin and required checks still match. Existing delivery snapshots retain their pinned Blueprint. Changing a host policy does not rewrite those snapshots or automatically change the active version.
