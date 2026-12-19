# Agent overbuilding audit

**What actually breaks if we remove this?** The [YAML Blueprint](agent-overbuilding-audit.yaml) defines the audit sequence and decisions for one coding agent.

## Run the audit

From the Caffeine checkout, render the Blueprint graph on the standalone board.

```sh
caffeine board --blueprint docs/agent-overbuilding-audit.yaml --view blueprint --snapshot
```

To run the audit manually through the configured worker backend, submit the YAML as the agent's brief.

```sh
caffeine job start --checkout . --key overbuilding-audit-001 --brief docs/agent-overbuilding-audit.yaml
```

Choose a new key for each audit. If launch or submission is uncertain, retry with the same key, checkout and brief. The board command renders the graph without starting a worker. The job sends the file as text to the agent, which follows the stages using this guide. The `caffeine blueprint run` command starts Caffeine's [fixed presets](executable-blueprints.md#try-it).

## Inventory and review

Use `git ls-files` to enumerate tracked files. Find test files and `AGENTS.md` guides at the audited revision. Cross-check package scripts, CI and documented manual checks for standalone probes, parity runners and smoke checks that filename filters can miss. Record the inventory and which parts received a detailed review.

Start with the [delivery guide](../packages/delivery/AGENTS.md) and checkpoint recovery in the [Paseo tests](../tests/runtime/workflow/paseo.test.ts) and [local delivery tests](../tests/runtime/workers/delivery.test.ts). Trace each candidate to its callers, observable contract, supporting guide or check, and regression history where available.

- **Tests.** Look for scenarios that cover the same behavior through the same boundary, assertions about private implementation, and checks that still pass when the behavior breaks. Review oversized fixtures, helpers and mocks, speculative cases, and production code reachable only through artificial tests. Preserve distinct integration boundaries, historical regressions, recovery paths and compatibility cases. Record production simplifications as findings for a separate change.
- **Instructions.** Review each claim for its applicable scope, actual enforcement, duplication, obsolescence, conflicts and speculative requirements. Locate the authoritative instruction or existing mechanical check and verify that it applies under the same conditions. For a proposed check, look for one to reuse and weigh the cost of writing, running and maintaining it against the failure it would catch. Preserve guidance that calls for judgment when equivalence is uncertain.

For example, the Paseo legacy recovery case rejects a changed completed report and accepts the original when recovery finishes. The local parallel review case verifies that recovery reruns the incomplete reviewer and preserves completed work. Exercise each obligation at its own boundary before treating the tests as interchangeable.

## Run a removal trial

Record the commit, Node and Bun versions, exact commands and baseline results. Use a detached worktree outside the original checkout. The following setup audits committed `HEAD` and stores the report beside the worktree.

```sh
audit_repo=$(git rev-parse --show-toplevel) || exit 1
audit_dir=$(mktemp -d "${TMPDIR:-/tmp}/caffeine-audit.XXXXXX") || exit 1
git -C "$audit_repo" worktree add --detach "$audit_dir/worktree" HEAD || exit 1
cd "$audit_dir/worktree" || exit 1
git rev-parse HEAD
node --version
bun --version
bun install --frozen-lockfile || exit 1
bun run build || exit 1
bun run test:recovery
bun test ./tests/runtime/workflow/paseo.test.ts ./tests/runtime/workers/delivery.test.ts
```

1. Establish a passing control with the smallest relevant check. Record failures or unavailable dependencies before evaluating a candidate.
2. For each obligation covered by a test candidate, reproduce the historical failure or introduce a temporary defect through the same observable boundary (within the authorized trial scope, in the scratch worktree only). With the original test or assertion present, confirm that the check fails for the expected reason. Immediately revert the temporary defect and verify the control passes.
3. Remove one test, assertion, fixture element or instruction claim. Check the resulting tree with the affected suites, reusing equivalent evidence such as `test:recovery` for the pilot. Skip a focused rerun when a full suite on the same tree already exercised it. For each test obligation, reintroduce the same defect, check whether surviving tests catch it for the expected reason, then immediately revert the temporary defect, leaving only the trial removal. Verify that the control passes on that tree. Keep the case if its removal loses detection. Mark any unproven obligation inconclusive. Run `bun run test` when the impact extends beyond the affected suites and record any skips or limits.
4. For an instruction candidate, show that the equivalent enforcement still runs or walk a realistic request through the remaining guide to show that the authoritative instruction is discoverable and applies. Note the limits of a guide walkthrough.
5. Restore the trial edit, confirm a clean scratch tree and start the next candidate from the same baseline. Save the report as `$audit_dir/report.md` and any retained evidence beside it, outside both checkouts. When done, run `cd "$audit_repo" && git worktree remove "$audit_dir/worktree"`.

## Report

Rank findings by the impact of the simplification and strength of evidence. Label untried proposals and distinguish estimated line reductions from verified ones. Limit conclusions to the behavior and instruction coverage exercised.

```text
# Audit at <commit>

## Coverage and limits
Inventory counts and paths, detailed scope, environment, checks and skips.

## Ranked findings
Rank | Verdict | File and line | Behavior or instruction | Surviving coverage or enforcement | Evidence and limits

## Trial evidence
Candidate, baseline, edit, exact commands and outcomes, and restored control.

## Estimated removals
Test lines and instruction lines as separate estimates with supporting findings.

## Causes and prevention
Observed source of duplication or growth and the smallest prevention for it.
```

The audit adapts ideas from Lauren Tan’s [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g) and Cursor’s pstack [Subtract Before You Add](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-subtract-before-you-add/SKILL.md), [Test Behavior](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md), [Correct](https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md) and [No Prose](https://github.com/cursor/plugins/blob/main/pstack/skills/no-prose/SKILL.md) skills.
