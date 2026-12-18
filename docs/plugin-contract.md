# Caffeine Plugin Contract v1

The [TypeScript contract](../packages/plugin-contract/src/index.ts) defines how first-party integrations provide runtime, messaging, tracker, reporting and publication capabilities. Caffeine owns Blueprint, Benchmark and Upgrade, including the confirmed brief, routing and compatibility checks, run state, review evidence, approval and recovery. Existing tools carry out the operations at those boundaries. [Ownership boundaries](architecture.md#what-caffeine-doesnt-build)

## Manifest and compatibility

Declare an integration's stable `id`, its own `version`, `apiVersion: 1`, and a readonly, nonempty list of capabilities. Preserve the literal list with `as const satisfies PluginManifest`. Use `Plugin<typeof manifest>` to check that every declared capability has its implementation and every omitted capability is absent.

```ts
import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { paseoRuntime } from "@caffeine/runtimes/paseo-runtime";

const manifest = {
  id: "paseo",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["runtime"],
} as const satisfies PluginManifest;

const paseo = {
  manifest,
  implementations: { runtime: paseoRuntime },
} satisfies Plugin<typeof manifest>;
```

`version` describes the integration release. `apiVersion` identifies the shape against which its source is checked. A breaking contract change needs a new API version. In v1, a capability describes an interface. The existing [runtime compatibility checks](runtime-adapter-plan.md#check-runtime-compatibility) still decide which runtime can perform a requested operation.

## Public bindings

| Capability | Public binding and consumers |
| --- | --- |
| `runtime` | [Paseo](../packages/runtimes/src/paseo-runtime.ts), [Herdr](../packages/runtimes/src/herdr-runtime.ts) and [Orca](../packages/runtimes/src/orca-runtime.ts) each export a typed plugin to the job selector and implement [`RuntimeAdapter`](../packages/core/src/jobs/runtime.ts). The interface covers launching, finding and observing worker jobs, submitting prompts and reading receipts. Herdr and Orca extend it with [local Pi delivery constraints](runtime-adapter-plan.md#local-pi-adapters). |
| `messaging` | [Slack](../plugins/slack/src/slack.ts) exports `createSlackPlugin` for its [durable transport](../packages/messaging/src/outbound.ts) for the shared flow. [Lark](../plugins/lark/src/bridge.ts) exports `createLarkPlugin` for its status sender. Both implement `ChatTransport`, which sends a reply for a thread and event and returns a receipt. The listeners handle incoming messages, SDKs and channel-specific state. |
| `tracker` | [GitHub Issues](../packages/messaging/src/github.ts) and [Linear](../packages/messaging/src/linear.ts) export `createGithubPlugin` and `createLinearPlugin` for the tracker selector for finding, creating and reading tickets. Optional link methods cover a Linear ticket's GitHub handoff. Ticket access and pull request publication are distinct capabilities. |
| `reporting` | The [board](../packages/reporting/src/board-main.ts) uses `reportingPlugin` from the [reporting binding](../packages/reporting/src/plugin.ts) with both read-only operations. Single-purpose commands import the same typed readers directly. Lark views need only [progress](../packages/reporting/src/board-view.ts), and the performance CLI needs only [samples](../packages/reporting/src/report.ts). Checkpoint writes, sample recording, imports and upgrade decisions stay with their current callers. |
| `publication` | The GitHub publication binding receives a target whose repositories, base and head refs, commit SHA and reviewed tree are pinned. A successful GitHub publication returns a receipt with the verified PR URL. The [guarded publication command](../apps/cli/src/open-reviewed-pr-main.ts) calls `openReviewedPrEffect` at the [gate that owns the binding](../packages/publication/src/open-reviewed-pr.ts). |

## Publication and activation

[Checkpoint review](../packages/core/src/intake-task/checkpoint-review.ts) evaluates the candidate tree, reviews and required check receipts in `checkEvidence`. For PR delivery, `checkAcceptance` also checks runtime and target compatibility. Both functions run without GitHub access.

The publication gate validates the pinned target and applies `checkAcceptance` before it supplies the target to the GitHub publication binding. The opaque mark is a compile-time constraint. The existing gate determines authorization, and the adapter verifies the remote head before it looks up or creates a PR. An uncertain create uses the same reconciliation path, and a verified PR returns its URL and saves the review report. The command's check-only path evaluates acceptance without entering publication. [Authorization rules](../skills/deliver-task/references/safety-boundaries.md#1-authorization)

Each linked binding file owns its plugin's typed manifest and capability implementation. Selectors and integration callers use those files. Fixed CLI entries and single-purpose readers keep their narrow imports.

The [source boundary test](../tests/runtime/import-boundaries.test.ts) runs in required CI. It rejects value and type references from core to reporting, Lark and messaging sources or their optional dependencies. Reporting and shared messaging can build independently of one another. Lark uses the shared messaging modules and selected reporting readers. Scoped CLI commands load the fixed [Lark views entry](../plugins/lark/src/views.ts) through the [loader](../packages/core/src/shared/lark-views.ts). The loader checks the installed runtime manifest, and TypeScript checks the views against the job and board contracts.

From the repository root, run `bun run typecheck` to check production bindings and [rejected declarations](../tests/runtime/plugin-contract.types.ts). The [conformance test](../tests/runtime/plugin-contract.test.ts) checks the production manifests and bindings. The [publication tests](../tests/runtime/open-reviewed-pr.test.ts) exercise the guarded operation with a fake GitHub API. The [source isolation tests](../tests/runtime/core-only.test.ts) build minimal and core-only checkouts with the omitted sources removed.
