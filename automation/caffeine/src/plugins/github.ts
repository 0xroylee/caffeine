import { githubTracker, issueReference, type Tracker } from "../lark/github.ts";
import type { Ticket, TicketTracker } from "./contracts.ts";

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
