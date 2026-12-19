// Compile-only checks using the actual GitHub and reporting declarations.
import type * as larkViews from "@caffeine/lark/views";
import type { githubPublicationManifest } from "@caffeine/publication/open-reviewed-pr";
import { githubManifest, type createGithubPlugin } from "@caffeine/messaging/github";
import type { ScopedBoardViews } from "@caffeine/reporting/board-view";
import type { reportingPlugin } from "@caffeine/reporting/plugin";
import type {
  AuthorizedPublicationTarget,
  Plugin,
  PluginManifest,
} from "@caffeine/plugin-contract";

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
  const _missingVerification: Plugin<typeof githubPublicationManifest> = {
    manifest: { id: "github-publication", version: "1.0.0", apiVersion: 1, capabilities: ["publication"] },
    // @ts-expect-error Publication bindings must implement receipt verification.
    implementations: { publication: { publish: publication.publish } },
  };
  // @ts-expect-error Pin fields by themselves do not confer publication authorization.
  publication.publish({ repo, base, headRepo, head, sha, tree });
}

// Validate the fixed optional module against the loader's contract at compile time.
export function checkLarkViews(views: typeof larkViews): ScopedBoardViews {
  return views;
}
