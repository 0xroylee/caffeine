import { expect, test } from "bun:test";
import { linearTracker } from "../../../packages/messaging/src/linear.ts";

test("Linear tracker paginates, creates, reads and reconciles a GitHub comment", async () => {
  const marker = "<!-- marker -->",
    calls: Array<{ query: string; variables: any }> = [];
  const item = {
    team: { id: "team-id" },
    id: "id-1",
    url: "https://linear.app/acme/issue/ABC-1/a",
    title: "Work",
    description: `Body ${marker}`,
    state: { name: "Ready", type: "unstarted" },
    labels: { nodes: [{ name: "go" }] },
  };
  let duplicate = false;
  const request = (async (_url: unknown, init: RequestInit) => {
    expect(init.headers).toMatchObject({ Authorization: "fixture-token" });
    const data = JSON.parse(String(init.body));
    calls.push(data);
    const q = data.query as string;
    if (q.includes("issues(first"))
      return Response.json({
        data: {
          issues: data.variables.after
            ? {
                nodes: duplicate ? [item, item] : [item],
                pageInfo: { hasNextPage: false, endCursor: null },
              }
            : { nodes: [], pageInfo: { hasNextPage: true, endCursor: "next" } },
        },
      });
    if (q.includes("issueCreate"))
      return Response.json({ data: { issueCreate: { success: true, issue: item } } });
    if (q.includes("comments(first"))
      return Response.json({
        data: {
          issue: {
            comments: {
              nodes: [{ body: `GitHub: https://github.com/acme/app/issues/12 ${marker}` }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    if (q.includes("commentCreate"))
      return Response.json({ data: { commentCreate: { success: true } } });
    return Response.json({ data: { issue: item } });
  }) as typeof fetch;
  const tracker = linearTracker({ teamId: "team-id", apiKey: "fixture-token", request });
  const found = await tracker.find(marker);
  expect(found).toMatchObject({ id: "id-1", state: "Ready", labels: ["go"] });
  expect(await tracker.read("id-1")).toEqual(found!);
  expect(await tracker.create("Work", "Body")).toEqual(found!);
  expect(
    await tracker.findGithubLink!(found!, "https://github.com/acme/app/issues/12", marker),
  ).toBe(true);
  await tracker.linkGithub!(found!, "https://github.com/acme/app/issues/12", marker);
  expect(calls.some((c) => c.query.includes("commentCreate"))).toBe(true);
  duplicate = true;
  await expect(tracker.find(marker)).rejects.toThrow("Multiple");
  item.team.id = "another-team";
  await expect(tracker.read("id-1")).rejects.toThrow("Invalid Linear issue");
});
