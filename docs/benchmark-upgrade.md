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

`metric` is `tokens` or `latency`; the improvement is a fraction from 0.1 to 1. The minimum is two samples per variant per case and the suite must have at least three distinct cases. `minimumScore` is on a 0–100 scale and applies to every trial. Set `autoPromote` to `false` to collect results without changing the active version. Omit `approvedWorkers` for prompt-only changes. `scorer` is optional; when set it names a validated `.caffeine/scorers` rubric and is fixed by the policy. An approved replacement must also be a committed factory worker and compatible with its stage action. The graph, checks, required recovery transitions and other protected fields cannot change. Prompt additions and runner behavior are trusted operator inputs.

## Propose and run

From the project checkout, propose a change and preview the work. Use an absolute path to your team's private policy.

```sh
policy=/absolute/path/team-policy.json
caffeine upgrade propose --stage build --prompt-file guidance.txt --output candidate.json
caffeine bench preview --policy "$policy" --candidate candidate.json
```

Preview shows the baseline and candidate digests, runner, scorer, team goal and automatic promotion setting. Three cases with two samples for each of two versions require **12 runner calls**. Preview makes none. It creates no evidence and leaves the active version unchanged. Add `--json` for machine-readable output.

Run the same comparison by adding an evidence path. **If the policy enables automatic promotion, a qualifying result can activate the candidate.** Set `autoPromote` to `false` in the policy for measurement only.

```sh
caffeine bench run --policy "$policy" --candidate candidate.json --output evidence.json
```

The policy supplies the suite, runner and optional scorer. Explicit values must match. Both commands default to two samples per version per case. If the team requires more, pass the same `--samples N` to both commands. Use the same `--task FILE` and optional `--base REV` across proposal, preview and run when these affect the Blueprint or its checks.

A fresh run reads the active Blueprint at launch. To require exactly the baseline you previewed, save `caffeine blueprint preview --repo . --json > baseline.json` and supply `--baseline baseline.json` to both Benchmark commands. The importer ignores selection, scheduling, routing and policy display fields and validates the graph and digest. An explicit baseline that has gone stale stops the run. A retry with the same output uses the recorded baseline, even after promotion.

For a worker substitution, supply a digest-validated candidate with an approved worker. To generate guidance from prior failures, use `caffeine upgrade propose --stage build --evidence evidence.json --output next.json`. The suggestion needs fresh matched trials to qualify for promotion.

## Compare and adopt

Use `upgrade compare` to run the matched Benchmark and see what to do next. It uses the same settings and saved results as `benchmark run`. With `autoPromote` enabled, comparison can activate a qualifying candidate immediately. To decide yourself, set `autoPromote` to `false` **before** comparing.

```sh
caffeine upgrade propose --stage build --prompt-file guidance.txt --output candidate.json
caffeine upgrade compare --policy "$policy" --candidate candidate.json --output evidence.json
```

| Decision | Next step |
| --- | --- |
| `ready` | Review the comparison. Run `adopt` if you want to use the candidate. |
| `adopted` | The candidate is active. Keep the baseline digest for rollback. |
| `rejected` | Read the reason. A manual decision cannot override failed checks or team goals. |
| `stale` | Run a new comparison with a fresh output path against the active version. |
| `inactive` | This result was applied earlier and the version has since changed. Replaying it leaves the current version in place. |

For a `ready` result, pass the original evidence path, policy, and any matching `--task` and `--base` settings. You can preview an older commit. Both automatic and manual activation require the measured commit to match the checkout's current `HEAD`. Adoption rechecks the suite, scorer, resolved runner path and contents, policy and exact evidence bytes against the host's private trial receipt without calling the runner again. A copied or modified export, standalone trial, or older receipt without version history cannot authorize adoption.

```sh
caffeine upgrade adopt --policy "$policy" --evidence evidence.json
caffeine upgrade status
```

Save the `previous` digest from adoption. To restore it later, run `caffeine upgrade rollback --version DIGEST`. Retrying a completed adoption cannot undo a rollback. An unused comparison expires when the active version changes, even if the team later returns to the original baseline.

## Standalone trials

The [build-only runner example](../examples/benchmarks/build-runner/README.md) is a working runner to copy.

Without a team policy, specify the suite, baseline and trusted runner explicitly. Standalone trials never promote. Use `compare` to check saved results against the current suite and runner.

```sh
caffeine bench preview --suite delivery-cases --baseline baseline.json --candidate candidate.json --runner /absolute/path/to/local-runner
caffeine bench run --suite delivery-cases --baseline baseline.json --candidate candidate.json --runner /absolute/path/to/local-runner --output manual.json
caffeine bench compare --evidence manual.json --runner /absolute/path/to/local-runner
```

The command was called `caffeine benchmark` before. That name still works for one release and prints a notice on stderr.

Each invocation receives one JSON object on stdin: `{task, blueprint, sample}`. It must print one JSON object containing `score` (0–100), nonnegative integer `defects` and `regressions`, boolean `firstPass`, and positive integer `freshTokens` and `durationMs`. It must evaluate the task against its success criteria and report usage and elapsed time. When a scorer is selected, the runner receives its `body`, `labels` and `passingScore` as `scorer` in the input. Instead of `score`, it returns `judgment` ending in the existing two-line `LABEL: <value>` and `REASON: <text>` format. Caffeine validates the label, maps the rubric's 0–1 score to 0–100, and treats a failing label as a failed first pass. The runner still supplies the other metrics. Without a policy, select this mode with `--scorer ID`. A scorer or rubric change makes the evidence stale. Failed processes, malformed responses and missing metrics abort the batch. Each invocation starts in a fresh temporary working directory with an empty environment; this is working-directory isolation, not a filesystem or network sandbox. Use a trusted local runner that prepares any required local inputs consistently and does not publish.

Comparison checks the current suite and executable against their recorded hashes and requires one result for every case, sample and variant. It rejects failed first passes, recorded regressions, lower candidate scores, more defects, and per-pair token or runner-reported duration increases above 10%. Eligibility requires at least a 10% aggregate improvement in tokens or duration without an aggregate increase in the other. Promotion additionally requires the policy's selected metric, improvement and minimum score. The report includes mean scores, fresh tokens, runner-reported duration and observed process wall time; policy thresholds use the runner's duration, which excludes process startup if the runner chooses to report it that way. Results are limited to the supplied cases and trusted runner, and are not proof of general quality.

## Status, rollback and retries

`caffeine upgrade status --repo DIR` lists the active digest and immutable versions. `caffeine upgrade rollback --repo DIR --version DIGEST` selects an existing version. Repeating that command with the same digest is harmless. Versions and execution receipts live in private local state under `$XDG_STATE_HOME/caffeine/upgrades` (or `~/.local/state/caffeine/upgrades`), keyed by the GitHub origin owner and repository on this host. Managed delivery clones and sibling worktrees with the same GitHub origin use the same version. Other projects use the Git common directory. The host policy still names the operator checkout. A committed Blueprint change that no longer matches the recorded origin fails closed; reconcile the project state before starting another run.

A completed policy-bound execution and its promotion commit together in private state. Retrying with the same output and inputs recovers an interrupted evidence export without executing or promoting again; changing those inputs or an existing output is refused. Simultaneous duplicate invocations may both execute, but only one records the operation. Retry an invocation that reports a concurrent completion. A retry of an old operation does not undo a later rollback. A failed batch leaves no evidence output and can be retried. Evidence exports are not authenticated: keep them in trusted storage and use the local execution receipt, rather than an imported file, for promotion.

Preview and new delivery settings resolve the active version when the committed origin and required checks still match. Existing delivery snapshots retain their pinned Blueprint. Changing a host policy does not rewrite those snapshots or automatically change the active version.
