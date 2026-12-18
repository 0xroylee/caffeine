// Compile-only checks using the actual GitHub and reporting declarations.
import type * as larkViews from "../../plugins/lark/src/views.ts";
import type { githubPublicationManifest } from "../../packages/publication/src/open-reviewed-pr.ts";
import { githubManifest, type createGithubPlugin } from "../../packages/messaging/src/github.ts";
import type { ScopedBoardViews } from "../../packages/reporting/src/board-view.ts";
import type { reportingPlugin } from "../../packages/reporting/src/plugin.ts";
import type {
  AuthorizedPublicationTarget,
  Plugin,
  PluginManifest,
} from "../../packages/plugin-contract/src/index.ts";

export function invalidDeclarations(
  github: ReturnType<typeof createGithubPlugin>,
  publication: Plugin<typeof githubPublicationManifest>["implementations"]["publication"],
  reporting: typeof reportingPlugin.implementations.reporting,
  target: AuthorizedPublicationTarget,
) {
  // @ts-expect-error Every declared capability requires an implementation.
  const _missing: Plugin<typeof githubManifest> = { manifest: githubManifest, implementations: {} };
  const undeclared = { ...github.implementations, reporting };
  // @ts-expect-error Known but undeclared capabilities are forbidden even on a named object.
  const _extra: Plugin<typeof githubManifest> = { manifest: githubManifest, implementations: undeclared };
  const _wrong: Plugin<typeof githubManifest> = {
    manifest: githubManifest,
    // @ts-expect-error The tracker capability requires ticket operations.
    implementations: { tracker: publication },
  };
  // @ts-expect-error v1 requires a nonempty capability list.
  const _empty = { ...githubManifest, capabilities: [] } as const satisfies PluginManifest;
  // @ts-expect-error v1 only accepts known capability names.
  const _unknown = { ...githubManifest, capabilities: ["scheduler"] } as const satisfies PluginManifest;
  // @ts-expect-error A different API version needs a different contract.
  const _incompatible = { ...githubManifest, apiVersion: 2 } as const satisfies PluginManifest;

  // @ts-expect-error The manifest's capability list is readonly.
  githubManifest.capabilities.push("tracker");
  // @ts-expect-error Report callers cannot append to the sample projection.
  reporting.readSamples().push();
  for (const sample of reporting.readSamples()) {
    // @ts-expect-error Report callers cannot update a sample.
    sample.status = "passed";
  }
  const checkpoint = reporting.readProgress("/run")?.data.units[0]?.checkpoints[0];
  if (checkpoint) {
    // @ts-expect-error Report callers cannot change a saved checkpoint.
    checkpoint.state = "passed";
  }
  // @ts-expect-error Callers cannot redirect a pinned target.
  target.head = "another-branch";
  const { repo, base, headRepo, head, sha, tree } = target;
  // @ts-expect-error Pin fields by themselves do not confer publication authorization.
  publication.publish({ repo, base, headRepo, head, sha, tree });
}

// Validate the fixed optional module against the loader's contract at compile time.
export function checkLarkViews(views: typeof larkViews): ScopedBoardViews {
  return views;
}
