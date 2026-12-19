import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import type { AuthorizedPublicationTarget, Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { hostPath } from "@caffeine/core/shared/paths";
import { createTextOnce } from "@caffeine/core/shared/files";
import { isGitOid } from "@caffeine/core/intake-task/checkpoint-review";
import { failure, HeadMismatch, pending, type PublicationContent, type PublicationState } from "./types.ts";

export const filePublicationManifest = {
  id: "file-publication",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["publication"],
} as const satisfies PluginManifest;

const origin = "https://publication.test.invalid";
type TestRecord = Pick<AuthorizedPublicationTarget, "repo" | "headRepo" | "base" | "head" | "sha" | "tree"> & { baseline: string; draft: boolean };
const key = ({ repo, base, headRepo, head }: Pick<AuthorizedPublicationTarget, "repo" | "base" | "headRepo" | "head">) =>
  createHash("sha256").update(JSON.stringify([repo.toLowerCase(), base, headRepo.toLowerCase(), head])).digest("hex");

function readRecord(file: string, id: string): TestRecord | undefined {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile()) throw new Error("Expected a regular file.");
  const record: TestRecord = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file)));
  if (!record || !isGitOid(record.sha) || !isGitOid(record.tree) || !isGitOid(record.baseline) ||
      typeof record.draft !== "boolean" || key(record) !== id)
    throw new Error("Invalid publication record.");
  return record;
}

/** Local test adapter. The URL identifies a durable file and is never fetched. */
export function filePublisher({ stateDir }: PublicationState, content: PublicationContent) {
  const recordPath = (id: string) =>
    join(stateDir ?? hostPath(join(homedir(), ".local", "state"), "pr-publication"), "test-file-publication", id + ".json");
  const publishEffect = (target: AuthorizedPublicationTarget) => Effect.gen(function* () {
    const id = key(target);
    const file = yield* Effect.try({
      try: () => recordPath(id),
      catch: error => pending(`Test publication is pending. ${(error as Error).message}`),
    });
    const dir = dirname(file);
    const lookup = Effect.try({
      try: () => readRecord(file, id),
      catch: error => pending(`Test publication is pending. Repair record ${file}: ${(error as Error).message}`),
    });
    let record = yield* lookup;
    if (!record) {
      yield* Effect.try({ try: () => mkdirSync(dir, { mode: 0o700, recursive: true }), catch: failure });
      // The atomic record is both the test write and the receipt. There is no remote effect to claim separately.
      const result = yield* createTextOnce(file, JSON.stringify({ ...target, baseline: content.baseline, draft: content.draft === true }) + "\n")
        .pipe(Effect.result);
      record = yield* lookup;
      if (!record && result._tag === "Failure")
        return yield* Effect.fail(pending(`Test publication is pending: ${file}. ${result.failure.message}`));
    }
    if (!record || record.sha !== target.sha || record.tree !== target.tree || record.baseline !== content.baseline) {
      const message = "The published head differs from the reviewed candidate. Reconcile before opening a PR.";
      return yield* Effect.fail(new HeadMismatch({ message, cause: new Error(message) }));
    }
    return origin + "/" + target.repo.toLowerCase() + "/pull/" + id;
  });
  return {
    manifest: filePublicationManifest,
    implementations: { publication: {
      async publish(target) { return { prUrl: await Effect.runPromise(publishEffect(target)) }; },
      async verify(target, { prUrl }, { baseline }) {
        const id = prUrl.split("/").at(-1)!;
        if (!/^[a-f0-9]{64}$/.test(id) || prUrl !== origin + "/" + target.repo.toLowerCase() + "/pull/" + id)
          return { status: "blocked", reason: "Pull request URL is outside the configured repository." };
        if ("sha" in target && key(target) !== id)
          return { status: "blocked", reason: "Published PR does not match the reviewed branch and tree." };
        let file: string | undefined;
        try {
          file = recordPath(id);
          const record = readRecord(file, id);
          // lstat on a receipt returns absent for both a missing file and a missing parent.
          if (!record) statSync(dirname(file));
          if (!record || record.repo.toLowerCase() !== target.repo.toLowerCase() || record.draft ||
              ("sha" in target && (record.sha !== target.sha || record.tree !== target.tree ||
                record.baseline !== baseline)))
            return { status: "blocked", reason: "Published PR does not match the reviewed branch and tree." };
          return { status: "verified" };
        } catch (error) {
          const cause = error as NodeJS.ErrnoException;
          const path = file ?? cause.path ?? stateDir ?? id;
          if (file || cause.code === "EACCES" || cause.code === "EPERM" || cause.code === "ENOENT")
            return { status: "blocked", repairable: true, reason: `Test publication needs repair at ${path}: ${cause.message}` };
          return { status: "blocked", reason: cause.message };
        }
      },
    } },
    publishEffect,
  } satisfies Plugin<typeof filePublicationManifest> & { publishEffect: typeof publishEffect };
}
