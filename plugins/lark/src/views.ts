// Read-only entry for scoped CLI views. Never start the listener or connect to Lark.
import { readBoard } from "./board-view.ts";
import { parseBlueprint } from "@caffeine/reporting/board-blueprint";
import bundled from "../../../runtime/lark/blueprint.yaml" with { type: "text" };
export { readBoard, loadProgress } from "./board-view.ts";
export { groupDirectory } from "./state-paths.ts";

export const blueprint = parseBlueprint(bundled, "lark/blueprint.yaml");

export function managedJobs(larkScope: string) {
  return readBoard(larkScope).threads.flatMap((thread) => {
    const issue = thread.issue?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/i);
    return thread.state && issue
      ? [
          {
            id: `lark:${issue[1]}#${issue[2]}`,
            owner: "paseo",
            target: thread.runId,
            status: thread.state,
            actions: ["reply in Lark"],
            issue: thread.issue,
          },
        ]
      : [];
  });
}
