import { readdirSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hostPath } from "@caffeine/core/shared/paths";

export type Square = "■" | "⊠" | "□";
export type RunIndex = {
  total: number;
  review: string[];
  stages: Map<string, Square[]>;
  moves: Map<string, number>;
};

type Event = { stage: string; outcome: string };
const isEvent = (event: Partial<Event> | null): event is Event =>
  typeof event?.stage === "string" && typeof event.outcome === "string";

function runsRoot() {
  const state = process.env.XDG_STATE_HOME || join(realpathSync.native(homedir()), ".local", "state");
  return hostPath(realpathSync.native(state), "runs");
}
export const moveKey = (from: string, to: string) => JSON.stringify([from, to]);

export function readRunIndex(root?: string): RunIndex {
  const index: RunIndex = { total: 0, review: [], stages: new Map(), moves: new Map() };
  let directory: string;
  let directories;
  try {
    // The filesystem resolves symlinks before interpreting parent components.
    directory = root === undefined ? runsRoot() : realpathSync.native(root);
    directories = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory());
  } catch {
    return index;
  }
  for (const name of directories.map(entry => entry.name).sort()) {
    const file = join(directory, name, "paseo-state.json");
    let state;
    try {
      state = lstatSync(file);
    } catch (cause) {
      if (!["ENOENT", "ENOTDIR"].includes((cause as NodeJS.ErrnoException).code ?? ""))
        index.review.push(name);
      continue;
    }
    try {
      if (!state.isFile() && (!state.isSymbolicLink() || !statSync(file).isFile())) {
        index.review.push(name);
        continue;
      }
      const flow = JSON.parse(readFileSync(file, "utf8"))?.flow;
      if (typeof flow?.stage !== "string" || !Array.isArray(flow.history) || !flow.history.every(isEvent)) {
        index.review.push(name);
        continue;
      }
      const history: Event[] = flow.history;
      const latest = new Map<string, Square>();
      for (const [i, event] of history.entries()) {
        latest.set(event.stage, event.outcome === "pass" ? "■" : "⊠");
        const key = moveKey(event.stage, history[i + 1]?.stage ?? flow.stage);
        index.moves.set(key, (index.moves.get(key) ?? 0) + 1);
      }
      if (flow.stage !== "end") latest.set(flow.stage, "□");
      for (const [stage, square] of latest) {
        const squares = index.stages.get(stage);
        if (squares) squares.push(square);
        else index.stages.set(stage, [square]);
      }
      index.total++;
    } catch {
      index.review.push(name);
    }
  }
  return index;
}
