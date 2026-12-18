# Develop Coffee Bean automation

Work in a separate checkout when a listener is running. Run from this folder:

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run build
bun test
bun run check:bundles
bun run parity
bun run bench
```

- Lint one file with `bun run lint src/lark/bridge.ts`. Check its formatting with `bun run format src/lark/bridge.ts`, and add `--write` to apply it.
- For changes to checkpoint recovery, run `bun run test:recovery` before the first review. It selects the Paseo and Herdr tests marked `recovery case`. Reuse a full run on the same candidate if it already covered them.
- Run `bun run test:plugins` while editing the shared queue or plugin flow. It exercises authorization, retries, and recovery with local fixtures and runs directly from source. Run the full build, suite, bundle, and parity checks above when verifying a release, and follow the [release guide](../../CONTRIBUTING.md#preview-a-release) for the clean-install check.
- Tests simulate Lark, GitHub and Paseo with temporary files. They need no credentials.
- Start with [intake](src/lark/intake.ts) for conversation changes, the [delivery queue](src/plugins/delivery-queue.ts) for retries or PR notifications, and the [Paseo worker](src/lark/paseo-delivery.ts) for starting or resuming a run.
- Edit the TypeScript and run `bun run build` to generate the Node entry points. Parity runs those bundles with Node and removes Bun from the child PATH.
- For shared workflow changes, run `node --test tests/*.test.mjs` from the repo root. Its setup tests restrict PATH, so build the runtime first with `sh automation/coffee-bean/scripts/build-runtime.sh`. Otherwise they fail with "Building Coffee Bean from source requires Bun or Node.js with npm".
