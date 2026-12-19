import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "bun:test";
import stringWidth from "string-width";
import { createWorkflow, saveWorkflow, step } from "@caffeine/core/workflow/engine";
import { boardFrame, colorEnabled, tokens } from "@caffeine/reporting/board-layout";
import { emptyBoard } from "@caffeine/reporting/board-view";
import { parseBlueprint } from "@caffeine/reporting/board-blueprint";
import { writeBoardRun } from "./board-fixtures.ts";

function scratch(check: (directory: string) => void | Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "board-cards-"));
    try {
      await check(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

function entry(home: string, ...args: string[]) {
  return board(home, "--view", "blueprint", ...args);
}

function board(home: string, ...args: string[]) {
  return boardWithStateHome(home, home, ...args);
}

function boardWithStateHome(home: string, stateHome: string | undefined, ...args: string[]) {
  const result = spawnSync("node", [
    join(import.meta.dirname, "../../../runtime/workflow/board.mjs"),
    ...args,
  ], { encoding: "utf8", timeout: 2_000, env: {
    PATH: process.env.PATH, HOME: home, NODE_NO_WARNINGS: "1", NO_COLOR: "1",
    ...(stateHome === undefined ? {} : { XDG_STATE_HOME: stateHome }),
  } });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.equal(result.stderr, "");
  assert.ok(!result.stdout.includes("\x1b"));
  return result.stdout;
}

function runs(root: string) {
  writeBoardRun(root, "a-passed", "end", [
    ["plan", "pass"], ["build", "pass"], ["checks", "pass"], ["review", "fail"],
    ["fix", "pass"], ["checks", "pass"], ["review", "pass"], ["build", "pass"],
    ["checks", "pass"], ["review", "pass"], ["deliver", "pass"],
  ]);
  writeBoardRun(root, "b-failed", "end", [
    ["plan", "pass"], ["build", "pass"], ["checks", "fail"], ["fix", "pass"], ["build", "fail"],
  ]);
  writeBoardRun(root, "c-current", "checks", [
    ["plan", "pass"], ["build", "pass"], ["checks", "pass"], ["review", "missing"],
  ]);
  mkdirSync(join(root, "d-unreadable"));
  writeFileSync(join(root, "d-unreadable", "paseo-state.json"), "private fixture data");
  mkdirSync(join(root, "ignored"));
}

test("built Blueprint shows each latest run state and counts recorded transitions", scratch(dir => {
  const root = join(dir, "runs");
  runs(root);
  const output = entry(dir, "--snapshot", "--runs", root);
  for (const [stage, squares] of [
    ["Plan", "■■■"], ["Build", "■⊠■"], ["Checks", "■⊠□"], ["Review", "■⊠"],
    ["Fix", "■■"], ["Deliver", "■"],
  ] as const) {
    assert.match(output, new RegExp(`│\\s*${stage} · ${squares.length} runs? ${squares}\\s*[│┤├]`));
  }
  assert.match(output, /Checks → Fix\s+fail\s+1\b/);
  assert.match(output, /Checks → Review\s+pass\s+4\b/);
  assert.match(output, /Review → Build\s+Next checkpoint\s+1\b/);
  assert.match(output, /3 local runs\s+.*1 run(?:s)? need(?:s)? review/);
  assert.match(output, /\[Needs review\]\s+d-unreadable/);
  assert.doesNotMatch(output, /private fixture data|\bignored\b/);
}));

test("unreadable state variants are listed without exposing contents", scratch(dir => {
  const contents = ["bad private content", "", '{"flow":', '{"flow":null}',
    '{"flow":{"stage":"plan","history":[null]}}', '{"flow":{"stage":1,"history":[]}}'];
  for (const [i, value] of contents.entries()) {
    const location = join(dir, "bad-" + i);
    mkdirSync(location);
    writeFileSync(join(location, "paseo-state.json"), value);
  }
  mkdirSync(join(dir, "bad-dir", "paseo-state.json"), { recursive: true });
  mkdirSync(join(dir, "bad-link"));
  symlinkSync("missing", join(dir, "bad-link", "paseo-state.json"));
  const longName = "unreadable-" + "x".repeat(120);
  mkdirSync(join(dir, longName, "paseo-state.json"), { recursive: true });
  const output = entry(dir, "--snapshot", "--runs", dir);
  assert.match(output, /0 local runs\s+.*9 runs need review/);
  const review = output.split("[Needs review]")[1] ?? "";
  for (const name of [...contents.map((_, i) => "bad-" + i), "bad-dir", "bad-link", longName])
    assert.ok(review.split(/\s+/).includes(name), name);
  assert.doesNotMatch(output, /bad private content|"flow"/);
}));

test("the default XDG root is used and missing, empty and non-directory roots are empty", scratch(dir => {
  const empty = join(dir, "empty");
  mkdirSync(empty);
  const file = join(dir, "file");
  writeFileSync(file, "");
  for (const root of [join(dir, "missing"), empty, file]) {
    assert.match(entry(dir, "--snapshot", "--runs", root), /0 local runs/);
  }
  assert.match(entry(dir, "--snapshot"), /0 local runs/);
  writeBoardRun(join(dir, "caffeine", "runs"), "default", "plan", []);
  assert.match(entry(dir), /1 local run\b/);
}));

test("cards adapt at supported widths and use the three shared tones", scratch(async dir => {
  runs(dir);
  const { readRunIndex } = await import("@caffeine/reporting/board-runs");
  const view = { ...emptyBoard(), runs: readRunIndex(dir) };
  const frame = (width: number, color: boolean, blueprint?: ReturnType<typeof parseBlueprint>) =>
    boardFrame(view, { file: "x" }, "Blueprint", width, 250, 0, color, "", blueprint).lines;
  for (const width of [40, 60, 99, 100, 120]) {
    const lines = frame(width, colorEnabled({ NO_COLOR: "1" }, 8));
    const panel = lines.findIndex(line => line.includes("[Stages]"));
    const card = lines.findIndex(line => line.includes("┌"));
    assert.ok(panel >= 0, String(width));
    if (width >= 100) assert.match(lines[panel]!, /┌.*\[Stages\]/);
    else if (width > 40) assert.ok(card >= 0 && card < panel && !lines[panel]!.includes("┌"));
    else {
      assert.equal(card, -1);
      assert.match(lines.join("\n"), /STAGE.*RUNS/);
      assert.match(lines.join("\n"), /Checks[^\n]*\b3\b/);
    }
    assert.ok(lines.every(line => stringWidth(line) < width && !line.includes("\x1b")));
  }
  const colored = frame(120, true).filter(line => line.includes("│")).join("\n");
  for (const square of [tokens.success("■"), tokens.error("⊠"), tokens.accent("□")])
    assert.ok(colored.includes(square), square);
  // This wide graph fits the frame but cannot share it with the panel.
  const wide = parseBlueprint(JSON.stringify({
    schemaVersion: 1, roles: { owner: "Owner" },
    stages: {
      start: { label: "Start", roles: ["owner"], next: { one: "pass", two: "fail", three: "missing" } },
      ...Object.fromEntries(["one", "two", "three"].map(id =>
        [id, { label: `Wide stage label ${id}`, roles: ["owner"] }])),
    },
  }), "wide");
  const stacked = frame(100, false, wide);
  const panel = stacked.findIndex(line => line.includes("[Stages]"));
  assert.ok(stacked.slice(0, panel).some(line => line.includes("┌")));
  assert.doesNotMatch(stacked[panel]!, /┌/);
}));

function tree(path: string): unknown {
  const stat = lstatSync(path);
  return [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs,
    stat.isDirectory() ? readdirSync(path).sort().map(name => [name, tree(join(path, name))]) : null];
}

test("default, explicit and symlink runs roots stay unchanged with snapshots and pinned progress", scratch(dir => {
  const root = join(dir, "caffeine", "runs");
  runs(root);
  const pinned = join(root, "c-current");
  const flow = createWorkflow({ checkpoints: ["one"], requiredChecks: [], runtime: "paseo", target: "local" });
  saveWorkflow(pinned, step(flow, "pass"));
  const alias = join(dir, "alias");
  symlinkSync(root, alias);
  const before = tree(root);
  const aliasBefore = tree(alias);
  for (const args of [[], ["--snapshot", "--runs", root], ["--snapshot", "--runs", alias, "--run", pinned]]) {
    const output = entry(dir, ...args);
    assert.deepEqual(tree(root), before);
    assert.deepEqual(tree(alias), aliasBefore);
    if (args.includes("--run")) {
      assert.match(output, /● Build · 3/);
      assert.match(output, /✓ Plan · 3/);
    }
  }
}));

test("custom blueprint indexes constructor as a stage and shows unreached stages", scratch(dir => {
  writeBoardRun(join(dir, "runs"), "custom", "constructor", []);
  const file = join(dir, "custom.yaml");
  writeFileSync(file, `schemaVersion: 1
roles: { owner: Owner }
stages:
  constructor: { label: Constructor stage, roles: [owner], next: { unused: custom edge } }
  unused: { label: Unused stage, roles: [owner] }
`);
  const output = entry(dir, "--blueprint", file, "--runs", join(dir, "runs"));
  assert.match(output, /Constructor stage · 1/);
  assert.match(output, /□/);
  assert.match(output, /Unused stage · 0/);
  assert.match(output, /custom edge\s+0/);
}));

test("built board handles bounded and beyond-bounds runs and labels", scratch(dir => {
  const root = join(dir, "runs");
  const file = join(dir, "large.yaml");
  const ids = Array.from({ length: 50 }, (_, i) => "stage-" + i);
  const events = ids.map((id): [string, string] => [id, "pass"]);
  const blueprint = (length: number) => JSON.stringify({
    schemaVersion: 1, roles: { owner: "Owner" },
    stages: Object.fromEntries(ids.map((id, i) => [id, {
      label: (id + " ").padEnd(i === 0 ? length : 200, "x"), roles: ["owner"],
      ...(ids[i + 1] ? { next: { [ids[i + 1]!]: "pass" } } : {}),
    }])),
  });
  for (let i = 0; i < 200; i++) writeBoardRun(root, String(i), "end", events);
  writeFileSync(file, blueprint(200));
  const output = entry(dir, "--snapshot", "--runs", root, "--blueprint", file);
  assert.match(output, /200 local runs/);
  assert.equal((output.match(/\b200\s+■/g) ?? []).length, 50);
  const summaries = [...output.split("200 local runs")[0]!.matchAll(/(■+)(?:\+(\d+))?/g)];
  assert.equal(summaries.length, 50);
  for (const [, visible, hidden] of summaries) assert.equal(visible!.length + Number(hidden ?? 0), 200);
  assert.ok(output.split("\n").every(line => stringWidth(line) <= 112));
  for (let i = 200; i < 1000; i++) writeBoardRun(root, String(i), "end", []);
  writeFileSync(file, blueprint(10000));
  assert.match(entry(dir, "--snapshot", "--runs", root, "--blueprint", file), /1000 local runs/);
}));

test("overflow totals stay exact when the hidden count gains a digit", scratch(async dir => {
  for (let i = 0; i < 24; i++) writeBoardRun(dir, String(i), "end", [["plan", "pass"]]);
  const { readRunIndex } = await import("@caffeine/reporting/board-runs");
  const view = { ...emptyBoard(), runs: readRunIndex(dir) };
  for (const width of [40, 120]) {
    const lines = boardFrame(view, { file: "x" }, "Blueprint", width, 200, 0, false).lines;
    const match = lines.join("\n").match(/(■+)\+(\d+)/);
    assert.ok(match);
    assert.equal(match[1]!.length + Number(match[2]), 24);
  }
}));

function makeFifo(path: string) {
  const result = spawnSync("mkfifo", [path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || String(result.error));
}

const readerViews = ["explicit", "default", "pinned", "custom", "all pages"] as const;
for (const view of readerViews) {
  test(`runs reader skips a FIFO symlink with ${view} settings`, scratch(dir => {
    const root = join(dir, "caffeine", "runs");
    const sibling = writeBoardRun(root, "good", "plan", []);
    const blocked = join(root, "blocked");
    mkdirSync(blocked);
    makeFifo(join(blocked, "pipe"));
    symlinkSync("pipe", join(blocked, "paseo-state.json"));
    const blueprint = join(dir, "custom.yaml");
    writeFileSync(blueprint, `schemaVersion: 1
roles: { owner: Owner }
stages: { plan: { label: Custom plan, roles: [owner] } }
`);
    saveWorkflow(sibling, createWorkflow({ checkpoints: ["one"], requiredChecks: [], runtime: "paseo", target: "local" }));
    const before = tree(root);
    const args = view === "explicit" ? ["--runs", root]
      : view === "pinned" ? ["--run", sibling] : view === "custom" ? ["--blueprint", blueprint] : [];
    const output = view === "all pages" ? board(dir, "--snapshot") : entry(dir, "--snapshot", ...args);
    assert.match(output, /1 local run · 1 run needs review/);
    assert.match(output, /\[Needs review\]\s+blocked/);
    if (view === "pinned") assert.match(output, /● Plan · 1 run □/);
    if (view === "custom") assert.match(output, /Custom plan · 1 run □/);
    if (view === "all pages") assert.match(output, /\[Performance\]/);
    assert.deepEqual(tree(root), before);
  }));
}

test("runs reader handles state links to directories and regular files", scratch(dir => {
  const root = join(dir, "runs");
  const good = writeBoardRun(root, "good", "plan", []);
  const linked = join(root, "linked");
  const bad = join(root, "bad");
  mkdirSync(linked);
  mkdirSync(bad);
  symlinkSync(join(good, "paseo-state.json"), join(linked, "paseo-state.json"));
  symlinkSync(good, join(bad, "paseo-state.json"));
  const output = entry(dir, "--snapshot", "--runs", root);
  assert.match(output, /2 local runs · 1 run needs review/);
  assert.match(output, /\[Needs review\]\s+bad/);
  assert.match(output, /Plan · 2 runs □□/);
}));

test("runs reader uses the same physical root through symlinks and parent components", scratch(dir => {
  const root = join(dir, "host", "runs");
  writeBoardRun(root, "good", "plan", []);
  mkdirSync(join(root, "bad"));
  writeFileSync(join(root, "bad", "paseo-state.json"), "");
  mkdirSync(join(dir, "host", "sub"));
  const alias = join(dir, "alias");
  const direct = join(dir, "direct");
  symlinkSync(join(dir, "host", "sub"), alias);
  symlinkSync(root, direct);
  const before = tree(root);
  const control = entry(dir, "--snapshot", "--runs", root);
  assert.match(control, /1 local run · 1 run needs review/);
  assert.match(control, /\[Needs review\]\s+bad/);
  assert.equal(entry(dir, "--snapshot", "--runs", direct), control);
  assert.equal(entry(dir, "--snapshot", "--runs", alias + "/../runs"), control);
  assert.deepEqual(tree(root), before);
}));

test("runs reader follows symlinks before parent components in the default state home", scratch(dir => {
  const physical = join(dir, "host");
  const sub = join(physical, "sub");
  mkdirSync(sub, { recursive: true });
  const alias = join(dir, "alias");
  symlinkSync(sub, alias);
  writeBoardRun(join(physical, "caffeine", "runs"), "good", "plan", []);
  const control = entry(physical, "--snapshot");
  assert.match(control, /1 local run/);
  assert.equal(entry(alias + "/..", "--snapshot"), control);
}));

test("runs reader resolves HOME before appending the default state path", scratch(dir => {
  const physical = join(dir, "host");
  const sub = join(physical, "sub");
  mkdirSync(sub, { recursive: true });
  const alias = join(dir, "alias");
  symlinkSync(sub, alias);
  const root = join(physical, ".local", "state", "caffeine", "runs");
  const pinned = writeBoardRun(root, "good", "plan", []);
  mkdirSync(join(root, "bad"));
  writeFileSync(join(root, "bad", "paseo-state.json"), "");
  saveWorkflow(pinned, createWorkflow({ checkpoints: ["one"], requiredChecks: [], runtime: "paseo", target: "local" }));
  const blueprint = join(dir, "custom.yaml");
  writeFileSync(blueprint, `schemaVersion: 1
roles: { owner: Owner }
stages: { plan: { label: Custom plan, roles: [owner] } }
`);
  const before = tree(root);
  for (const [args, label] of [
    [["--view", "blueprint"], "Plan"],
    [["--view", "blueprint", "--run", pinned], "● Plan"],
    [["--view", "blueprint", "--blueprint", blueprint], "Custom plan"],
    [[], "Plan"],
  ] as const) {
    const control = boardWithStateHome(physical, undefined, "--snapshot", ...args);
    const output = boardWithStateHome(alias + "/..", undefined, "--snapshot", ...args);
    for (const snapshot of [control, output]) {
      assert.ok(snapshot.includes(label + " · 1 run □"), snapshot);
      assert.match(snapshot, /1 local run · 1 run needs review/);
      assert.match(snapshot, /\[Needs review\]\s+bad/);
    }
    assert.equal(output, control);
  }
  assert.deepEqual(tree(root), before);
}));

test("runs reader exits cleanly for unusual HOME and XDG_STATE_HOME values", scratch(dir => {
  const sub = join(dir, "x");
  mkdirSync(sub);
  const relativeHome = relative(process.cwd(), dir);
  for (const [home, stateHome] of [
    [relativeHome, undefined],
    [dir + "/", undefined],
    [dir + "/x/./..", undefined],
    [join(dir, "missing-home"), undefined],
    [dir, relativeHome],
    [dir, join(dir, "missing-state")],
    [dir, dir + "/x/.."],
  ] as const) {
    boardWithStateHome(home, stateHome, "--snapshot", "--view", "blueprint");
  }
}));

test("runs reader treats a FIFO or a plain file as an empty root", scratch(dir => {
  const fifo = join(dir, "fifo");
  const file = join(dir, "file");
  const root = join(dir, "runs");
  makeFifo(fifo);
  writeFileSync(file, "");
  writeBoardRun(root, "good", "plan", []);
  assert.match(entry(dir, "--snapshot", "--runs", root), /1 local run/);
  for (const path of [fifo, file])
    assert.match(entry(dir, "--snapshot", "--runs", path), /0 local runs/);
}));

test.skipIf(process.getuid?.() === 0)("runs reader handles inaccessible default root lookup", scratch(dir => {
  mkdirSync(join(dir, "caffeine"));
  const legacy = join(dir, "coffee-bean");
  const root = join(legacy, "runs");
  writeBoardRun(root, "good", "plan", []);
  const pinned = writeBoardRun(join(dir, "controls"), "pinned", "plan", []);
  saveWorkflow(pinned, createWorkflow({ checkpoints: ["one"], requiredChecks: [], runtime: "paseo", target: "local" }));
  const blueprint = join(dir, "custom.yaml");
  writeFileSync(blueprint, `schemaVersion: 1
roles: { owner: Owner }
stages: { plan: { label: Custom plan, roles: [owner] } }
`);
  assert.match(entry(dir, "--snapshot"), /1 local run/);
  chmodSync(legacy, 0o000);
  try {
    for (const args of [
      ["--view", "blueprint"], ["--view", "blueprint", "--run", pinned],
      ["--view", "blueprint", "--blueprint", blueprint], [],
    ]) {
      assert.match(board(dir, "--snapshot", ...args), /0 local runs/);
    }
  } finally {
    chmodSync(legacy, 0o700);
  }
  assert.match(entry(dir, "--snapshot"), /1 local run/);
}));
