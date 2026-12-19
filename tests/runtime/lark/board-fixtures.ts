import { spawnSync } from "node:child_process";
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

export function boardEnvironment(root: string) {
  return {
    ...process.env,
    HOME: root,
    XDG_STATE_HOME: root,
    NO_COLOR: "1",
    CAFFEINE_PERFORMANCE: "on",
    CAFFEINE_BOARD_BLUEPRINT: "",
    CAFFEINE_LARK_STATE: "",
    LARK_APP_ID: "",
    CAFFEINE_LARK_CHAT_ID: "",
  };
}

export function writePerformanceSamples(root: string, records: Sample[]) {
  const store = import.meta.resolveSync("@caffeine/core/performance/store");
  const result = spawnSync(process.execPath, ["-e",
    `import {saveSample} from ${JSON.stringify(store)};
    for (const record of JSON.parse(await Bun.stdin.text())) {
      if (!saveSample(record)) throw new Error("Fixture sample was not saved: " + record.id);
    }`,
  ], { input: JSON.stringify(records), env: boardEnvironment(root), encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || String(result.error));
}

export function seedPerformanceStore(root: string, groups: number) {
  const records: Sample[] = [];
  for (let g = 0; g < groups; g++) {
    const model = "model-" + String(g).padStart(4, "0");
    const trial = g % 3 === 0;
    for (let k = 0; k < 2 + (g % 2); k++) {
      records.push({
        version: 1, id: `s-${g}-${k}`, at: new Date(Date.UTC(2026, 10, 1 + (g % 20), 12, k)).toISOString(),
        source: trial ? "trial" : "delivery", runtime: "paseo", role: g % 5 === 0 ? "review" : "build",
        model, provider: "p" + (g % 3), ...(g % 4 === 0 ? { effort: "high" } : {}),
        category: g % 2 ? "docs" : "code", complexity: g % 7 === 0 ? "large" : "small",
        status: "passed", firstPass: (g + k) % 3 !== 0, defects: g % 4, retries: k, durationMs: 60000 + g * 1000 + k * 500,
        freshTokens: 10000 + g * 100 + k, ...(trial ? { suite: "suite-" + (g % 6), caseId: "case-" + k, score: 50 + g } : {}),
      });
    }
  }
  writePerformanceSamples(root, records);
}
