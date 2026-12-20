import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Data, Effect } from "effect";
import { run } from "@caffeine/core/shared/process";
import { errorMessage } from "@caffeine/core/shared/error-message";
import type { Ticket, TicketTracker } from "./contracts.ts";

export type Tracker = {
  repo: string;
  find: (marker: string) => string | null | Promise<string | null>;
  create: (title: string, body: string) => string | Promise<string>;
  read?: (number: string) => Promise<IssueSnapshot>;
  findComment?: (issueUrl: string, marker: string) => string | null | Promise<string | null>;
  comment?: (issueUrl: string, body: string) => string | Promise<string>;
};
export type IssueSnapshot = { title: string; body: string; open: boolean; labels?: string[] };

// Only derive a title for a new issue. The complete request is still the source for its body.
export function issueTitle(request: string) {
  const line = request.trim().split(/\r?\n/, 1)[0]!.replace(/\s+/gu, " ");
  const first = new Intl.Segmenter(undefined, { granularity: "sentence" })
    .segment(line).containing(0)?.segment.trim() ?? line;
  const title = first.replace(/[.。]+$/u, "") || line;
  if (title.length <= 80) return title;
  let prefix = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title)) {
    if (prefix.length + segment.length > 79) break;
    prefix += segment;
  }
  const space = prefix.lastIndexOf(" ");
  if (space >= 32 && title[prefix.length] !== " ") prefix = prefix.slice(0, space);
  return prefix.trimEnd() + "…";
}

export function issueReference(repo: string, value: string) {
  const short = /^#([1-9]\d*)$/.exec(value);
  const full = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)$/i.exec(value);
  const number = short?.[1] ?? (full?.[1]?.toLowerCase() === repo.toLowerCase() ? full[2] : null);
  return number ? { number, url: "https://github.com/" + repo + "/issues/" + number } : null;
}

export const isIssueConfirmation = (text: string) =>
  /^(?:確認\s*[,，、]?\s*只建\s*issue|issue only)[.。!！]?$/iu.test(text);
export const isCombinedConfirmation = (text: string) =>
  /^(?:確認並開始|confirm and start)[.。!！]?$/iu.test(text);
export const isStartDelivery = (text: string) =>
  /^(?:開始實作|start delivery)[.。!！]?$/iu.test(text);

export class GithubError extends Data.TaggedError("GithubError")<{ message: string; cause: unknown }> {}
export const githubFailure = (cause: unknown) => new GithubError({ message: errorMessage(cause), cause });

export function githubTracker(
  repo: string,
  { timeout = 60000 }: { timeout?: number } = {},
): Tracker {
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repo)) {
    throw new Error("Expected GitHub owner/repo");
  }
  const gh = (args: string[]) => {
    const env: NodeJS.ProcessEnv = {
      GH_HOST: "github.com",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
    };
    for (const key of [
      "HOME",
      "PATH",
      "GH_CONFIG_DIR",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "XDG_CONFIG_HOME",
      "TMPDIR",
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    return run("gh", args, { env, timeout, maxBuffer: 4 * 1024 * 1024 }).pipe(
      Effect.map((value) => value.stdout.trim()),
      Effect.mapError((error) => {
        const code = (error.cause as { code?: string | number } | undefined)?.code ?? "unknown";
        return githubFailure(new Error("GitHub CLI failed (" + code + ")."));
      }),
    );
  };
  function issueUrl(value: string) {
    const url = new URL(value);
    const parts = url.pathname.slice(1).split("/");
    if (
      url.origin !== "https://github.com" ||
      parts.length !== 4 ||
      parts.slice(0, 2).join("/").toLowerCase() !== repo.toLowerCase() ||
      parts[2] !== "issues" ||
      !/^[1-9]\d*$/.test(parts[3] ?? "")
    ) {
      throw new Error("Unexpected GitHub issue URL.");
    }
    return url.origin + url.pathname;
  }
  async function execute<A>(program: Effect.Effect<A, GithubError>): Promise<A> {
    const result = await Effect.runPromise(
      program.pipe(
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      ),
    );
    if (!result.ok) throw result.error.cause;
    return result.value;
  }
  function commentUrl(value: string, issue: string) {
    const url = new URL(value);
    if (url.origin + url.pathname !== issue || url.search || !/^#issuecomment-[0-9]+$/.test(url.hash)) throw new Error("Unexpected GitHub comment URL.");
    return url.href;
  }
  function commentTarget(value: string) {
    const issue = issueUrl(value);
    if (value !== issue) throw new Error("Unexpected GitHub issue URL.");
    return { issue, endpoint: `repos/${repo}/issues/${issue.split("/").at(-1)}/comments` };
  }
  return {
    repo,
    findComment(url, marker) {
      const { issue, endpoint } = commentTarget(url);
      const query = '.[] | select((.body // "") | contains(' + JSON.stringify(marker) + ')) | .html_url';
      return execute(Effect.gen(function* () {
        const output = yield* gh(["api", "--hostname", "github.com", "--paginate", endpoint, "--jq", query]);
        const urls = output ? output.split(/\r?\n/) : [];
        if (urls.length > 1) return yield* Effect.fail(githubFailure(new Error("Multiple GitHub comments match this attachment.")));
        if (!urls.length) return null;
        return yield* Effect.try({ try: () => commentUrl(urls[0]!, issue), catch: githubFailure });
      }));
    },
    comment(url, body) {
      const { issue, endpoint } = commentTarget(url);
      return execute(Effect.scoped(Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "caffeine-comment-")), catch: githubFailure }), (path) => Effect.promise(() => rm(path, { recursive: true, force: true })));
        const file = join(dir, "body.md");
        yield* Effect.tryPromise({ try: () => writeFile(file, body, { mode: 0o600 }), catch: githubFailure });
        const output = yield* gh(["api", "--hostname", "github.com", "-X", "POST", endpoint, "-F", "body=@" + file, "--jq", ".html_url"]);
        return yield* Effect.try({ try: () => commentUrl(output, issue), catch: githubFailure });
      })));
    },
    read(number) {
      if (!/^[1-9]\d*$/.test(number)) throw new Error("Invalid GitHub issue number.");
      return execute(
        Effect.gen(function* () {
          const output = yield* gh([
            "api",
            "--hostname",
            "github.com",
            "repos/" + repo + "/issues/" + number,
          ]);
          const issue = JSON.parse(output);
          if (
            issue.pull_request ||
            issueUrl(issue.html_url).split("/").at(-1) !== number ||
            typeof issue.title !== "string" ||
            (issue.body != null && typeof issue.body !== "string") ||
            !["open", "closed"].includes(issue.state)
          )
            throw new Error("Invalid GitHub issue response.");
          if (issue.labels !== undefined && (!Array.isArray(issue.labels) || issue.labels.some((x: unknown) => !x || typeof x !== "object" || typeof (x as { name?: unknown }).name !== "string"))) throw new Error("Invalid GitHub issue labels.");
          return { title: issue.title, body: issue.body ?? "", open: issue.state === "open", ...(issue.labels === undefined ? {} : { labels: issue.labels.map((x: { name: string }) => x.name) }) };
        }),
      );
    },
    find(marker) {
      const query =
        '.[] | select(.pull_request == null and ((.body // "") | contains(' +
        JSON.stringify(marker) +
        "))) | .html_url";
      return execute(
        Effect.gen(function* () {
          const output = yield* gh([
            "api",
            "--hostname",
            "github.com",
            "--paginate",
            "repos/" + repo + "/issues?state=all&per_page=100",
            "--jq",
            query,
          ]);
          const urls = output ? output.split(/\r?\n/) : [];
          if (urls.length > 1)
            return yield* Effect.fail(
              githubFailure(new Error("Multiple GitHub issues match this request.")),
            );
          if (!urls.length) return null;
          return yield* Effect.try({ try: () => issueUrl(urls[0]!), catch: githubFailure });
        }),
      );
    },
    create(title, body) {
      return execute(
        Effect.scoped(
          Effect.gen(function* () {
            const dir = yield* Effect.acquireRelease(
              Effect.tryPromise({
                try: () => mkdtemp(join(tmpdir(), "caffeine-issue-")),
                catch: githubFailure,
              }),
              (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
            );
            const file = join(dir, "body.md");
            yield* Effect.tryPromise({
              try: () => writeFile(file, body, { mode: 0o600 }),
              catch: githubFailure,
            });
            const output = yield* gh([
              "issue",
              "create",
              "--repo",
              "github.com/" + repo,
              "--title",
              title,
              "--body-file",
              file,
            ]);
            return yield* Effect.try({ try: () => issueUrl(output), catch: githubFailure });
          }),
        ),
      );
    },
  };
}

export function githubTicketTracker(
  repo: string,
  tracker: Tracker = githubTracker(repo),
): TicketTracker {
  if (tracker.repo !== repo || !tracker.read)
    throw new Error("GitHub tracker must support issue reads for the configured repository.");
  async function read(id: string): Promise<Ticket> {
    if (!/^[1-9]\d*$/.test(id)) throw new Error("Invalid GitHub issue ID.");
    const item = await tracker.read!(id);
    return {
      id,
      url: `https://github.com/${repo}/issues/${id}`,
      title: item.title,
      body: item.body,
      state: item.open ? "open" : "closed",
      labels: item.labels ?? [],
    };
  }
  async function fromUrl(url: string): Promise<Ticket> {
    const ref = issueReference(repo, url);
    if (!ref) throw new Error("Unexpected GitHub issue URL.");
    return read(ref.number);
  }
  return {
    kind: "github",
    project: repo,
    read,
    async find(marker) {
      const url = await tracker.find(marker);
      return url ? fromUrl(url) : null;
    },
    async create(title, body) {
      return fromUrl(await tracker.create(title, body));
    },
  };
}

export const githubManifest = {
  id: "github",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["tracker"],
} as const satisfies PluginManifest;

export function createGithubPlugin(...args: Parameters<typeof githubTicketTracker>) {
  return {
    manifest: githubManifest,
    implementations: { tracker: githubTicketTracker(...args) },
  } satisfies Plugin<typeof githubManifest>;
}
