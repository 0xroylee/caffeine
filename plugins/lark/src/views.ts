// Read-only entry for scoped CLI views. Never start the listener or connect to Lark.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setting } from "@caffeine/core/shared/environment";
import { issuePath, readBoard } from "./board-view.ts";
import { parseBlueprint } from "@caffeine/reporting/board-blueprint";
import bundled from "../../../runtime/lark/blueprint.yaml" with { type: "text" };
export { readBoard, loadProgress } from "./board-view.ts";
export { groupDirectory } from "./state-paths.ts";

export const blueprint = parseBlueprint(bundled, "lark/blueprint.yaml");

function owner(runId: string | null, issue: string) {
  if (!runId || !/^host-[a-f0-9]{64}$/.test(runId)) return "paseo";
  try {
    const state = setting("DELIVERY_STATE");
    const path = state && issuePath(state, issue);
    if (path) {
      const pinned = JSON.parse(readFileSync(join(path.dir, runId + ".json"), "utf8"));
      if (pinned.id === runId && (pinned.runtime === "herdr" || pinned.runtime === "orca")) return pinned.runtime;
    }
  } catch { /* An unavailable host pin does not establish Paseo ownership. */ }
  return "unknown";
}

export function managedJobs(larkScope: string) {
  return readBoard(larkScope).threads.flatMap((thread) => {
    const issue = thread.issue?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/i);
    return thread.state && issue
      ? [
          {
            id: `lark:${issue[1]}#${issue[2]}`,
            owner: owner(thread.runId, thread.issue!),
            target: thread.runId,
            status: thread.state,
            actions: ["reply in Lark"],
            issue: thread.issue,
          },
        ]
      : [];
  });
}
