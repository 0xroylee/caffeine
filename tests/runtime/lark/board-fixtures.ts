import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Sample } from "@caffeine/core/performance/store";

export const sample = (overrides: Partial<Sample> = {}): Sample => ({
  version: 1,
  id: "sample",
  at: new Date().toISOString(),
  source: "delivery",
  runtime: "paseo",
  role: "builder",
  model: "model-a",
  provider: "provider",
  category: "code",
  complexity: "small",
  status: "passed",
  retries: 0,
  firstPass: true,
  ...overrides,
});


export const issue = "https://github.com/User/Product/issues/7";
export const correctness = { scope: "correctness", mode: "required", status: "PASS" };
export const cp = { id: "CP1", title: "Validate", state: "passed", round: 1, reviews: [correctness] };
export const unit = {
  id: "checkout",
  freshTokens: { used: 420, limit: 1000 },
  checkpoints: [
    cp,
    {
      ...cp,
      id: "CP2",
      title: "Checkout UI",
      state: "reviewing",
      round: 2,
      reviews: [correctness, { scope: "ux", mode: "advisory", status: "INTERRUPTED" }],
    },
  ],
};
export const data = {
  schemaVersion: 1,
  revision: 1,
  coordinatorId: "lead",
  title: "Coupons\x1b[2J",
  issue,
  action: null,
  units: [unit],
};

export function writeBoardRun(root: string, name: string, stage: string, events: [string, string][]) {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  let checkpoint = 1;
  const history = events.map(([stage, outcome], index) => {
    if (stage === "build" && events[index - 1]?.[0] === "review") checkpoint++;
    return { stage, outcome, checkpoint: "CP" + checkpoint, round: 1 };
  });
  writeFileSync(join(directory, "paseo-state.json"), JSON.stringify({ flow: { stage, history } }));
  return directory;
}
