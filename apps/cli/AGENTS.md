# Develop Caffeine automation

Work in a separate checkout when a listener is running. Run from the repository root.

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run build
bun run test:runtime
bun run check:bundles
bun run parity
bun run bench
```

- Lint one file with `bun run lint plugins/lark/src/bridge.ts`. Check its formatting with `bun run format plugins/lark/src/bridge.ts`, and add `--write` to apply it.
- For changes to checkpoint recovery, run `bun run test:recovery` before the first review. It selects the Paseo and Herdr tests marked `recovery case`. Reuse a full run on the same candidate if it already covered them.
- Tests simulate Lark, GitHub and Paseo with temporary files. They need no credentials.
- Start with [intake](../../plugins/lark/src/intake.ts) for conversation changes, the [delivery queue](../../packages/messaging/src/delivery-queue.ts) for retries or PR notifications, and the [Paseo worker](../../packages/messaging/src/paseo-delivery.ts) for starting or resuming a run.
- Edit the TypeScript and run `bun run build` to generate the Node entry points. Parity runs those bundles with Node and removes Bun from the child PATH.
- For shared workflow changes, run `node --test tests/*.test.mjs` from the repo root. Its setup tests restrict PATH, so build the runtime first with `sh scripts/build-runtime.sh`. Otherwise they fail with "Building Caffeine from source requires Bun or Node.js with npm".
