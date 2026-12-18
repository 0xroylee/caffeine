# Compare workflow runs

Use this for a decision about review quality, token usage or latency. For ordinary delivery, report actual usage in the run record.

1. Before running, name the decision, the required findings or outcomes, and the improvement that would change the choice. Fix the trial budget. Keep the scoring key out of the reviewer brief.
2. Give each variant the same frozen task, acceptance criteria, permissions and tools. Hold the model and effort fixed unless one is the variable under test. Alternate the order across fresh sessions to reduce cache and warm-up bias. Record cache reads separately.
3. Check the work actually completed. Score known blockers caught or missed, unsupported blockers, and incorrect verdicts. Keep failures, retries and incomplete runs visible. A missed required blocker disqualifies that variant from an efficiency win.
4. Compare complete, quality-qualified runs. Report sample counts, medians and ranges for tokens and wall time, plus raw error and miss counts across **all** attempts. A single pair is a case observation. If the apparent gain falls within ordinary variation, report it as inconclusive. For a cross-project claim, repeat on a different project shape.

When comparing pre-build examples on matched deliveries, include the cost of preparing and running the example. Record where the first observation exposed the defect, the result on the final candidate, and any extra freeze caused by an advisory edit after PASS. Count those freezes separately from corrections of confirmed blockers.

Adapted from pstack’s [benchmark checklist](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/benchmark-checklist/SKILL.md).
