import assert from "node:assert/strict";
import { test } from "bun:test";
import { boardFrame, snapshot } from "@caffeine/reporting/board-layout";
import { emptyBoard } from "@caffeine/reporting/board-view";
import { parseBlueprint } from "@caffeine/reporting/board-blueprint";
import { createWorkflow } from "@caffeine/core/workflow/engine";
import { render } from "lovely-mermaid";
import { graphCandidateFits, renderGraph } from "@caffeine/reporting/board-graph";
import { defaultBlueprint } from "@caffeine/reporting/board-blueprint";
import { Chalk } from "chalk";
import stringWidth from "string-width";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Blueprint graph preserves all default labels", () => {
  const output = snapshot(emptyBoard(), { file: "x" }, false, undefined, "Blueprint");
  assert.doesNotMatch(output, /STAGE\s+OWNER/);
  for (const label of ["Plan", "Build", "Checks", "Review", "Fix", "Deliver", "Final pass", "missing", "Next checkpoint"]) assert.ok(output.includes(label), label);
  const drawing = output.split("\n\n  Plan · Planner")[0]!;
  assert.equal((drawing.match(/\bpass\b/g) ?? []).length, 5);
  assert.equal((drawing.match(/\bfail\b/g) ?? []).length, 1);
  assert.ok(output.includes("Plan · Planner"));
  assert.match(output, /Plan.*Build.*Checks.*Review.*Next checkpoint.*Build/s);
  assert.ok(output.includes("Deliver · Coordinator · Reviewed local change or authorized PR"));
  // Reverse the input so the adapter's first candidate is the known lossy
  // declared-order rendering. It must continue to the intact candidate.
  const ids = Object.keys(defaultBlueprint.stages);
  const nodes = ids.map(id => ({ text: defaultBlueprint.stages[id]!.label }));
  const edges = ids.flatMap(id => Object.entries(defaultBlueprint.stages[id]!.next ?? {}).map(([target, label]) => ({ from: ids.indexOf(id), to: ids.indexOf(target), label })));
  const art = renderGraph(nodes, edges.reverse(), 112);
  assert.ok(art?.map(row => row.spans.map(span => span.text).join("")).join("\n").includes("missing"), "missing edge label");
});

test("the candidate verifier rejects a missing label in declared-order LR", () => {
  const ids = Object.keys(defaultBlueprint.stages);
  const nodes = ids.map(id => ({ text: defaultBlueprint.stages[id]!.label }));
  const edges = ids.flatMap(id => Object.entries(defaultBlueprint.stages[id]!.next ?? {}).map(([target, label]) => ({ from: ids.indexOf(id), to: ids.indexOf(target), label })));
  const source = ["flowchart LR", ...nodes.map((node, i) => `n${i}["${node.text}"]`), ...edges.map(edge => `n${edge.from} -->|"${edge.label}"| n${edge.to}`)].join("\n");
  const art = render(source)!;
  assert.ok(!art.plain.join("\n").includes("missing"));
  assert.equal(graphCandidateFits(art, nodes, edges, 112), false);
});

test("verification counts duplicate node texts and distinct target-label pairs", () => {
  const art = render('flowchart LR\nn0["Same"]\nn1["Same"]\nn0 -->|"Final pass"| n1')!;
  const nodes = [{ text: "Same" }, { text: "Same" }];
  const edges = [{ from: 0, to: 1, label: "Final pass" }];
  assert.equal(graphCandidateFits(art, nodes, edges, 112), true);
  assert.equal(graphCandidateFits(art, [...nodes, { text: "Same" }], edges, 112), false);
  assert.equal(graphCandidateFits(art, nodes, [...edges, { from: 0, to: 0, label: "pass" }], 112), false);
  assert.equal(graphCandidateFits(art, nodes, [...edges, { from: 0, to: 0, label: "Final pass" }], 112), false);
  assert.equal(graphCandidateFits(art, nodes, [...edges, { from: 1, to: 1, label: "Final pass" }], 112), true);
});

test("verification rejects art whose reported width undercounts a terminal glyph", () => {
  const art = render('flowchart LR\nn0["☰"]')!;
  assert.equal(art.width, 5);
  assert.ok(art.plain.some(row => stringWidth(row) > art.width));
  assert.equal(graphCandidateFits(art, [{ text: "☰" }], [], 5), false);
});

test("Blueprint run marks only the active stage and current checkpoint history", () => {
  const view = emptyBoard();
  const flow = createWorkflow({ checkpoints: ["one"], requiredChecks: [], runtime: "paseo", target: "local" });
  flow.blueprint.stages.checks!.check = "lint suite";
  flow.stage = "review";
  flow.history = ["plan", "build", "checks"].map(stage => ({ checkpoint: "one", round: 1, stage, outcome: "pass" as const }));
  flow.history.push({ checkpoint: "one", round: 1, stage: "fix", outcome: "fail" });
  view.workflow = flow;
  const output = snapshot(view, { file: "x" }, false, undefined, "Blueprint");
  assert.doesNotMatch(output, /STAGE\s+OWNER/);
  assert.equal((output.match(/●/g) ?? []).length, 1);
  for (const label of ["● Review", "✓ Plan", "✓ Build", "✓ Checks", "! Fix"]) assert.ok(output.includes(label), label);
  assert.ok(output.includes("End"));
  assert.doesNotMatch(output, /[●✓!] End/);
  assert.ok(output.includes("Review · review · pass → Deliver · fail → Fix · missing → Review"));
  assert.ok(output.includes("Checks · coordinator-long · lint suite"));
  assert.ok(output.includes("Deliver · coordinator-long · pass → End"));
  assert.ok(!output.includes("● Review · review"));
  const palette = new Chalk({ level: 1 });
  const color = boardFrame(view, { file: "x" }, "Blueprint", 200, 60, 0, true).lines.join("\n");
  for (const [label, style] of [["● Review", palette.cyan], ["✓ Plan", palette.green], ["✓ Build", palette.green], ["✓ Checks", palette.green], ["! Fix", palette.red]] as const) {
    assert.ok(color.includes(style(label)), label);
  }
  assert.ok(!color.includes(palette.cyan("Deliver")) && !color.includes(palette.green("End")));
  assert.ok(!boardFrame(view, { file: "x" }, "Blueprint", 200, 60, 0, false).lines.join("\n").includes("\x1b"));
  const narrow = boardFrame(view, { file: "x" }, "Blueprint", 20, 100, 0, false).lines.join("\n");
  assert.match(narrow, /STAGE/);
  assert.ok(!narrow.includes("Plan · plan"));
  assert.ok(!output.includes("\x1b"));
  flow.stage = "end";
  assert.doesNotMatch(snapshot(view, { file: "x" }, false, undefined, "Blueprint"), /●/);
});

test("the saved-run table and graph colour failed stages", () => {
  const view = emptyBoard();
  const flow = createWorkflow({ checkpoints: ["one"], requiredChecks: [], runtime: "paseo", target: "local" });
  flow.stage = "fix";
  flow.history = ["plan", "build"].map(stage => ({ checkpoint: "one", round: 1, stage, outcome: "pass" as const }));
  flow.history.push({ checkpoint: "one", round: 1, stage: "checks", outcome: "fail" as const });
  view.workflow = flow;
  const palette = new Chalk({ level: 1 });
  const table = boardFrame(view, { file: "x" }, "Blueprint", 30, 80, 0, true).lines.join("\n");
  assert.match(table, /STAGE/);
  // Active, passed and failed stages use the shared palette.
  assert.ok(table.includes(palette.cyan("● Fix")), "active");
  assert.ok(table.includes(palette.green("✓ Plan")) && table.includes(palette.green("✓ Build")), "passed");
  assert.ok(table.includes(palette.red("! Checks")), "failed");
  const graph = boardFrame(view, { file: "x" }, "Blueprint", 200, 80, 0, true).lines.join("\n");
  assert.doesNotMatch(graph, /STAGE/);
  assert.ok(graph.includes(palette.red("! Checks")) && graph.includes(palette.cyan("● Fix")));
});

test("frames retain the existing table at narrow widths and fit the graph at 120", () => {
  const expected: Record<number, string[]> = {
    40: ["STAGE      OWNER / HANDOFF", "Plan       Planner · pass → Build", "Build      Implementer · pass → Checks", "Checks     Coordinator · pass → Review", "           · fail → Fix", "Review     Independent reviewers ·", "           Final pass → Deliver · fail", "           → Fix · missing → Review ·", "           Next checkpoint → Build", "Fix        Implementer · pass → Checks", "Deliver    Coordinator · Reviewed local", "           change or authorized PR"],
    60: ["STAGE      OWNER / HANDOFF", "Plan       Planner · pass → Build", "Build      Implementer · pass → Checks", "Checks     Coordinator · pass → Review · fail → Fix", "Review     Independent reviewers · Final pass → Deliver", "           · fail → Fix · missing → Review · Next", "           checkpoint → Build", "Fix        Implementer · pass → Checks", "Deliver    Coordinator · Reviewed local change or", "           authorized PR"],
    80: ["STAGE      OWNER                  HANDOFF", "Plan       Planner                pass → Build", "Build      Implementer            pass → Checks", "Checks     Coordinator            pass → Review · fail → Fix", "Review     Independent reviewers  Final pass → Deliver · fail → Fix ·", "                                  missing → Review · Next checkpoint →", "                                  Build", "Fix        Implementer            pass → Checks", "Deliver    Coordinator            Reviewed local change or authorized PR"],
  };
  for (const columns of [40, 60, 80, 120]) {
    const width = columns - 1 - (columns >= 42 ? 4 : 0);
    const lines = boardFrame(emptyBoard(), { file: "x" }, "Blueprint", columns, 50, 0, false).lines.map(line => columns >= 42 ? line.slice(2) : line);
    assert.ok(lines.every(line => stringWidth(line) <= width));
    if (columns !== 120) {
      const start = lines.findIndex(line => line.startsWith("STAGE"));
      assert.deepEqual([lines[start], ...lines.slice(start + 1, start + expected[columns]!.length)], expected[columns]);
      assert.ok(!lines.includes("Plan · Planner"));
    } else {
      const text = lines.join("\n");
      assert.doesNotMatch(text, /STAGE\s+OWNER/);
      for (const label of ["Plan", "Build", "Checks", "Review", "Fix", "Deliver", "pass", "fail", "missing", "Final pass", "Next checkpoint"]) assert.ok(text.includes(label), label);
      assert.ok(lines.some(line => line.startsWith("Plan · Planner · pass → Build")));
    }
  }
});

test("unusual labels and narrow frames retain all information through the fallback", () => {
  const blueprint = parseBlueprint(`schemaVersion: 1
roles: { owner: Owner }
stages:
  graph:
    label: 'Quoted " | [x] <b> # 漢字'
    roles: [owner]
    next: { graph: 'again', class: 'again' }
  class:
    label: 'Other \`stage\`'
    roles: [owner]
  end:
    label: Orphan
    roles: [owner]
`, "fixture");
  const view = emptyBoard();
  const output = snapshot(view, { file: "x" }, false, blueprint, "Blueprint");
  for (const label of ['Quoted " | [x] <b> # 漢字', 'Other `stage`', "Orphan"]) assert.ok(output.includes(label), label);
  assert.equal((output.match(/again/g) ?? []).length, 2);
  for (const width of [40, 60, 80, 120]) {
    const lines = boardFrame(view, { file: "x" }, "Blueprint", width, 100, 0, false, "", blueprint).lines;
    assert.ok(lines.every(line => !line.includes("\x1b")));
  }
});

test("a small custom blueprint renders a graph without terminal escapes", () => {
  const blueprint = parseBlueprint(`schemaVersion: 1
roles: { owner: Owner }
stages:
  graph: { label: Build, roles: [owner], tone: running, summary: Caller blueprint, next: { end: done } }
  end: { label: Ready, roles: [owner] }
`, "fixture");
  const view = emptyBoard();
  const output = snapshot(view, { file: "x" }, false, blueprint, "Blueprint");
  assert.doesNotMatch(output, /STAGE\s+OWNER/);
  assert.ok(!output.includes("\x1b"));
  for (const label of ["Build", "Ready", "done"]) assert.ok(output.includes(label));
  assert.ok(output.includes("Build · Owner · Caller blueprint · done → Ready"));
  const color = boardFrame(view, { file: "x" }, "Blueprint", 120, 30, 0, true, "", blueprint).lines.join("\n");
  assert.ok(color.includes("\x1b[36m"));
  assert.ok(color.includes(new Chalk({ level: 1 }).dim("Build · Owner · Caller blueprint · done → Ready")));
});

test("legend wraps stage details at each supported frame width", () => {
  const blueprint = parseBlueprint(`schemaVersion: 1
roles: { owner: Long owner name }
stages:
  graph: { label: A, roles: [owner], summary: A long description that needs wrapping across narrow frames, next: { end: go } }
  end: { label: B, roles: [owner] }
`, "legend");
  for (const columns of [40, 60, 80, 120]) {
    const width = columns - 1 - (columns >= 42 ? 4 : 0);
    const lines = boardFrame(emptyBoard(), { file: "x" }, "Blueprint", columns, 60, 0, false, "", blueprint).lines.map(line => columns >= 42 ? line.slice(2) : line);
    assert.ok(lines.every(line => stringWidth(line) <= width && !line.includes("\x1b")));
    assert.ok(lines.some(line => line.startsWith("A · Long owner name ·")));
    assert.ok(lines.some(line => line.startsWith("B · Long owner name")));
    assert.ok(!lines.some(line => line.startsWith("STAGE")));
  }
});

test("single and parallel-edge graphs retain labels or decline the layout", () => {
  const single = parseBlueprint('schemaVersion: 1\nroles: { owner: Owner }\nstages: { end: { label: Only, roles: [owner] } }', "single");
  assert.ok(snapshot(emptyBoard(), { file: "x" }, false, single, "Blueprint").includes("Only"));
  const nodes = [{ text: "Start" }, { text: "End" }];
  const edges = [{ from: 0, to: 1, label: "first" }, { from: 0, to: 1, label: "second" }];
  const art = renderGraph(nodes, edges, 112);
  if (art) for (const label of ["Start", "End", "first", "second"]) assert.ok(art.map(row => row.spans.map(span => span.text).join("")).join("\n").includes(label));
});

test("custom edge labels survive as graph text or in the fallback table", () => {
  for (const label of ['say "hi"', "pipe|mark", "[brackets]", "`tick`", "<b>", "#", "漢字"]) {
    const blueprint = parseBlueprint(`schemaVersion: 1
roles: { owner: Owner }
stages:
  graph:
    label: Start
    roles: [owner]
    next: { end: ${JSON.stringify(label)} }
  end: { label: Finish, roles: [owner] }
`, "symbols");
    const output = snapshot(emptyBoard(), { file: "x" }, false, blueprint, "Blueprint");
    assert.ok(output.includes(label), label);
  }
});

test("piped blueprint entry point honors the environment and command line", () => {
  const dir = mkdtempSync(join(tmpdir(), "board-graph-entry-"));
  try {
    const path = join(dir, "blueprint.yml");
    writeFileSync(path, 'schemaVersion: 1\nroles: { owner: Owner }\nstages:\n  graph: { label: Start, roles: [owner], next: { end: done } }\n  end: { label: Finish, roles: [owner] }\n');
    const run = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, ["packages/reporting/src/board-main.ts", "--snapshot", "--view", "blueprint", ...args], { encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: dir, ...env } });
    const normal = run([]);
    assert.equal(normal.status, 0, normal.stderr);
    assert.ok(normal.stdout.includes("missing") && normal.stdout.includes("┌") && !normal.stdout.includes("\x1b"));
    const fromEnv = run([], { CAFFEINE_BOARD_BLUEPRINT: path });
    const fromArg = run(["--blueprint", path]);
    assert.equal(fromEnv.status, 0, fromEnv.stderr);
    assert.equal(fromArg.status, 0, fromArg.stderr);
    assert.equal(fromEnv.stdout, fromArg.stdout);
    for (const label of ["Start", "Finish", "done", "┌"]) assert.ok(fromArg.stdout.includes(label));
    assert.ok(!fromArg.stdout.includes("\x1b"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("graph state colours labels while borders stay muted", () => {
  const blueprint = parseBlueprint(`schemaVersion: 1
roles: { owner: Owner }
stages:
  graph: { label: Started, roles: [owner], tone: running, next: { end: done } }
  end: { label: Passed, roles: [owner], tone: ready }
`, "fixture");
  const output = boardFrame(emptyBoard(), { file: "x" }, "Blueprint", 120, 40, 0, true, "", blueprint).lines.join("\n");
  const palette = new Chalk({ level: 1 });
  assert.ok(output.includes(palette.cyan("Started")));
  assert.ok(output.includes(palette.green("Passed")));
  const esc = String.fromCharCode(27);
  assert.doesNotMatch(output, new RegExp(esc + "\\[(?:36|32)m[^" + esc + "]*[┌─┐│└┘]"));
  assert.ok(output.includes(esc + "[90m"));
});

test("Open Factory preview follows start and retains worker labels, summaries and conditional edges", () => {
  const graph = {
    worker: "coordinator-long", start: { to: "inspect" },
    "x-caffeine": {roles: {review: "Reviewer"}},
    stages: {
      report: {worker: "coordinator-long", prompt: "Report", to: "end"},
      inspect: {
        worker: "review", displayName: "Inspect", description: "Review evidence",
        "x-caffeine": {tone: "review"}, prompt: "Inspect the result",
        to: [{stage: "report", when: "pass"}, {stage: "report", when: "fail"}],
      },
    },
  };
  const preview = (value: unknown) => parseBlueprint(JSON.stringify(value), "input.yaml");
  const config = preview(graph);
  assert.deepEqual(Object.keys(config.stages), ["inspect", "report"]);
  assert.equal(config.roles.review, "Reviewer");
  assert.equal(config.stages.report?.next?.end, "Next");
  const output = snapshot(emptyBoard(), { file: "input.yaml" }, false, config, "Blueprint");
  assert.match(output, /Next → End/);
  assert.equal(config.roles["coordinator-long"], "coordinator-long");
  assert.deepEqual(config.stages.inspect, {
    label: "Inspect", roles: ["review"], tone: "review", summary: "Review evidence",
    next: {report: "pass / fail"},
  });
  for (const schemaVersion of ["0.1", "0.2.0"])
    assert.deepEqual(preview({schemaVersion, blueprint: graph}), config);
  assert.throws(() => preview({schemaVersion: 0.1, blueprint: graph}), /schemaVersion/);
  assert.throws(() => preview({...graph, start: {to: "end"}}), /start stage/);
  assert.throws(() => preview({...graph, stages: {inspect: graph.stages.inspect}}), /unknown stage/);
  assert.throws(() => preview({...graph, extends: "team/review"}), /extends/);
});
