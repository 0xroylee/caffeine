# CLI commands

## Ownership

Trace a command from the [launcher](../../scripts/caffeine) to its TypeScript entry in the [build script](../../scripts/build.ts). Parse arguments and format output here. Keep workflow decisions in core and delivery, and PR creation in publication.

## Local rules

- Preserve stdout, stderr and exit status for both successful and invalid invocations. Check the [CLI reference](../../docs/cli-reference.md) when changing flags or JSON output.
- Some commands ship inside the intake skill. The build compiles the [route command](src/routes-main.ts) to `skills/intake-task/scripts/routes.mjs`. Rebuild before testing the installed path.

## Verification

- For route flags, run `bun run build` then `bun test ./tests/runtime/route-cli.test.ts`.
- For command compatibility, run `bun run parity`. For changes to which commands ship, run `bun test ./tests/runtime/build-profiles.test.ts`.
