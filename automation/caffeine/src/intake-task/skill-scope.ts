import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { join } from "node:path";
import { intakeSkillDir } from "./resources.ts";
import { exec } from "../shared/process.ts";
import { Data, Effect } from "effect";

type Group = {
  installed?: boolean;
  repository?: string;
  revision?: string;
  files: Record<string, string>;
};
type Rule = { roles: string[]; when: string; aliasFor?: string };
type Policy = {
  sources: Record<string, Group>;
  defaults: Record<string, string[]>;
  onDemand: Record<string, Rule>;
};
type Item = {
  name: string;
  source: string;
  file: string;
  defaults: string[];
  onDemand: Rule | null;
  installedPath?: string;
  url?: string;
};

export const validSkillName = (name: unknown): name is string =>
  typeof name === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/u.test(name);

export const skillEntryPath = (name: string) => `${name}/SKILL.md`;

function buildCatalog(policy: Policy) {
  const catalog = new Map<string, Item>();
  for (const [source, group] of Object.entries(policy.sources)) {
    if (group.repository && !/^[a-f0-9]{40}$/.test(group.revision ?? "")) {
      throw new Error(`Pin upstream ${source} to a full Git commit.`);
    }
    for (const [name, file] of Object.entries(group.files)) {
      if (!validSkillName(name)) throw new Error(`Invalid skill name: ${name}`);
      if (!/^(?:[\w-]+\/)*[\w-]+\.md$/.test(file)) {
        throw new Error(`Expected a repository-relative Markdown path: ${file}`);
      }
      if (catalog.has(name)) throw new Error(`Duplicate skill source: ${name}`);
      const item: Item = {
        name,
        source,
        file,
        defaults: Object.keys(policy.defaults).filter((role) =>
          policy.defaults[role]!.includes(name),
        ),
        onDemand: policy.onDemand[name] ?? null,
      };
      if (group.installed) item.installedPath = skillEntryPath(name);
      if (group.repository)
        item.url = `https://github.com/${group.repository}/blob/${group.revision}/${file}`;
      catalog.set(name, item);
    }
  }
  return catalog;
}

function select(
  args: string[],
  parseArgs: typeof import("node:util").parseArgs,
  policy: Policy,
  catalog: Map<string, Item>,
) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      need: { type: "string", multiple: true, default: [] },
      loaded: { type: "string", multiple: true, default: [] },
      from: { type: "string", multiple: true, default: [] },
      checkout: { type: "string", multiple: true, default: [] },
      remote: { type: "boolean", default: false },
      catalog: { type: "boolean", default: false },
    },
  });
  if (values.catalog) {
    if (args.length !== 1) throw new Error("Use --catalog on its own.");
    return { output: JSON.stringify([...catalog.values()], null, 2) };
  }
  if (positionals.length !== 1)
    throw new Error(
      "Usage: skill-scope.mjs --catalog | ROLE [--need SKILL] [--loaded SKILL] " +
        "[--from SKILL_ROOT] [--checkout SOURCE=DIRECTORY] [--remote]",
    );
  const role = positionals[0]!;
  if (!Object.hasOwn(policy.defaults, role)) {
    throw new Error(
      `Unknown role: ${role}. Choose one of ${Object.keys(policy.defaults).join(", ")}.`,
    );
  }
  const canonical = (name: string) => policy.onDemand[name]?.aliasFor ?? name;
  const selected = new Set(policy.defaults[role]!.map(canonical));
  for (const name of values.need) {
    if (!Object.hasOwn(policy.onDemand, name) || !policy.onDemand[name]!.roles.includes(role)) {
      throw new Error(`No on-demand rule for ${name} on ${role}.`);
    }
    selected.add(canonical(name));
  }
  for (const name of values.loaded) selected.delete(canonical(name));
  for (const name of selected) {
    if (!catalog.has(name)) throw new Error(`Missing source in allowlist: ${name}`);
  }
  const checkouts = new Map<string, string>();
  for (const value of values.checkout) {
    const separator = value.indexOf("=");
    const source = value.slice(0, separator);
    if (
      separator < 1 ||
      !value.slice(separator + 1) ||
      !Object.hasOwn(policy.sources, source) ||
      !policy.sources[source]!.revision ||
      checkouts.has(source)
    ) {
      throw new Error(`Expected one --checkout SOURCE=DIRECTORY for a listed upstream: ${value}`);
    }
    checkouts.set(source, resolve(value.slice(separator + 1)));
  }
  return { selected, checkouts, from: values.from, remote: values.remote };
}

export class ScopeError extends Data.TaggedError("ScopeError")<{
  message: string;
  cause: unknown;
}> {}
const failure = (cause: unknown) => new ScopeError({ message: (cause as Error).message, cause });

export function scopeProgram(args: string[], parseArgs: typeof import("node:util").parseArgs) {
  return Effect.gen(function* () {
    const policy = yield* Effect.try({
      try: () =>
        JSON.parse(
          readFileSync(join(intakeSkillDir(), "references/skill-policy.json"), "utf8"),
        ) as Policy,
      catch: failure,
    });
    const catalog = yield* Effect.try({ try: () => buildCatalog(policy), catch: failure });
    const selection = yield* Effect.try({
      try: () => select(args, parseArgs, policy, catalog),
      catch: failure,
    });
    if (selection.output !== undefined) return selection.output;
    const { selected, checkouts, from, remote } = selection;
    const result: unknown[] = [];
    for (const name of selected!) {
      if (!from!.length && !checkouts!.size && !remote) {
        result.push(name);
        continue;
      }
      const item = catalog.get(name)!;
      const group = policy.sources[item.source]!;
      const checkout = checkouts!.get(item.source);
      if (checkout) {
        // Read the pinned Git blob even when the checkout has edits or a different HEAD.
        const instructions = yield* exec(
          "git",
          [
            "--no-replace-objects",
            "-C",
            checkout,
            "cat-file",
            "blob",
            `${group.revision}:${item.file}`,
          ],
          {
            env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
            stdio: "default",
          },
        ).pipe(Effect.mapError((error) => failure(error.cause ?? error)));
        result.push({ name, path: item.url, instructions, checkout });
        continue;
      }
      let found = false;
      for (const root of item.installedPath ? from! : []) {
        const path = resolve(root, item.installedPath!);
        const contents = yield* Effect.try({
          try: () => readFileSync(path, "utf8"),
          catch: failure,
        }).pipe(
          Effect.match({
            onFailure: (error) => ({ ok: false as const, error }),
            onSuccess: (value) => ({ ok: true as const, value }),
          }),
        );
        if (contents.ok) {
          result.push({ name, path, instructions: contents.value });
          found = true;
          break;
        }
        const code = (contents.error.cause as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") return yield* Effect.fail(contents.error);
      }
      if (found) continue;
      if (remote && item.url) {
        const raw =
          `https://raw.githubusercontent.com/${group.repository}/` +
          `${group.revision}/${item.file}`;
        const instructions = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await fetch(raw, {
              redirect: "error",
              signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
            });
            if (!response.ok) {
              throw new Error(`Cannot load ${name} from ${item.url} (HTTP ${response.status}).`);
            }
            return response.text();
          },
          catch: failure,
        });
        result.push({ name, path: item.url, instructions });
        continue;
      }
      const fallback = item.url ? ` Supply --checkout ${item.source}=DIRECTORY or --remote.` : "";
      return yield* Effect.fail(
        failure(new Error(`Missing ${item.installedPath ?? item.file}.${fallback}`)),
      );
    }
    return JSON.stringify(result);
  });
}
