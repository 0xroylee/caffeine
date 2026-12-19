import { expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";
import { boardFrame } from "@caffeine/reporting/board-layout";
import { emptyBoard } from "@caffeine/reporting/board-view";
import { boardEnvironment, sample, seedPerformanceStore, writePerformanceSamples } from "./board-fixtures.ts";

const source = import.meta.resolveSync("@caffeine/reporting/board-main");
const built = import.meta.dir + "/../../../runtime/workflow/board.mjs";
const shim = import.meta.dir + "/board-tty.mjs";
const tty = ["--preload", shim, source, "--view", "performance"];
const boardEnv = (root: string) => ({
  ...boardEnvironment(root),
  BOARD_TEST_BINDING: import.meta.resolveSync("@caffeine/reporting/plugin"),
});
const database = (root: string) => join(root, "caffeine", "performance", "samples.sqlite");
const frames = (output: string) => output.split("\x1b[H").slice(1).map(stripVTControlCharacters);
const policy = { file: "policy" };

async function withStore(run: (root: string) => void | Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "caffeine-board-pages-"));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runKeys(root: string, input: string) {
  const result = spawnSync(process.execPath, tty, {
    env: boardEnv(root), input, encoding: "utf8", timeout: 10000,
  });
  expect(result.status).toBe(0);
  return result;
}

test("Performance navigation reuses samples until manual refresh", () => withStore(root => {
  seedPerformanceStore(root, 24);
  const result = runKeys(root, "x\x1b[Ax\x1b[Bxnxpx\x1b[6~x\x1b[5~xrxq");
  expect(result.stderr.trim().split("\n")).toEqual([1, 1, 1, 1, 1, 1, 1, 2].map(n => "reads=" + n));
}));

test("Performance timer reloads only on store changes", () => withStore(async root => {
  seedPerformanceStore(root, 1);
  const child = spawn(process.execPath, tty, { env: boardEnv(root), stdio: ["pipe", "pipe", "pipe"] });
  const closed = once(child, "close");
  const timeout = setTimeout(() => child.kill(), 10000);
  child.stdout.resume();
  const messages = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  const counts: (string | undefined)[] = [];
  const tick = async (keys: string) => {
    child.stdin.write(keys + "x");
    counts.push((await messages.next()).value);
  };
  try {
    await tick("");
    await tick("t");
    writePerformanceSamples(root, [sample({ id: "added" })]);
    await tick("t");
    await tick("t");
    rmSync(database(root));
    await tick("t");
    await tick("t");
    seedPerformanceStore(root, 1);
    await tick("t");
    await tick("t");
    child.stdin.end("q");
    expect(await closed).toEqual([0, null]);
    expect(counts).toEqual([1, 1, 2, 2, 3, 3, 4, 4].map(n => "reads=" + n));
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
  }
}), 12000);

function performanceView(total: number, filters = "all samples", digits = 4) {
  const view = emptyBoard();
  view.performance = {
    filters,
    samples: Array.from({ length: total }, (_, i) =>
      sample({ id: String(i), model: "model-" + String(i + 1).padStart(digits, "0") })),
  };
  return view;
}

function pageFrame(columns: number, rows: number) {
  const view = performanceView(20, "all samples", 2);
  return (group = 0, turn = 0, offset = 0) =>
    boardFrame(view, policy, "Performance", columns, rows, offset, false,
      undefined, undefined, undefined, group, turn);
}

test("resize anchors the first visible Performance group after scrolling the last page", () => {
  const view = performanceView(12);
  const draw = (w: number, h: number, group = 0, offset = 0, turn = 0, resized = false) =>
    boardFrame(view, policy, "Performance", w, h, offset, false, undefined, undefined, undefined,
      group, turn, resized);
  const last = draw(120, 30, 0, 0, 1);
  expect(last.group).toBe(6);
  const scrolled = draw(120, 30, last.group, 5);
  expect(scrolled.lines.join("\n").match(/model-\d{4}/)?.[0]).toBe("model-0008");
  expect(scrolled.group).toBe(7);
  const narrow = draw(60, 12, scrolled.group, 0, 0, true);
  expect(narrow.lines.join("\n")).toContain("model-0008");
  const wide = draw(120, 30, narrow.group, 0, 0, true);
  expect(wide.group).toBe(7);
  expect(wide.lines.join("\n")).toContain("[Recommendations]");

  view.performance = performanceView(4).performance!;
  const reloaded = draw(60, 12, wide.group, wide.offset);
  expect(reloaded.group).toBe(3);
  const afterReload = draw(40, 8, reloaded.group, 0, 0, true);
  expect(afterReload.group).toBe(3);
  expect(afterReload.lines.slice(2, 5).join("\n")).toContain("delivery · paseo · builder");
});

test("resize brings a Performance group into view below a tall filter heading", () => {
  const view = performanceView(20, "category code · complexity small · last 7 days · source delivery · role builder · status passed");
  const wide = boardFrame(view, policy, "Performance", 120, 30, 0, false, undefined, undefined,
    undefined, 0, 1);
  expect(wide.group).toBe(6);
  const narrow = boardFrame(view, policy, "Performance", 40, 8, 0, false, undefined, undefined,
    undefined, wide.group, 0, true);
  expect(narrow.lines.join("\n")).toContain("model-0007");
  const scrolled = boardFrame(view, policy, "Performance", 40, 8, narrow.offset + 3, false,
    undefined, undefined, undefined, narrow.group);
  expect(scrolled.group).toBe(6);
  expect(scrolled.lines.at(-2)).toContain("groups 7–7 of 20");
});

test("narrow Performance footer keeps the complete page range and key hint", () => {
  for (const [columns, total, group, turns, expected] of [
    [40, 2000, 0, 999, "Page 1000/1000 · 1999–2000/2000"],
    [42, 2000, 1500, 0, "Page 751/1000 · 1501–1502/2000"],
  ] as const) {
    const view = performanceView(total);
    const draw = (anchor: number, turn = 0) =>
      boardFrame(view, policy, "Performance", columns, 20, 0, false, undefined, undefined,
        undefined, anchor, turn);
    let frame = draw(group);
    for (let turn = 0; turn < turns; turn++) frame = draw(frame.group, 1);
    expect(frame.lines.at(-2)).toContain(expected);
    expect(frame.lines.at(-1)).toContain("n/p page");
  }
  for (const columns of [40, 41, 42, 55]) {
    for (const total of [9, 99, 1000, 2000]) {
      const frame = boardFrame(performanceView(total), policy, "Performance", columns, 20, 0,
        false, undefined, undefined, undefined, total - 1);
      expect(frame.lines.at(-2)).toMatch(new RegExp(`Page (\\d+)/\\1 · (?:groups )?\\d+–${total}(?: of |/)${total}$`));
      expect(frame.lines.at(-1)).toContain("n/p page");
    }
  }
}, 10000);

test("41-column Performance footer shows the complete page key hint", () => {
  const frame = boardFrame(performanceView(20), policy, "Performance", 41, 20, 0, false);
  expect(frame.lines.at(-2)).toContain("Page 1/10 · groups 1–2 of 20");
  expect(frame.lines.at(-1)).toContain("n/p page");
});

test("Activity footer keeps its existing narrow hints and status", () => {
  expect([40, 41, 42, 55].map(columns =>
    boardFrame(emptyBoard(), policy, "Activity", columns, 20, 0, false).lines.slice(-2),
  )).toEqual([
    ["default blueprint          3/7 Activity", "1–7 view  ↔  ↕  q quit"],
    ["default blueprint           3/7 Activity", "1–7 views · ↔ thread · ↕ scroll · q quit"],
    ["  default blueprint        3/7 Activity", "  1–7 view  ↔  ↕  q quit"],
    ["  default blueprint                     3/7 Activity", "  1–7 views · ↔ thread · ↕ scroll · q quit"],
  ]);
});

for (const { columns, rows, size, total } of [
  { columns: 120, rows: 30, size: 6, total: 4 },
  { columns: 60, rows: 20, size: 3, total: 7 },
]) {
  test(`whole Performance groups fit at ${columns}×${rows}`, () => {
    const draw = pageFrame(columns, rows);
    const range = (page: number, low: number, high: number) => `Page ${page}/${total} · groups ${low}–${high} of 20`;
    let frame = draw();
    for (let page = 1; page <= total; page++) {
      const low = (page - 1) * size + 1;
      const high = Math.min(page * size, 20);
      const output = frame.lines.join("\n");
      expect(output).toContain(range(page, low, high));
      expect(output).toContain("n/p page");
      expect(output).toBe(stripVTControlCharacters(output));
      expect(Array.from(output.matchAll(/model-\d\d/g), match => match[0])).toEqual(
        Array.from({ length: high - low + 1 }, (_, i) => "model-" + String(low + i).padStart(2, "0")),
      );
      expect(output.match(/Retries|RETRIES/g)).toHaveLength(high - low + 1);
      if (columns === 60) expect(output.match(/Time —/g)).toHaveLength(high - low + 1);
      expect(output.includes("[Recommendations]")).toBe(page === total);
      frame = draw(frame.group, 1, frame.offset);
    }
    expect(frame.lines.join("\n")).toContain(range(total, (total - 1) * size + 1, 20));
    expect(draw(0, -1).lines.join("\n")).toContain(range(1, 1, size));
  });
}

test("40×8 scrolls one oversized group and clamps without turning", () => {
  const draw = pageFrame(40, 8);
  const start = draw();
  expect(start.lines.join("\n")).toContain("Page 1/20 · groups 1–1 of 20");
  const end = draw(0, 0, 99);
  expect(end.offset).toBe(4);
  expect(end.lines.join("\n")).toContain("Page 1/20 · groups 1–1 of 20");
  const group = Array.from({ length: 5 }, (_, offset) => draw(0, 0, offset).lines.slice(2, 5)).flat();
  expect([...new Set(group)].join("\n")).toContain("Model model-01");
  expect([...new Set(group)].join("\n")).toContain("Time —");
});

test("Performance lays out 200-character labels at the terminal bounds", () => {
  const view = emptyBoard();
  view.performance = {
    filters: "category " + "c".repeat(200),
    samples: [sample({ model: "m".repeat(200), suite: "s".repeat(200), source: "trial" })],
  };
  for (const [columns, rows] of [[40, 8], [200, 80]] as const) {
    const draw = (offset: number) => boardFrame(view, policy, "Performance", columns, rows, offset, false);
    const first = draw(0);
    const last = draw(1000);
    expect(first.lines).toHaveLength(rows);
    expect(first.lines.join("\n")).toContain("Page 1/1 · groups 1–1 of 1");
    expect(last.lines).toHaveLength(rows);
    expect(last.lines.join("\n")).toMatch(/delivery samples\s+are separate\./);
  }
});

test("interactive resize keeps the group and reopening Performance resets the page", () => withStore(root => {
  seedPerformanceStore(root, 24);
  const output = frames(runKeys(root, "nznp1np\x1b[5~\x1b[6~7q").stdout);
  expect(output[1]).toMatch(/Page 2\/\d+ · groups [2-9]/);
  const first = Number(output[1]?.match(/groups (\d+)/)?.[1]);
  const resized = output[2]?.match(/groups (\d+)–(\d+)/);
  expect(first).toBeGreaterThanOrEqual(Number(resized?.[1]));
  expect(first).toBeLessThanOrEqual(Number(resized?.[2]));
  expect(output.filter(frame => frame.includes("1/7 Blueprint"))).toHaveLength(1);
  expect(output.at(-1)).toMatch(/Page 1\/\d+ · groups 1–/);
}));

test("interactive resize keeps the scrolled Performance group through a round trip", () => withStore(root => {
  writePerformanceSamples(root, performanceView(12).performance!.samples);
  const output = frames(runKeys(root, "n" + "\x1b[B".repeat(5) + "vvq").stdout);
  for (const frame of output.slice(-3)) expect(frame.match(/model-\d{4}/)?.[0]).toBe("model-0008");
}));

test("interactive resize remembers the group when the wider page also shows earlier groups", () => withStore(root => {
  writePerformanceSamples(root, performanceView(12).performance!.samples);
  const output = frames(runKeys(root, "znzzq").stdout);
  expect(output[2]?.match(/model-\d{4}/)?.[0]).toBe("model-0004");
  expect(output[3]?.match(/model-\d{4}/)?.[0]).toBe("model-0001");
  expect(output[3]).toContain("model-0004");
  expect(output[4]?.match(/model-\d{4}/)?.[0]).toBe("model-0004");
}));

test("Performance retains empty and disabled notices with unavailable samples", () => withStore(root => {
  const run = (off = false) => {
    const env = boardEnvironment(root);
    if (off) env.CAFFEINE_PERFORMANCE = "off";
    const result = spawnSync(process.execPath, tty, { env, input: "tq", encoding: "utf8", timeout: 10000 });
    expect(result.status).toBe(0);
    return frames(result.stdout).at(-1);
  };
  const assertEmpty = () => {
    const output = run();
    expect(output).toContain("No performance samples match these filters.");
    expect(output).toContain("7/7 Performance");
  };
  assertEmpty();
  seedPerformanceStore(root, 1);
  expect(run(true)).toContain("Performance collection is off.");
  chmodSync(database(root), 0o000);
  if (process.getuid?.() !== 0) assertEmpty();
  chmodSync(database(root), 0o600);
  writeFileSync(database(root), "not a SQLite database");
  assertEmpty();
}));

for (const [entry, engine] of [[source, process.execPath], [built, "node"]] as const) {
  test(`${engine === "node" ? "Node bundle" : "Bun source"} snapshots match baseline bytes`, () => withStore(root => {
    seedPerformanceStore(root, 24);
    const suites = join(root, "caffeine", "performance", "suites");
    mkdirSync(suites);
    writeFileSync(join(suites, "suite-0.json"), JSON.stringify({
      suite: "suite-0", models: ["model-0000", "model-0006"], cases: ["case-0", "case-1", "case-2"], minRuns: 2,
    }));
    for (const [fixture, args] of [
      ["performance-snapshot.txt", ["--view", "performance"]],
      ["all-snapshot.txt", []],
    ] as const) {
      const result = spawnSync(engine, [entry, "--snapshot", ...args], {
        env: boardEnvironment(root), encoding: "utf8", timeout: 10000,
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(readFileSync(join(import.meta.dir, "fixtures", fixture), "utf8"));
      expect(result.stdout).toBe(stripVTControlCharacters(result.stdout));
    }
  }));
}

test("built board pages through 100,000 samples and accepts 1,000-character labels", () => withStore(root => {
  writePerformanceSamples(root, [sample({ id: "0", model: "model-0000" })]);
  const db = new DatabaseSync(database(root));
  try {
    const insert = db.prepare("INSERT INTO samples (id,data) VALUES (?,?)");
    db.exec("BEGIN");
    for (let i = 1; i < 100000; i++) {
      const id = String(i);
      insert.run(id, JSON.stringify(sample({ id, model: "model-" + String(i % 2000).padStart(4, "0") })));
    }
    db.exec("COMMIT");
    const run = (input: string, ...args: string[]) =>
      spawnSync("node", ["--import", shim, built, "--view", "performance", ...args], {
        env: boardEnvironment(root), input, encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024,
      });
    const limit = run("n".repeat(400) + "q");
    expect(limit.status).toBe(0);
    const label = "m".repeat(1000);
    insert.run("long", JSON.stringify(sample({ id: "long", model: label, category: label })));
    const long = run("nq", "--category", label);
    expect(long.status).toBe(0);
    expect(long.stdout).toContain("No performance samples match");
    expect(frames(limit.stdout).at(-1)).toContain("Page 334/334 · groups 1999–2000 of 2000");
  } finally {
    db.close();
  }
}), 45000);
