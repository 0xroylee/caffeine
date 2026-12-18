# Delivery and recovery

## Ownership

[Local delivery](src/delivery.ts) and [Paseo](src/paseo.ts) coordinate jobs, checks and independent review. Use the [core engine](../core/src/workflow/engine.ts) for stage decisions and the [runtime adapters](../runtimes/AGENTS.md) for worker operations.

## Local rules

- Tie checks and reviews to the frozen candidate and current assignment. A changed tree needs fresh evidence. A failed required check stops the candidate before review.
- On resume, keep valid reports and replace only incomplete assignments. [Recovery](src/recovery.ts) must respect both the remaining correction attempts and the review round limit across restarts.

## Verification

- For [checkpoint recovery](../../docs/model-performance.md#recover-a-failed-checkpoint), use `bun run test:recovery` as the [pre-review check](../../CONTRIBUTING.md#check-a-change).
- For evidence or budget changes, run `bun test ./tests/runtime/workers/delivery.test.ts ./tests/runtime/workflow/paseo.test.ts`.
