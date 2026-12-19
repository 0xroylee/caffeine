import type { latestProgress } from "@caffeine/core/checkpoints";
import type { Sample } from "@caffeine/core/performance/store";
import type { RuntimeAdapter } from "@caffeine/core/jobs/runtime";
import type { ChatTransport, TicketTracker } from "./integration-types.ts";

export interface ReportingCapability {
  readonly readProgress: (
    run: string,
  ) => Readonly<NonNullable<ReturnType<typeof latestProgress>>> | undefined;
  readonly readSamples: () => readonly Readonly<Sample>[];
}

declare const authorization: unique symbol;

/** Caffeine supplies this only after its existing authorization and evidence gates. */
export type AuthorizedPublicationTarget = {
  readonly [authorization]: true;
  readonly repo: string;
  readonly base: string;
  readonly headRepo: string;
  readonly head: string;
  readonly sha: string;
  readonly tree: string;
};

export type PublicationReceipt = { readonly prUrl: string };

export type PublicationVerificationTarget =
  | Pick<AuthorizedPublicationTarget, "repo">
  | Omit<AuthorizedPublicationTarget, typeof authorization>;

export type PublicationVerification =
  | { status: "verified" }
  | { status: "blocked"; reason: string; repairable?: true };

export interface PublicationCapability {
  readonly publish: (target: AuthorizedPublicationTarget) => Promise<PublicationReceipt>;
  readonly verify: (
    target: PublicationVerificationTarget,
    receipt: PublicationReceipt,
    context: { baseline?: string | undefined },
  ) => Promise<PublicationVerification>;
}

export interface PluginCapabilities {
  readonly runtime: RuntimeAdapter;
  readonly messaging: ChatTransport;
  readonly tracker: TicketTracker;
  readonly reporting: ReportingCapability;
  readonly publication: PublicationCapability;
}

export type Capability = keyof PluginCapabilities;
type CapabilityList = readonly [Capability, ...Capability[]];

export interface PluginManifest {
  readonly id: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly capabilities: CapabilityList;
}

export type Plugin<Manifest extends PluginManifest> = {
  readonly manifest: Manifest;
  readonly implementations: Pick<PluginCapabilities, Manifest["capabilities"][number]> & {
    readonly [Name in Exclude<Capability, Manifest["capabilities"][number]>]?: never;
  };
};
