# Board and performance reports

## Ownership

The [reporting binding](src/plugin.ts) exposes read-only progress and sample readers. The [performance command](src/performance-main.ts) owns explicit trial imports. Keep route selection and Upgrade decisions in core.

## Local rules

- Use the [sample reader](src/report.ts) directly in the performance command. Importing the entire binding pulls checkpoint code into the [size-limited bundle](../../docs/bug-faq.md#why-did-the-performance-cli-bundle-grow-to-197-kb).
- Keep terminal display dependencies optional and local to reporting. The board must work in a core-only build with messaging and listeners removed.
- Validate the [entire trial batch](../../docs/model-performance.md#import-a-matched-trial) before writing samples. Reimporting identical evidence must leave one copy.

## Verification

- For board or report changes, run `bun test ./tests/runtime/lark/board-layout.test.ts ./tests/runtime/performance/report.test.ts ./tests/runtime/performance/cli.test.ts`.
- For imports, run `bun test ./tests/runtime/core-only.test.ts` and `bun run build && bun run check:bundles` to check isolation and the 24 KiB performance CLI limit, including shared chunks.
