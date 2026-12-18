import { Effect } from "effect";
import { resolve } from "node:path";
import { matchesGitHubRepo } from "@caffeine/core/shared/github-repo";
import { exec } from "@caffeine/core/shared/process";

const mapPath = "docs/feature-map.md";
const featureId = /^[a-z0-9][a-z0-9._-]*$/;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

function literalPattern(term: string) {
  const escaped = normalize(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9_.-])${escaped}(?![a-z0-9_]|[.-][a-z0-9])`, "u");
}

export function loadIntakeFeatureMap(value: unknown, directory: string, repo?: string) {
  return Effect.gen(function* () {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("featureMap must be an object.");
    const { checkout, revision, aliases = {}, ...unknown } = value as Record<string, unknown>;
    if (Object.keys(unknown).length || typeof checkout !== "string" || !checkout.trim() ||
        typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision) ||
        !aliases || typeof aliases !== "object" || Array.isArray(aliases)) {
      throw new Error("featureMap requires checkout, a full commit SHA, and optional aliases.");
    }
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo))
      throw new Error("Set CAFFEINE_GITHUB_REPO before enabling featureMap.");

    const aliasEntries = Object.entries(aliases);
    for (const [id, terms] of aliasEntries) {
      if (!featureId.test(id) || !Array.isArray(terms) ||
          !terms.every((term) => typeof term === "string" && normalize(term))) {
        throw new Error("featureMap aliases must map feature IDs to lists of nonempty phrases.");
      }
    }
    const git = (...args: string[]) =>
      exec("git", ["-C", resolve(directory, checkout), ...args], {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
        },
        timeout: 5000,
        maxBuffer: 256 * 1024,
      });
    const origin = yield* git("remote", "get-url", "origin");
    if (!matchesGitHubRepo(origin.trim(), repo))
      throw new Error("featureMap checkout origin must match CAFFEINE_GITHUB_REPO.");
    const map = yield* Effect.gen(function* () {
      const commit = yield* git("cat-file", "-t", revision);
      if (commit.trim() !== "commit") return undefined;
      const entry = yield* git("ls-tree", revision, "--", mapPath);
      if (!/^100(?:644|755) blob [0-9a-f]+\t/.test(entry)) return undefined;
      return yield* git("show", `${revision}:${mapPath}`);
    }).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (!map) {
      console.warn("Lark intake featureMap unavailable at its pinned commit. Continuing without map evidence.");
      return undefined;
    }

    const rows = new Map<string, { row: string; terms: RegExp[] }>();
    let inFeatureTable = false;
    for (const sourceLine of map.split(/\r?\n/u)) {
      const row = sourceLine.trim();
      if (/^\|\s*ID\s*\|\s*Actor and action\s*\|\s*Observable result\s*\|/i.test(row)) {
        inFeatureTable = true;
        continue;
      }
      if (!row.startsWith("|")) inFeatureTable = false;
      if (!inFeatureTable) continue;
      const id = /^\|\s*`?([a-z0-9][a-z0-9._-]*)`?\s*\|/.exec(row)?.[1];
      if (!id || row.length > 2000) continue;
      if (rows.has(id)) throw new Error(`Duplicate feature map ID: ${id}`);
      rows.set(id, { row, terms: [literalPattern(id)] });
    }
    for (const [id, terms] of aliasEntries) {
      const row = rows.get(id);
      if (!row) throw new Error(`featureMap alias refers to an unknown or oversized row: ${id}`);
      row.terms.push(...terms.map(literalPattern));
    }
    return (messages: string[]) => {
      const requests = messages.map(normalize);
      const matched = [...rows.values()].filter(({ terms }) =>
        terms.some((term) => requests.some((request) => term.test(request))),
      );
      if (!matched.length || matched.length > 3) return undefined;
      return { repo, revision, path: mapPath, rows: matched.map(({ row }) => row) };
    };
  });
}
