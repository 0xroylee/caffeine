import { expect, test } from "bun:test";
import { selectTicketTracker } from "../../../packages/messaging/src/config.ts";
import type { Tracker } from "../../../packages/messaging/src/github.ts";

test("shared selection uses the supplied GitHub tracker and validates its repository", async () => {
  const calls: string[] = [];
  const github: Tracker = {
    repo: "acme/app",
    async find() {
      calls.push("find");
      return "https://github.com/acme/app/issues/1";
    },
    async create() {
      throw new Error("unexpected create");
    },
    async read(id) {
      calls.push(`read:${id}`);
      return { title: "Title", body: "Body", open: true };
    },
  };
  const ticket = await selectTicketTracker("github", "acme/app", undefined, undefined, github).find(
    "marker",
  );
  expect(ticket?.url).toBe("https://github.com/acme/app/issues/1");
  expect(calls).toEqual(["find", "read:1"]);
  expect(() => selectTicketTracker("github", "other/app", undefined, undefined, github)).toThrow();
});

test("shared selection keeps Linear team and credential validation local", () => {
  const github: Tracker = {
    repo: "acme/app",
    async find() {
      throw new Error("unexpected GitHub lookup");
    },
    async create() {
      throw new Error("unexpected GitHub write");
    },
  };
  const select = (team: string, key?: string) =>
    selectTicketTracker("linear", github.repo, team, key, github);
  expect(select("team-one", "key-one").project).toBe("team-one");
  expect(select("team-two", "key-two").project).toBe("team-two");
  expect(() => select("team-one")).toThrow("Linear team ID and API key are required.");
});
