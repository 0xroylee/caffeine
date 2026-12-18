# Worker runtime adapters

## Ownership

Paseo, Herdr and Orca implement the [core job interface](../core/src/jobs/runtime.ts). [Delivery](../delivery/src/jobs.ts) selects the pinned adapter. [Local Pi adapters](../../docs/runtime-adapter-plan.md#local-pi-adapters) share native session and receipt checks in the [Pi harness](src/pi-harness.ts).

## Local rules

- On resume, verify the original worker binding before accepting a reply. For Pi, match the saved session and the exact turn’s input and output. Reject duplicate or interrupted turns.
- Keep Paseo receipt verification tied to its managed timeline. Preserve turn boundaries even when a worker makes many tool calls.
- For Orca, verify the requested thinking level before submission. Report a mismatch as a refusal so discovery cannot retry it as a missing connection.

## Verification

- For receipt changes, run `bun test ./tests/runtime/workers/pi-harness.test.ts ./tests/runtime/workers/paseo-runtime.test.ts`.
- For host selection or identity, run `bun test ./tests/runtime/workers/runtime-selection.test.ts ./tests/runtime/workers/orca-runtime.test.ts ./tests/runtime/workers/orca-identity.test.ts`.
