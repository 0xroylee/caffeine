# Reviewed PR publication

## Ownership

The [publication gate](src/open-reviewed-pr.ts) authorizes a pinned target and verifies the GitHub result. [Core](../core/src/intake-task/checkpoint-review.ts) checks review and check receipts. The [CLI](../../apps/cli/src/open-reviewed-pr-main.ts) also exposes a check-only path.

## Local rules

- Run acceptance against the reviewed tree before contacting GitHub. Keep check-only evaluation offline. Only the gate may construct the [authorized target](../../docs/plugin-contract.md#publication-and-activation).
- Verify the remote head commit and tree before looking up or creating a PR. Match both repositories and branches for forks.
- After a lost create response, keep the claim and reconcile. A failed lookup, closed PR or moved head cannot justify a second create or a success receipt.

## Verification

Run `bun test ./tests/runtime/open-reviewed-pr.test.ts` against the fake GitHub API. For changes to acceptance evidence, also run `bun test ./tests/runtime/checkpoint-review.test.ts`.
