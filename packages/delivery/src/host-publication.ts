import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { checkAcceptance, isGitOid, type GateInput } from "@caffeine/core/intake-task/checkpoint-review";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { Refused } from "@caffeine/core/jobs/runtime";
import { createTextOnce } from "@caffeine/core/shared/files";
import { matchesGitHubRepo } from "@caffeine/core/shared/github-repo";
import { assertFrozen, deliveryGit } from "./delivery-git.ts";
import type { Delivery } from "./delivery.ts";

export type PrHandoff = { repo: string; issueUrl: string; base: string };
type Target = { repo: string; base: string; headRepo: string; head: string; sha: string; tree: string };
type Settings = NonNullable<GateInput["required"]> & { publication?: { plugin: string } };
export type HostPublisher = {
  select(repo: string, setting: unknown): string;
  publish(input: GateInput & Target & { required: Settings; title: string; body: string }): Promise<string>;
  verify(target: Target, url: string, setting: unknown, baseline: string): Promise<
    { status: "verified" } | { status: "blocked"; reason: string; repairable?: true }
  >;
};

type CommitIntent = {
  delivery: string; baseline: string; tree: string; branch: string;
  author: Identity; committer: Identity; date: string; message: string;
};
type Identity = { name: string; email: string };
type PublicationReceipt = { plugin: string; prUrl: string; sha: string; tree: string };
export type PublicationProgress = { state: string; plugin: string; prUrl?: string; reason?: string; repairable?: true };

const repos = /^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i;
const sameRepoOnly = "Controller delivery requires a same-repository PR. Use a managed Paseo coordinator for a fork.";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const git = (repo: string, ...args: string[]) => deliveryGit(repo, args).trim();

function registeredRemote(checkout: string, repo: string, fixture: boolean) {
  const origin = git(checkout, "config", "--get-all", "remote.origin.url");
  const fetch = git(checkout, "remote", "get-url", "--all", "origin");
  const push = git(checkout, "remote", "get-url", "--push", "--all", "origin");
  // Git can redirect origin with insteadOf; fetch, push and reconciliation
  // must all address one destination.
  const sameRepo = matchesGitHubRepo(fetch, repo) && matchesGitHubRepo(push, repo);
  const fixtureRepo = fixture && fetch === push && isAbsolute(push) && !/[\r\n]/.test(push);
  if (!matchesGitHubRepo(origin, repo) || !(sameRepo || fixtureRepo))
    throw new Refused("The PR handoff repository does not match the checkout's push remote. " + sameRepoOnly);
  return push;
}

export function readPrHandoff(file: string, checkout: string, fixture: boolean): PrHandoff {
  const handoff = JSON.parse(readFileSync(file, "utf8"));
  const { repo, issueUrl, base, permissions, headRepo } = handoff ?? {};
  if (typeof repo !== "string" || !repos.test(repo) || typeof issueUrl !== "string" ||
      !/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/[1-9]\d*$/.test(issueUrl) ||
      !issueUrl.toLowerCase().startsWith(`https://github.com/${repo.toLowerCase()}/issues/`) ||
      typeof base !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/.test(base) ||
      permissions?.commit !== true || permissions.push !== true || permissions.publish !== true)
    throw new Refused("Supply a confirmed GitHub issue and explicit commit, push and PR publication permissions.");
  if (headRepo !== undefined && (typeof headRepo !== "string" || headRepo.toLowerCase() !== repo.toLowerCase()))
    throw new Refused(sameRepoOnly);
  git(checkout, "check-ref-format", "refs/heads/" + base);
  registeredRemote(checkout, repo, fixture);
  return { repo, issueUrl, base };
}

function read<T>(file: string, validate: (value: T) => boolean): T | undefined {
  try {
    const info = lstatSync(file);
    if (!info.isFile()) throw new Error("Expected a regular file.");
    const bytes = readFileSync(file, "utf8");
    const value = JSON.parse(bytes);
    if (value === null || !validate(value)) throw new Error("Invalid or mismatched publication evidence.");
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Refused(`Publication needs attention at ${file}: ${(error as Error).message}`);
  }
}

function save<T>(file: string, value: T) {
  if (!runLegacy(createTextOnce(file, JSON.stringify(value) + "\n"))) read<T>(file, actual => same(actual, value));
}

function identity(repo: string, role: "AUTHOR" | "COMMITTER"): Identity {
  const ident = /^(.*?) <([^<>]+)> \d+ [+-]\d{4}$/.exec(git(repo, "var", `GIT_${role}_IDENT`));
  if (!ident?.[1] || !ident[2]) throw new Refused("Configure the delivery commit author and committer.");
  return { name: ident[1], email: ident[2] };
}

function remoteSha(repo: string, remote: string, branch: string) {
  const ref = "refs/heads/" + branch;
  const output = git(repo, "ls-remote", "--refs", "--", remote, ref);
  if (!output) return;
  const [sha, actual] = output.split("\t");
  if (!isGitOid(sha) || actual !== ref) throw new Refused("Invalid remote branch lookup.");
  return sha;
}

function commit(repo: string, pinned: CommitIntent) {
  const { tree, baseline, author, committer, date, message } = pinned;
  return deliveryGit(repo, ["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", baseline, "-m", message], {
    GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: committer.name, GIT_COMMITTER_EMAIL: committer.email, GIT_COMMITTER_DATE: date,
  }).trim();
}

const validIdentity = (value: Identity) => !!value && typeof value.name === "string" && typeof value.email === "string";
const pluginId = (s: Delivery) => s.settings.publication?.plugin ?? "github-publication";

export async function advancePublication(s: Delivery, publisher: HostPublisher, mode: "advance" | "verify" | "repair" = "advance"): Promise<PublicationProgress> {
  const handoff = s.prHandoff;
  const plugin = pluginId(s);
  const blocked = (reason: string, prUrl?: string, repairable?: true): PublicationProgress =>
    ({ state: "blocked", plugin, reason, ...(prUrl ? { prUrl } : {}), ...(repairable ? { repairable } : {}) });
  if (!handoff || s.workflow?.target !== "pr" || s.result?.verdict !== "PASS" || !s.tree)
    throw new Refused("Publication requires a confirmed PR handoff and an accepted review.");
  const { repo, tree, baseline } = s;
  const gate = { tree, required: s.settings, review: JSON.stringify(s.reports), reviewPlan: s.plan, receipts: s.receipts };
  const accepted = checkAcceptance(gate);
  if (accepted.verdict !== "PASS") return blocked(accepted.reason ?? accepted.verdict);
  assertFrozen(s, tree);
  const remote = registeredRemote(repo, handoff.repo, plugin === "file-publication");
  const dir = join(s.run, "publication");
  const branch = "caffeine-" + s.id;
  const message = `Implement ${handoff.repo}#${handoff.issueUrl.split("/").at(-1)}`;
  const fields = { delivery: s.id, baseline, tree, branch, message };
  const commitFile = join(dir, "commit.intent.json");
  const commitReceipt = join(dir, "commit.receipt.json");
  const pushFile = join(dir, "push.intent.json");
  const pushReceipt = join(dir, "push.receipt.json");
  const publishFile = join(dir, "publish.receipt.json");
  const candidateFile = join(dir, "publish.candidate.json");
  const savedCommit = read<CommitIntent>(commitFile, intent => Object.entries(fields).every(([key, value]) =>
    intent[key as keyof CommitIntent] === value) && validIdentity(intent.author) && validIdentity(intent.committer) &&
    typeof intent.date === "string" && Number.isFinite(Date.parse(intent.date)));
  const savedSha = read<{ sha: string }>(commitReceipt, receipt => !!savedCommit && isGitOid(receipt.sha))?.sha;
  const push = { remote, branch, sha: savedSha };
  const savedPush = read<typeof push>(pushFile, intent => !!savedSha && same(intent, push));
  const pushed = read<{ remoteSha: string; verifiedAt: string }>(pushReceipt, receipt =>
    !!savedPush && receipt.remoteSha === savedSha && typeof receipt.verifiedAt === "string" && Number.isFinite(Date.parse(receipt.verifiedAt)));
  const matchesPublication = (receipt: PublicationReceipt) =>
    !!pushed && receipt.plugin === plugin && receipt.sha === savedSha && receipt.tree === tree &&
    typeof receipt.prUrl === "string" && !!receipt.prUrl;
  const published = read(publishFile, matchesPublication);
  const candidate = read(candidateFile, matchesPublication);
  // Older controllers could record a repairable URL before writing a publication receipt.
  const repair = s.publicationProgress?.repairable && s.publicationProgress.plugin === plugin
    ? s.publicationProgress.prUrl : undefined;
  const knownUrl = published?.prUrl ?? candidate?.prUrl ?? (pushed ? repair : undefined);
  if (published && candidate && !same(published, candidate))
    return blocked("Publication candidate differs from the saved receipt.", published.prUrl);
  if (mode !== "advance" && !knownUrl) return { state: "pending", plugin };
  if (!savedCommit) {
    const intent = { ...fields, author: identity(repo, "AUTHOR"), committer: identity(repo, "COMMITTER"), date: new Date().toISOString() };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    save(commitFile, intent);
    return { state: "authorized", plugin };
  }
  if (!savedSha) {
    assertFrozen(s, tree);
    save(commitReceipt, { sha: commit(repo, savedCommit) });
    return { state: "committed", plugin };
  }
  if (git(repo, "show", "-s", "--format=%T %P", savedSha) !== `${tree} ${baseline}`)
    return blocked("The commit receipt differs from the reviewed tree or baseline.");
  if (!savedPush) {
    save(pushFile, push);
    return { state: "pushing", plugin };
  }
  const observed = remoteSha(repo, remote, branch);
  if (observed && observed !== savedSha || pushed && observed !== savedSha)
    return blocked("Remote branch head mismatch.", knownUrl);
  if (!pushed) {
    if (!observed) {
      assertFrozen(s, tree);
      git(repo, "push", "--", remote, `${savedSha}:refs/heads/${branch}`);
      if (remoteSha(repo, remote, branch) !== savedSha) return blocked("Remote branch head mismatch.");
    }
    save(pushReceipt, { remoteSha: savedSha, verifiedAt: new Date().toISOString() });
    return { state: "pushed", plugin };
  }
  const target = { repo: handoff.repo, headRepo: handoff.repo, base: handoff.base, head: branch, sha: savedSha, tree };
  assertFrozen(s, tree);
  const prUrl = knownUrl ?? await publisher.publish({
    ...gate, ...target, title: message, body: `Refs ${handoff.issueUrl}\n\nReviewed tree: ${tree}\n\n## How to test\n\n` +
      s.settings.required_checks.map((check, i) => `${i + 1}. Run the required check \`${check}\`.`).join("\n"),
  });
  const receipt = { plugin, prUrl, sha: savedSha, tree };
  if (!knownUrl) save(candidateFile, receipt);
  const verified = await publisher.verify(target, prUrl, s.settings.publication, baseline);
  if (verified.status !== "verified") return blocked(verified.reason, prUrl, verified.repairable);
  if (!published) {
    if (mode === "verify") return { state: "verified-pending-receipt", plugin, prUrl };
    save(publishFile, receipt);
  }
  return { state: "published", plugin, prUrl };
}
