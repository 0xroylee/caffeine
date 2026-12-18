# Core decisions and saved state

## Ownership

The [workflow engine](src/workflow/engine.ts) applies Blueprint decisions. [Benchmark](src/bench/trials.ts) compares trials and [Upgrade](src/upgrade/upgrade.ts) selects an active version. Delivery coordinates workers and reporting displays saved results.

## Local rules

- Resume from the saved Blueprint and budgets. A new active version applies to new runs. The board’s `workflow.json` is a [projection of execution](../../docs/executable-blueprints.md#execution-and-migration).
- Require the local execution receipt for promotion. Imported trial results support comparison only. Preserve [retry and rollback behavior](../../docs/benchmark-upgrade.md#status-rollback-and-retries).
- Keep saved state readable without loading live adapters. Core must build without messaging, reporting or transport sources, including their types.

## Verification

- For decisions and persisted versions, run `bun test ./tests/runtime/workflow/engine.test.ts ./tests/runtime/bench-upgrade.test.ts`.
- For dependency changes, run `bun test ./tests/runtime/import-boundaries.test.ts ./tests/runtime/core-only.test.ts`.
