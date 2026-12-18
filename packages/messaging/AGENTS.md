# Shared messaging and dispatch

## Ownership

The [shared flow](src/flow.ts) handles chat confirmations and ticket handoffs. The [delivery queue](src/delivery-queue.ts) owns retries and PR notices. The [Paseo worker](src/paseo-delivery.ts) starts or resumes a run. Keep SDK-specific event handling in the transport plugins.

## Local rules

- For a queued plugin start without a run ID, use the original verifier to recheck the confirmed ticket, linked issue and applicable ready policy. Once a run ID exists, resume that run.
- Keep claims and receipts across restarts. Reconcile an uncertain ticket write by its marker. Leave a reply with an unknown outcome pending. See [recovery rules](../../docs/plugins.md#recovery).

## Verification

- For starts and retries, run `bun test ./tests/runtime/lark/delivery-queue.test.ts ./tests/runtime/plugins/flow.test.ts`.
- For duplicate writes or notices, run `bun test ./tests/runtime/plugins/claims.test.ts ./tests/runtime/plugins/outbound.test.ts`.
