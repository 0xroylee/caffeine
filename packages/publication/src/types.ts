import type { GateInput } from "@caffeine/core/intake-task/checkpoint-review";
import { errorMessage } from "@caffeine/core/shared/error-message";
import { Data } from "effect";

export type PublicationInput = GateInput & {
  required?: (NonNullable<GateInput["required"]> & { publication?: unknown; local?: unknown }) | undefined;
  repo: string;
  base: string;
  headRepo?: string | undefined;
  head: string;
  sha: string;
  title: string;
  body: string;
  draft?: boolean | undefined;
  reviewBytes?: Uint8Array | undefined;
  validateEvidence?: (() => void) | undefined;
};
export class PublicationError extends Data.TaggedError("PublicationError")<{
  message: string;
  cause: unknown;
}> {}
export class PublicationPending extends Data.TaggedError("PublicationPending")<{
  message: string;
  cause: unknown;
}> {}
export class HeadMismatch extends Data.TaggedError("HeadMismatch")<{
  message: string;
  cause: unknown;
}> {}
export class NeedsChanges extends Data.TaggedError("NeedsChanges")<{
  message: string;
  cause: unknown;
}> {}
export class InsufficientEvidence extends Data.TaggedError("InsufficientEvidence")<{
  message: string;
  cause: unknown;
}> {}
export const failure = (cause: unknown) =>
  new PublicationError({ message: errorMessage(cause), cause });
export const pending = (message: string) => new PublicationPending({ message, cause: new Error(message) });


export type Api = (endpoint: string, payload?: Record<string, string | boolean>) => any;
export type PublicationState = { stateDir?: string; reviewStateDir?: string };
export type PublicationContent = Pick<PublicationInput, "review" | "reviewBytes" | "title" | "body" | "draft"> & {
  baseline?: string | undefined;
};
