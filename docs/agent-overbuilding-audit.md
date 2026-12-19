# Agent overbuilding audit

Use the [Blueprint](../blueprints/agent-overbuilding-audit.yaml) to test one removal at a time.

## Run the audit

From the Caffeine checkout, preview the graph, then send the YAML to your configured worker.

```sh
caffeine board --blueprint blueprints/agent-overbuilding-audit.yaml --view blueprint --snapshot
caffeine job start --checkout . --key overbuilding-audit-001 --brief blueprints/agent-overbuilding-audit.yaml
```

Use a new key per audit and reuse it with the same checkout and brief on retries. `caffeine blueprint run` uses [built-in presets](executable-blueprints.md#try-it).

## Inventory and review

Inventory tests and `AGENTS.md` with `git ls-files`. Find standalone checks in scripts, CI and guides. Record the detailed scope.

Pilot on the [delivery guide](../packages/delivery/AGENTS.md) and [Paseo](../tests/runtime/workflow/paseo.test.ts) and [local delivery](../tests/runtime/workers/delivery.test.ts) recovery tests. Compare report integrity and reviewer recovery at their own boundaries.

- Trace test callers and regressions. Look for duplication, private assertions, missed failures, oversized fixtures and speculative cases. Preserve distinct integration, recovery and compatibility checks. Report production changes separately.
- Review guidance for scope, enforcement and obsolete or conflicting claims. Find the authoritative rule or reusable check. Weigh upkeep against the failure a new check catches. Preserve needed judgment.

## Run a removal trial

Work only in the detached worktree. Record versions, commands and results.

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

1. Establish a passing control. Record failures and missing dependencies.
2. Reproduce each failure at the original test boundary with a temporary defect if authorized. Confirm the expected reason. Revert the defect immediately and recheck the control.
3. Remove one item. Repeat the same failures with surviving tests, then revert the defects and verify the control. Run affected suites or `bun run test` for wider impact. Reuse results from the same tree. Keep the original if any failure goes undetected. Mark unproven cases Inconclusive.
4. For instructions, confirm equivalent enforcement or walk a realistic request to the authoritative rule. Record scope and limits.
5. Restore a clean tree between trials. Put `$audit_dir/report.md` and evidence beside the worktree. Run `cd "$audit_repo" && git worktree remove "$audit_dir/worktree"`.

## Report

Rank findings by impact and evidence. Label untried proposals and limits. Zero removals is valid.

```text
# Audit at <commit>

Coverage | Inventory, scope, environment, checks and skips

Rank | Verdict | File and line | Obligation | Surviving checks or guidance | Evidence and limits

Trials | Baseline, edit, checks, outcomes and restored control
Removals | Test and instruction lines separately, with estimates labeled
Causes | Observed causes and prevention
```

Inspired by Lauren Tan’s [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g) and Cursor’s pstack skills [Subtract Before You Add](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-subtract-before-you-add/SKILL.md), [Test Behavior](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md), [Correct](https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md) and [No Prose](https://github.com/cursor/plugins/blob/main/pstack/skills/no-prose/SKILL.md).
