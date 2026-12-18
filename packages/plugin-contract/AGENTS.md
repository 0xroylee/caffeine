# First-party plugin contracts

## Ownership

[Capability types](src/index.ts) define what an integration provides. Each [public binding](../../docs/plugin-contract.md#public-bindings) owns its manifest and implementation. Runtime selection and publication authorization stay with their callers.

## Local rules

- Preserve literal capability lists with `as const satisfies PluginManifest`. Check the implementation with `Plugin<typeof manifest>` so missing and undeclared capabilities fail type checking.
- Keep the integration release version separate from the [contract API version](../../docs/plugin-contract.md#manifest-and-compatibility). Breaking changes require a new API version.
- Keep concrete SDKs in the integrations. A manifest declaration grants no permission to publish.

## Verification

- Run `bun run typecheck` for production bindings and [invalid declaration cases](../../tests/runtime/plugin-contract.types.ts).
- Run `bun test ./tests/runtime/plugin-contract.test.ts ./tests/runtime/import-boundaries.test.ts` for manifest conformance and binding ownership.
