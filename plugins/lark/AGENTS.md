# Lark listener

## Ownership

Start with [intake](src/intake.ts) for conversation changes and the [bridge](src/bridge.ts) for incoming events, cards and replies. [Shared messaging](../../packages/messaging/AGENTS.md) owns the delivery queue and Paseo worker.

## Local rules

- Keep the default [Lark interview](../../runtime/lark/README.md#configure-the-intake-interview) distinct from the [shared text flow](../../docs/plugins.md#lark-with-linear). Route each thread through the configured flow once.
- Serialize edits and card actions by thread. A revised brief needs fresh confirmation from the original requester. Preserve pending sends when the reply receipt is missing.
- For combined issue creation and delivery, enqueue only after the issue link has a confirmed send receipt.

## Verification

- For intake and reply handling, run `bun test ./tests/runtime/lark/intake.test.ts ./tests/runtime/lark/bridge.test.ts`.
- For shared tracker handoffs, run `bun test ./tests/runtime/lark/plugin-linear.test.ts`. For SDK changes, run `bun test ./tests/runtime/lark/ingress.test.ts ./tests/runtime/lark/dependency-parity.test.ts`.
