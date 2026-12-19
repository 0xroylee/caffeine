# Child-process failure coverage

The bench harvest parity scenario uses a read-only fake GitHub executable and compares both command output and generated task bytes between Bun and Node.

The [timeout fixture](../fixtures/short-timeout.mjs) records the production deadline and lets Node or Bun terminate a real child after 500 ms. The fixture fails if the expected deadline is absent or changes. This covers dispatch (30 s), publication, delivery and tracking (60 s), and skill selection (10 s). Baseline recording uses the original deadlines.

The CLI cells name baseline-recorded scenarios. Library cells name cases in the indicated test.
`N/A — masked` means Pi returns the same refusal; `G:nonzero` verifies that refusal and state.

| Site | Silent | Stderr NL | Stderr no NL | stdout cap | stderr cap | Missing | Signal | Timeout |
|---|---|---|---|---|---|---|---|---|
| Dispatch Paseo | D:s | D:n | D:u | D:o | D:e | D:m | D:k | D:t |
| Publisher gh | P:s | P:n | P:u | P:o | P:e | P:m | P:k | P:t |
| Repo-config Git | R:s | R:n | R:u | R:o | R:e | R:m | R:k | N/A — no timeout |
| Scope Git | S:s | S:n | S:u | S:o | S:e | S:m | S:k | N/A — no timeout |
| Grill selector | N/A — reports stderr | G:n | G:u | G:o | G:e | G:m | G:k | G:t |
|Pi|G:nonzero|N/A — masked|N/A — masked|N/A — masked|N/A — masked|G:missing|N/A — masked|G:timeout|
| Tracker gh | L:T/s | L:T/n | L:T/u | L:T/o | L:T/e | L:T/m | L:T/k | L:T/t |
| Delivery | L:D/s | L:D/n | L:D/u | L:D/o | L:D/e | L:D/m | L:D/k | L:D/t |

Scenario names use the prefixes below. `s`, `n`, `u`, `o`, `e`, `m`, `k`, and `t` map in
column order, except where the suffixes are listed explicitly.

- `D`: `dispatch-`; `silent-failure`, `stderr-failure`, `stderr-no-newline-failure`,
  `enobufs-stdout`, `enobufs-stderr`, `missing-binary`, `signal-failure`, `timeout`.
- `P`: `publish-`; `silent-failure`, `stderr-failure`, `stderr-no-newline-failure`,
  `enobufs`, `stderr-enobufs`, `missing-gh`, `signal-failure`, `timeout`.
- `R`: `repo-config-`; `silent-failure`, `stderr-failure`, `stderr-no-newline-failure`,
  `stdout-enobufs`, `stderr-enobufs`, `missing-git`, `signal-failure`.
- `S`: `scope-checkout-`; `nonzero`, `stderr-failure`, `stderr-no-newline-failure`,
  `stdout-enobufs`, `stderr-enobufs`, `missing-git`, `signal-failure`.
  The stderr-with-newline scenario is `scope-checkout-stderr-failure`.
- `G`: the named case in `test/lark/grill-failure-parity.test.ts`; selector suffixes for
  `n`, `u`, `o`, `e`, `m`, `k`, `t` are `selector`, `selector-stderr-no-newline`,
  `selector-buffer`, `selector-stderr-buffer`, `selector-missing`, `selector-signal`,
  `selector-timeout`. The missing case injects a missing absolute executable.
- `L`: cases in `test/lark/process-parity.test.ts`. `T` is tracker; `D` is delivery for all
  three of Paseo, Git and gh. Suffixes are `silent`, `newline`, `stderr`, `stdout`,
  `stderrOverflow`, `missing`, `signal`, `timeout`, respectively. Both Node and Bun run them.

Repo settings scenarios use `factory.yaml` and worker frontmatter. They cover the legacy `config.json` hard stop, validation, pin reuse, conflicts, and copied task schemas.

Portable Blueprint settings are additive. Golden inputs without named routes, a linked runtime, a publication setting or a PR handoff keep their original bytes. The [host publication tests](../workers/host-publication.test.ts) exercise the new receipts with a bare fixture remote. The [queue tests](../lark/delivery-queue.test.ts) exercise host selection and saved-run rechecks.
