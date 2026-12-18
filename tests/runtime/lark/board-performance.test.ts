import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boardFrame, snapshot } from "../../../packages/reporting/src/board-layout.ts";
import { emptyBoard } from "../../../packages/reporting/src/board-view.ts";
import type { Sample } from "../../../packages/core/src/performance/store.ts";

const sample = (overrides: Partial<Sample> = {}): Sample => ({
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

test("performance page presents metrics, missing values, and uncertainty at narrow widths", () => {
  const view = emptyBoard();
  view.performance = { samples: [sample()], filters: "all samples" };
  const policy = { file: "policy" };
  const output = snapshot(view, policy, false, undefined, "Performance");
  expect(output).toContain("model-a");
  expect(output).toContain("100% (1)");
  expect(output).toContain("insufficient complete matched evidence");
  expect(output).toContain("—");
  const narrow = boardFrame(view, policy, "Performance", 48, 40, 0, false).lines.join("\n");
  expect(narrow).toContain("model-a");
  expect(narrow).toContain("First pass");
});

test("performance snapshot filters records and reports empty results", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-performance-board-"));
  try {
    const module = join(import.meta.dirname, "../../../packages/core/src/performance/store.ts");
    const records = [
      sample(),
      sample({
        id: "trial",
        model: "trial-model",
        source: "trial",
        category: "docs",
        complexity: "large",
      }),
      sample({ id: "old", model: "old-model", at: "2000-01-01T00:00:00Z" }),
      sample({ id: "failed", model: "failed-model", status: "failed", role: "reviewer" }),
    ];
    const env = {
      ...process.env,
      XDG_STATE_HOME: root,
      CAFFEINE_PERFORMANCE: "on",
      CAFFEINE_LARK_STATE: "",
      LARK_APP_ID: "",
      CAFFEINE_LARK_CHAT_ID: "",
    };
    const seed = spawnSync(
      process.execPath,
      [
        "-e",
        `import {saveSample} from ${JSON.stringify(module)}; for (const s of ${JSON.stringify(records)}) saveSample(s);`,
      ],
      { env, encoding: "utf8" },
    );
    expect(seed.status).toBe(0);
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, "../../../plugins/lark/src/board-main.ts"),
          "--snapshot",
          "--view",
          "performance",
          ...args,
        ],
        { env, encoding: "utf8" },
      );
    const filtered = run(
      "--category",
      "code",
      "--complexity",
      "small",
      "--source",
      "delivery",
      "--lookback",
      "1",
    );
    expect(filtered.status).toBe(0);
    expect(filtered.stdout).toContain("model-a");
    expect(filtered.stdout).not.toContain("trial-model");
    expect(filtered.stdout).not.toContain("old-model");
    const roleStatus = run("--role", "reviewer", "--status", "failed");
    expect(roleStatus.stdout).toContain("failed-model");
    expect(roleStatus.stdout).not.toContain("model-a");
    expect(run("--role", "reviewer", "--status", "passed").stdout).toContain(
      "No performance samples match",
    );
    expect(run("--status", "wrong").status).toBe(1);
    expect(run("--category", "missing").stdout).toContain("No performance samples match");
    expect(run("--source", "wrong").status).toBe(1);
    expect(run("--lookback", "0").status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("status and date filters do not hide failed trial runs from recommendations", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-performance-recommend-"));
  try {
    const manifest = {
      suite: "core",
      cases: ["a", "b", "c"],
      models: ["fast", "base"],
      minRuns: 2,
    };
    const dir = join(root, "caffeine", "performance", "suites");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "core.json"), JSON.stringify(manifest));
    const records = manifest.models.flatMap((model) =>
      manifest.cases.flatMap((caseId) =>
        [0, 1].map((run) =>
          sample({
            id: `${model}-${caseId}-${run}`,
            source: "trial",
            suite: "core",
            caseId,
            model,
            firstPass: true,
            defects: 0,
            regressions: 0,
            freshTokens: model === "fast" ? 80 : 100,
            durationMs: 100,
            score: 1,
          }),
        ),
      ),
    );
    const env = {
      ...process.env,
      XDG_STATE_HOME: root,
      CAFFEINE_PERFORMANCE: "on",
      CAFFEINE_LARK_STATE: "",
      LARK_APP_ID: "",
      CAFFEINE_LARK_CHAT_ID: "",
    };
    const module = join(import.meta.dirname, "../../../packages/core/src/performance/store.ts");
    const seed = (samples: Sample[]) =>
      spawnSync(
        process.execPath,
        [
          "-e",
          `import {saveSample} from ${JSON.stringify(module)}; for (const s of ${JSON.stringify(samples)}) saveSample(s);`,
        ],
        { env, encoding: "utf8" },
      );
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, "../../../plugins/lark/src/board-main.ts"),
          "--snapshot",
          "--view",
          "performance",
          "--status",
          "passed",
          ...args,
        ],
        { env, encoding: "utf8" },
      );
    expect(seed(records).status).toBe(0);
    expect(run().stdout).toContain("fast over base");
    expect(
      seed([
        sample({ ...records[0]!, id: "failed-run", status: "failed", at: "2000-01-01T00:00:00Z" }),
      ]).status,
    ).toBe(0);
    expect(run("--lookback", "1").stdout).not.toContain("fast over base");
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("fast over base");
    expect(result.stdout).toContain("insufficient complete matched evidence");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
