import type { Plugin, PluginManifest } from "../shared/plugin-contract.ts";
import type { Ticket, TicketTracker } from "./contracts.ts";

type GraphResponse = { data?: Record<string, unknown>; errors?: unknown };
type LinearIssue = {
  team?: { id?: string };
  id: string;
  url: string;
  title: string;
  description?: string | null;
  state?: { name?: string; type?: string };
  labels?: { nodes?: Array<{ name?: string }> };
};
type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
export function linearTracker(config: {
  teamId: string;
  apiKey: string;
  request?: typeof fetch;
}): TicketTracker {
  if (!config.teamId || !config.apiKey) throw new Error("Linear team ID and API key are required.");
  const request = config.request ?? fetch;
  async function query(
    text: string,
    variables: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const response = await request("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: config.apiKey },
      body: JSON.stringify({ query: text, variables }),
      signal: AbortSignal.timeout(15000),
    });
    const result = (await response.json()) as GraphResponse;
    if (!response.ok || result.errors || !result.data || typeof result.data !== "object")
      throw new Error("Linear request failed or returned errors.");
    return result.data;
  }
  function ticket(value: unknown): Ticket {
    const item = value as LinearIssue;
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id ||
      item.team?.id !== config.teamId ||
      typeof item.url !== "string" ||
      typeof item.title !== "string" ||
      typeof item.state?.name !== "string" ||
      typeof item.state?.type !== "string" ||
      !Array.isArray(item.labels?.nodes) ||
      item.labels.nodes.some((l) => typeof l.name !== "string")
    )
      throw new Error("Invalid Linear issue response.");
    const url = new URL(item.url);
    if (
      url.origin !== "https://linear.app" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/[^/]+\/issue\/[A-Za-z0-9-]+(?:\/[^/]*)?$/.test(url.pathname)
    )
      throw new Error("Invalid Linear issue URL.");
    return {
      id: item.id,
      url: url.href,
      title: item.title,
      body: item.description ?? "",
      state: item.state.name,
      stateType: item.state.type,
      labels: item.labels.nodes.map((l) => l.name!),
    };
  }
  const fields =
    "id url title description team { id } state { name type } labels { nodes { name } }";
  async function read(id: string) {
    const data = await query(`query($id:String!){issue(id:$id){${fields}}}`, { id });
    return ticket(data.issue);
  }
  async function collect<T>(load: (cursor: string | null) => Promise<Page<T>>): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const page = await load(cursor);
      if (!page || !Array.isArray(page.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean")
        throw new Error("Invalid Linear pagination.");
      all.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return all;
      if (!page.pageInfo.endCursor || page.pageInfo.endCursor === cursor)
        throw new Error("Invalid Linear pagination cursor.");
      cursor = page.pageInfo.endCursor;
    }
    throw new Error("Linear result exceeds pagination limit.");
  }
  return {
    kind: "linear",
    project: config.teamId,
    read,
    async find(marker) {
      const items = await collect<LinearIssue>(
        async (after) =>
          (
            await query(
              `query($team:ID!,$after:String){issues(first:100,after:$after,filter:{team:{id:{eq:$team}}}){nodes{${fields}} pageInfo{hasNextPage endCursor}}}`,
              { team: config.teamId, after },
            )
          ).issues as Page<LinearIssue>,
      );
      const matches = items.filter(
        (x) => typeof x.description === "string" && x.description.includes(marker),
      );
      if (matches.length > 1) throw new Error("Multiple Linear issues match the request.");
      return matches.length ? ticket(matches[0]) : null;
    },
    async create(title, body) {
      const data = await query(
        `mutation($input:IssueCreateInput!){issueCreate(input:$input){success issue{${fields}}}}`,
        { input: { teamId: config.teamId, title, description: body } },
      );
      const result = data.issueCreate as { success?: boolean; issue?: unknown };
      if (!result?.success) throw new Error("Linear issue creation failed.");
      return ticket(result.issue);
    },
    async findGithubLink(issue, url, marker) {
      const comments = await collect<{ body?: string }>(async (after) => {
        const data = await query(
          "query($id:String!,$after:String){issue(id:$id){comments(first:100,after:$after){nodes{body} pageInfo{hasNextPage endCursor}}}}",
          { id: issue.id, after },
        );
        return (data.issue as { comments: Page<{ body?: string }> }).comments;
      });
      const matches = comments.filter((c) => c.body?.includes(marker));
      if (matches.length > 1) throw new Error("Multiple Linear links match the request.");
      if (matches.length && !matches[0]!.body!.includes(url))
        throw new Error("Linear link points to a different GitHub issue.");
      return matches.length === 1;
    },
    async linkGithub(issue, url, marker) {
      const result = await query(
        "mutation($input:CommentCreateInput!){commentCreate(input:$input){success}}",
        { input: { issueId: issue.id, body: `GitHub delivery issue: ${url}\n\n${marker}` } },
      );
      if (!(result.commentCreate as { success?: boolean })?.success)
        throw new Error("Linear link failed.");
    },
  };
}

export const linearManifest = {
  id: "linear",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["tracker"],
} as const satisfies PluginManifest;

export function createLinearPlugin(...args: Parameters<typeof linearTracker>) {
  return {
    manifest: linearManifest,
    implementations: { tracker: linearTracker(...args) },
  } satisfies Plugin<typeof linearManifest>;
}
