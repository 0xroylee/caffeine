import { spawnSync } from "node:child_process";

export type Pull = { head: string; issues: number[] };
export type Issue = { number: number; title: string; body: string; comments: { id: number; body: string; association: string }[] };
export type HarvestPull = { title: string; state: string; mergedCommit: string; issues: number[] };
export interface HarvestGithub extends Github {
  harvestPull(repo: string, number: number): HarvestPull;
  commitParent(repo: string, sha: string): string;
}
export interface Github {
  repo(dir: string): string;
  pull(repo: string, number: number): Pull;
  diff(repo: string, number: number): string | null;
  issue(repo: string, number: number): Issue;
}
/** Only permit GitHub reads. GraphQL POST is allowed solely for query operations. */
export function ensureReadOnlyGh(args: string[]): void {
  const rejected = () => { throw new Error("GitHub command is not a permitted read"); };
  if (args[0] === "repo" && args[1] === "view" && args.length === 6 && args[2] === "--json" && args[3] === "nameWithOwner" && args[4] === "-q" && args[5] === ".nameWithOwner") return;
  if (args[0] === "pr" && args[1] === "view" && /^[1-9]\d*$/.test(args[2] ?? "") && args.length === 5 && args[3] === "--json" && ["closingIssuesReferences,headRefOid,state", "closingIssuesReferences,mergeCommit,state,title"].includes(args[4]!)) return;
  if (args[0] !== "api" || !args[1]) return rejected();
  if (args[1] === "graphql") {
    if (args.length !== 4 || args[2] !== "-f" || !args[3]!.startsWith("query=")) return rejected();
    const document = args[3]!.slice(6).trimStart();
    if (!/^query\b/.test(document) || /\bmutation\b/i.test(document)) return rejected();
    return;
  }
  if (!args[1]!.startsWith("repos/")) return rejected();
  for (let i = 2; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    if ((flag === "--method" || flag === "-X") && value === "GET") continue;
    if ((flag === "-H" || flag === "--header") && value === "Accept: application/vnd.github.diff") continue;
    return rejected();
  }
}
function command(args: string[], cwd: string): string {
  ensureReadOnlyGh(args);
  const result = spawnSync("gh", args, { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error((result.error?.message || result.stderr || "gh failed").trim().replace(/[\r\n]+/g, " "));
  return result.stdout;
}
export class Gh implements HarvestGithub {
  private cwd: string;
  constructor(cwd: string) { this.cwd = cwd; }
  repo(dir: string) { return command(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], dir).trim(); }
  private get(endpoint: string) { return JSON.parse(command(["api", endpoint], this.cwd)); }
  private pages(endpoint: string): any[] {
    const result: any[] = [];
    for (let page = 1; ; page++) {
      const items = this.get(`${endpoint}${endpoint.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!Array.isArray(items)) throw new Error("invalid GitHub response");
      result.push(...items);
      if (items.length < 100) return result;
    }
  }
  pull(repo: string, number: number): Pull {
    const pr = JSON.parse(command(["pr", "view", String(number), "--json", "closingIssuesReferences,headRefOid,state"], this.cwd));
    if (typeof pr.headRefOid !== "string" || !Array.isArray(pr.closingIssuesReferences)) throw new Error("invalid GitHub PR response");
    const issues = new Set<number>();
    for (const issue of pr.closingIssuesReferences) {
      const repository = issue.repository;
      const fullName = repository?.nameWithOwner ?? (repository?.owner?.login && repository?.name ? `${repository.owner.login}/${repository.name}` : undefined);
      if (typeof fullName !== "string" || !Number.isSafeInteger(issue.number) || issue.number <= 0) throw new Error("invalid GitHub closing issue response");
      if (fullName.toLowerCase() === repo.toLowerCase()) issues.add(issue.number);
    }
    return { head: pr.headRefOid, issues: [...issues].sort((a, b) => a - b) };
  }
  harvestPull(repo: string, number: number): HarvestPull {
    const pr = JSON.parse(command(["pr", "view", String(number), "--json", "closingIssuesReferences,mergeCommit,state,title"], this.cwd));
    if (!Array.isArray(pr.closingIssuesReferences) || typeof pr.title !== "string") throw new Error("invalid GitHub PR response");
    const issues = new Set<number>();
    for (const issue of pr.closingIssuesReferences) {
      const repository = issue.repository;
      const fullName = repository?.nameWithOwner ?? (repository?.owner?.login && repository?.name ? `${repository.owner.login}/${repository.name}` : undefined);
      if (typeof fullName !== "string" || !Number.isSafeInteger(issue.number) || issue.number <= 0) throw new Error("invalid GitHub closing issue response");
      if (fullName.toLowerCase() === repo.toLowerCase()) issues.add(issue.number);
    }
    return { title: pr.title, state: pr.state, mergedCommit: pr.mergeCommit?.oid, issues: [...issues].sort((a, b) => a - b) };
  }
  commitParent(repo: string, sha: string): string { return this.get(`repos/${repo}/commits/${sha}`).parents?.[0]?.sha; }
  diff(repo: string, number: number) {
    try { return command(["api", `repos/${repo}/pulls/${number}`, "-H", "Accept: application/vnd.github.diff"], this.cwd); }
    catch (e) { if (/\b(406|422)\b/.test((e as Error).message)) return null; throw e; }
  }
  issue(repo: string, number: number): Issue {
    const issue = this.get(`repos/${repo}/issues/${number}`);
    const comments = this.pages(`repos/${repo}/issues/${number}/comments`);
    return { number, title: issue.title, body: issue.body ?? "", comments: comments.map((c: any) => ({ id: c.id, body: c.body ?? "", association: c.author_association })) };
  }
}
