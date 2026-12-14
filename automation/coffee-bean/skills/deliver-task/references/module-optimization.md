# Plan a faster or simpler module

Put the following evidence and checks in the accepted plan. Mark missing measurements as work for an authorized worker.

| Plan item | What to record |
| --- | --- |
| Operation | The user action or public entry point, its callers, and where the user sees the work complete. |
| Behavior | A success case and a relevant failure or boundary. State the observable output, saved state and external effects that matter in each. Confirm any proposed product trade-off with the requester. |
| Speed goal, if requested | Baseline revision, representative input size and distribution, concurrency, cache state, resource limits, metric, target and command. For a p95 target, collect enough requests per batch to measure the tail. |
| Simplicity goal, if requested | Code or dependencies that might be redundant, who still uses them, and how to check compatibility. Count the net change in handwritten production lines across callers. Exclude generated files and count tests separately. |

**Check the test before changing the module.** Run it on the baseline and an equivalent internal rewrite. Both should pass. In a disposable copy, break one promised behavior, such as skipping a write or sending it twice. The same check should fail for that reason. Read back the result or count the effects at the receiving end.

**Change one thing per attempt.** For speed, profile the end-to-end operation first. If a required stage alone exceeds the target, record that limit. Start with unused or repeated work at the measured bottleneck. For simplification, trace callers before deleting one candidate. Re-run the behavior checks after each change. A safe deletion can meet a simplicity goal within any agreed performance budget.

**Give the reviewer reproducible evidence.** For a speed claim, alternate baseline and candidate on the frozen workload. Separate cold and warm samples when both matter. Report sample counts, the chosen metric and its spread, completed work, errors and resource use. Compute latency speedup as baseline divided by candidate, or throughput gain as candidate divided by baseline. Report a missed target or an inconclusive measurement as such. List each kept or reverted change and its reason. Report behavior and each requested outcome separately.

Adapted from pstack’s [performance playbook](https://github.com/cursor/plugins/blob/ab87fbc2134ca71833bfb23e44ac4cb398960053/pstack/skills/poteto-mode/playbooks/perf-issue.md) and [benchmark checklist](https://github.com/cursor/plugins/blob/ab87fbc2134ca71833bfb23e44ac4cb398960053/pstack/skills/benchmark-checklist/SKILL.md).
