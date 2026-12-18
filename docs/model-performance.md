# Compare coding models and choose routes

The default and core-only builds include reporting. A [minimal build](../CONTRIBUTING.md#build-from-source) still collects delivery samples. Restore reporting to import trials or read saved results.

Use `caffeine board --view performance --snapshot` to inspect local results. Press **7** in the terminal board. Filter by `--source delivery|trial`, `--role`, `--category`, `--complexity`, `--status` and `--lookback DAYS`. The JSON report also supports `--suite NAME`.

```sh
caffeine board --view performance --source delivery --category run --lookback 30 --snapshot
caffeine performance report --json
```

## What gets measured

The controller records checkpoint and run outcomes under `$XDG_STATE_HOME/caffeine/performance`, defaulting to `~/.local/state/caffeine/performance`. Set `CAFFEINE_PERFORMANCE=off` to disable collection, imports and reading. No external reporting service is involved. IDs for live deliveries are hashed. Use short non-sensitive labels, since the board displays them. Trial data and live delivery observations stay separate.

- Checkpoint and run counts measure distinct work. A newer correction can settle an earlier failure without adding a second run. First pass means a completed pass with zero builder retries. Defects count failed verification or review decisions. A missing report needs evidence recovery. It does not count as a code defect.
- Herdr reads model and tool-turn usage from the verified implementer session. The Paseo coordinator can include `measurement` on each build or fix decision, for example `{"model":"gpt-6.1-terra","provider":"codex","freshTokens":2450,"cacheRead":9000,"durationMs":21000}`. Use the actual provider record for that build. Run duration includes waits and reviews. Builder token counters exclude other roles. A mixed or unreported route has unknown attribution.
- The board shows means and known sample counts. Missing values stay unknown, including unmeasured human interruptions and post-merge regressions. Storage is best effort. An interrupted write can leave a measurement missing while the delivery remains recoverable.

## Import a matched trial

Use a trusted JSON file. Choose a new suite ID for a changed case definition. The manifest declares the complete set of cases and models in advance. This partial example shows the shape. A full comparison needs at least two runs for each model on each case.

```json
{
  "manifest": {
    "suite": "workflow-study-1",
    "cases": ["checks", "review", "resume"],
    "models": ["gpt-6.1-terra", "claude-sonnet-5-5"],
    "minRuns": 2
  },
  "samples": [
    {
      "version": 1, "id": "checks-terra-1", "at": "2026-12-14T08:00:00Z",
      "source": "trial", "suite": "workflow-study-1", "caseId": "checks",
      "runtime": "paseo", "role": "build", "category": "coding",
      "complexity": "bounded", "provider": "codex", "model": "gpt-6.1-terra",
      "effort": "high", "status": "passed", "firstPass": true, "defects": 0,
      "retries": 0, "regressions": 0, "interruptions": 0,
      "durationMs": 19000, "freshTokens": 5900, "cacheRead": 11000, "score": 90
    }
  ]
}
```

```sh
caffeine performance import trials.json
caffeine performance report --suite workflow-study-1
caffeine board --view performance --source trial --snapshot
```

Keep every attempted run, including failures and interruptions. Use a unique ID per trial. An identical import is idempotent. Conflicting IDs or manifest definitions fail validation. An interrupted import can be repeated from the same file. Sample scores range from 0 to 100. Only import measured fields. Keep source code, prompts and transcripts out of this file.

The recommendation compares matched case medians, requiring at least three distinct cases. Every named model needs the declared coverage. A candidate must pass every mandatory case on its first attempt. The comparison requires complete time, fresh tokens, defect and regression evidence. A recommendation needs at least a 10% improvement in median time or fresh tokens, no worsening of the other median, no per-case slowdown or token increase over 10% and no lower comparable quality. Date and status filters affect the display. Recommendations use the full history for the visible trial suites. Recommendations are advisory. Only a confirmed change to route settings can change future dispatches.

## Opt in to adaptive routing on Paseo

Keep worker profiles separate from the graph. Place this under the existing `x-caffeine` mapping in the project's committed `.caffeine/factory.yaml`. These aliases reference supported subscription routes. Explicit role settings still win.

```yaml
routing:
  strategy: adaptive
  planning: {default: astra, exploration: fable}
  implementation: {mechanical: luna, routine: terra, complex: opus}
  review: {correctness: sol, architecture: opus}
  recovery: {firstFailure: same-worker, repeatedFailure: replan, ineffectiveCorrection: escalate}
```

At intake the coordinator records a workload classification in the task file. This example asks for additional architectural attention.

```json
{"requiredChecks":["unit"],"workload":{"complexity":"routine","risks":["architecture"],"exploration":true,"previousFailures":0,"budget":"normal"}}
```

```sh
caffeine blueprint preview --repo . --task task.json --json
caffeine route ls --repo . --task task.json --check
```

Any declared risk or two previous failures promotes the build to complex. A constrained budget keeps the current build route for complex work. A task-level `routing` block replaces the repository policy. Set `{"strategy":"fixed"}` to use standard role resolution. Without a policy, existing defaults stay in effect. Herdr uses the fixed host Pi profile and refuses adaptive role overrides. The coordinator, authorization and independent review rules stay unchanged.

The workflow pins the decision. After a repeat failure, diagnose and replan. When an ineffective correction calls for escalation, use only a verified and authorized route from the saved run. An instruction to escalate does not permit a provider change, an extra budget or a new charge. Never use an observed benchmark result to rewrite an in-flight pin.

## Recover a failed checkpoint

New managed Paseo runs opt in through the `routing.recovery` block in the example above. Put the verified `routes.json` next to `required-checks.json` before initialization. The controller pins its digest and checks the route journal when a worker finishes. New adaptive recovery runs require that pin. After each failure, read `recoveryToken` from `caffeine workflow paseo current`. Request that exact READY reply and pass its token to `caffeine route verify` with the pin and fix role before assigning the correction. Each failure issues a new token, even when the worker and candidate are unchanged. Existing runs retain their original evidence contract. Herdr keeps its approved Pi profile and follows the shared investigation threshold.

| Evidence | Coordinator action |
|---|---|
| First failure | Send the reproducer to the same worker unless the blueprint explicitly assigns another fix role. |
| Second failed attempt or earlier configured investigation | Identify the failed assumption and replan with that worker. |
| Failed revised correction with escalation enabled | Replace the implementer. A model change requires a previously pinned fallback and permission for provider or billing changes. |
| Constrained budget | Keep the worker and route. Diagnose and replan within the remaining budget. |
| No attempts left | Preserve the last candidate and open findings. Continue independent units without resetting the budget. |
| Disputed required finding | Request [independent adjudication](../automation/caffeine/skills/deliver-task/references/review.md#resolve-a-disputed-review) before recording a failed review. |

### Reuse the failure evidence

`caffeine workflow paseo current` returns `correctionContext` during correction and verification. It identifies the latest failed checks and up to two rejected reviews in the current checkpoint. Each finding includes the review attempt, assigned scope IDs and up to 1,600 characters from a required blocking report. Use the saved report when `truncated` is true. Advisory reports, missing evidence and disputed attempts are excluded. Reviewers verify the new evidence independently.

If a proposed fix returns any tree already rejected by review in this checkpoint, Paseo refuses that submission and keeps the journal intact. Herdr has already performed the work, so it records the unsuccessful attempt and waits for a revised correction. Both preserve the remaining review rounds. A check failure by itself can be retried on unchanged files. The context clears at the next checkpoint. On an older run already waiting for verification of a rejected version, follow [the return-to-fix action](../automation/caffeine/skills/deliver-task/references/runtime.md#recover-a-managed-checkpoint). An interrupted review with recorded evidence can still finish its original assignments. Herdr checks each saved job and attempt. If only part of a group started, it reconciles the submitted required work and sends the duplicate back for correction without launching the rest. If an older correction cleared the reports, Herdr looks for the matching archived assignment and report or failed check receipts. It skips missing or mismatched files and preserves the exact prompt for work already sent. These excerpts can guide the fix but cannot approve a new candidate.

For example, a preview still changes persistent directory timestamps after a correction. Read `caffeine workflow paseo current` and verify the worker. A replan decision for the default graph can look like this.

```json
{
  "checkpoint": "preview",
  "stage": "fix",
  "round": 3,
  "outcome": "pass",
  "tree": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "workerRunId": "verified-agent-id",
  "correction": {
    "failedTree": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "cause": "The temporary directory resolves inside the live store.",
    "plan": "Check directory identity before writing and test linked store paths."
  }
}
```

Replace both tree IDs with actual frozen trees. The fix returns to required checks. The coordinator still needs an independent passing review before delivery. If this revised approach fails, follow the [pinned escalation procedure](../automation/caffeine/skills/intake-task/references/routes.md#recover-an-ineffective-correction). Escalation selects a route. The coordinator launches and verifies the worker.
