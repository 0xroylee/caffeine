import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import stringWidth from "string-width";
import { saveProgress } from "@caffeine/core/checkpoints";
import { defaultBlueprint, parseBlueprint } from "@caffeine/reporting/board-blueprint";
import { data, sample } from "./board-fixtures.ts";
import { boardFrame, colorEnabled, pages, snapshot, tokens } from "@caffeine/reporting/board-layout";
import { emptyBoard, loadLocalProgress, type Thread } from "@caffeine/reporting/board-view";

const escape = String.fromCharCode(27);
const policy = { file: "policy", defaults: { builder: ["fixture-skill"] } };
const thread = (n: number): Thread => ({ root: `root-${n}`, boardId: `${n}`, title: `Thread ${n}`, issue: null, confirmed: 0, briefSent: 0, boardConfirmed: 0, state: "running", runId: null, pr: null, reason: null });

test("board pages share tabs, sections, footer and plain snapshots", () => {
  const view = emptyBoard();
  view.threads = [thread(1)]; view.selected = view.threads[0]!;
  view.events = [{ source: "Board", time: 0, text: "event fixture" }];
  for (const width of [60, 120]) for (const page of pages) {
    const frame = boardFrame(view, policy, page, width, 80, 0, false).lines.join("\n");
    assert.ok(frame.includes(`${pages.indexOf(page) + 1}/7 ${page}`));
    assert.ok(frame.includes("default blueprint"));
    assert.doesNotMatch(frame, new RegExp(escape));
    assert.ok(!snapshot(view, policy, false, undefined, page).includes("\x1b"));
    if (width === 120) assert.ok(frame.includes(`[${pages.indexOf(page) + 1} ${page}]`));
  }
  const workers = snapshot(view, policy, false, undefined, "Workers");
  for (const value of ["[Roles]", "coordinator-long", "Coordinator", "[Agents]"]) assert.ok(workers.includes(value), value);
  assert.ok(snapshot(view, policy, false, undefined, "Skills").includes("fixture-skill"));
  assert.ok(snapshot(view, policy, false, undefined, "Activity").includes("event fixture"));
});

test("table tokens clip without breaking words at supported widths", () => {
  const view = emptyBoard();
  view.events = [{ source: "Board", time: 0, text: "supercalifragilisticexpialidociousrepeat supercalifragilisticexpialidociousrepeat" }];
  for (const width of [40, 60, 80, 120]) {
    const lines = boardFrame(view, policy, "Activity", width, 80, 0, false).lines;
    assert.ok(!lines.some(line => line.includes("expialidociousrepeat") && !line.includes("supercalifragilistic")), `${width}`);
    if (width <= 60) assert.ok(lines.some(line => line.includes("…")));
  }
  assert.ok(boardFrame(view, policy, "Workers", 80, 80, 0, false).lines.some(line => line.includes("coordinator-long")));
});

test("thread selection and scroll count remain visible", () => {
  const view = emptyBoard(); view.threads = Array.from({ length: 30 }, (_, i) => thread(i)); view.selected = view.threads[14]!;
  const output = boardFrame(view, policy, "Threads", 80, 15, 0, false).lines.join("\n");
  assert.match(output, /›\s+Thread 14/); assert.match(output, /\(15\/30\)/);
});

test("all colour codes come from shared display tokens", () => {
  const allowed = new Set(Object.values(tokens).flatMap(style => [...style("X").matchAll(new RegExp(escape + "\\[([\\d;]+)m", "g"))].map(m => m[1])));
  const view = emptyBoard(); view.threads = [thread(1)]; view.selected = view.threads[0]!;
  for (const page of pages) for (const match of boardFrame(view, policy, page, 120, 80, 0, true).lines.join("\n").matchAll(new RegExp(escape + "\\[([\\d;]+)m", "g"))) assert.ok(allowed.has(match[1]!), `${page}: ${match[1]}`);
});

test("snapshot entry stays plain with colour-disabled environments", () => {
  for (const env of [{ NO_COLOR: "1" }, { TERM: "dumb" }, {}]) {
    const result = spawnSync(process.execPath, [import.meta.resolveSync("@caffeine/lark/board-main"), "--snapshot"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: "/tmp", ...env } });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, new RegExp(escape));
  }
});

test("colours are declared only in shared tokens", () => {
  const source = readFileSync(new URL("../../../packages/reporting/src/board-layout.ts", import.meta.url), "utf8");
  const afterTokens = source.slice(source.indexOf("type Tone ="));
  assert.doesNotMatch(afterTokens, /\bchalk\./);
});

test("colour enablement follows terminal environment and depth", () => {
  assert.equal(colorEnabled({ NO_COLOR: "1" }, 4), false);
  assert.equal(colorEnabled({ TERM: "dumb" }, 4), false);
  assert.equal(colorEnabled({}, 1), false);
  assert.equal(colorEnabled({ TERM: "xterm" }, 4), true);
  assert.equal(colorEnabled({ NO_COLOR: "" }, 4), true);
});

test("populated pages preserve fixture values, section indentation and footer at both widths", () => {
  const dir = mkdtempSync(join(tmpdir(), "board-design-"));
  try {
    saveProgress(dir, data);
    const view = emptyBoard();
    loadLocalProgress(view, dir);
    view.threads = [thread(1), thread(2)]; view.selected = view.threads[0]!;
    view.events = [{ source: "Board", time: 0, text: "Confirmed fixture" }];
    view.workers = [{ role: "Coordinator", id: "lead" }];
    view.agents = [{ title: "lead", id: "lead", provider: "pi", status: "idle" }];
    view.herdr = { panes: [{ role: "Coordinator", pane: "w1234567:p98765", status: "working" }] };
    view.performance = { samples: [sample()], filters: "all samples" };
    const expected: Record<(typeof pages)[number], string[]> = {
      Blueprint: Object.values(defaultBlueprint.stages).map(stage => stage.label),
      Threads: view.threads.flatMap(t => [t.title!, t.state!]),
      Activity: view.events.flatMap(e => [e.source, e.text, "1970-01-01", "00:00:00"]),
      Workers: [...Object.keys(defaultBlueprint.roles), ...Object.values(defaultBlueprint.roles), ...view.workers.flatMap(w => [w.role, w.id]), ...view.agents.flatMap(a => [a.title, a.provider, a.status, a.id]), ...view.herdr.panes.flatMap(p => [p.role, p.pane, p.status])],
      Skills: [policy.file, ...Object.keys(policy.defaults), ...Object.values(policy.defaults).flat()],
      Checkpoints: ["Coupons", String(data.revision), data.units[0]!.id, ...data.units[0]!.checkpoints.flatMap(c => [c.id, c.title, c.state, ...c.reviews.flatMap(r => [r.scope, r.mode, r.status])])],
      Performance: [view.performance.samples[0]!.model, view.performance.samples[0]!.runtime, view.performance.samples[0]!.role, view.performance.samples[0]!.provider, view.performance.samples[0]!.category, view.performance.samples[0]!.complexity, view.performance.filters],
    };
    for (const page of pages) {
      const snap = snapshot(view, policy, false, undefined, page);
      assert.match(snap, new RegExp(`\\n\\[${page}\\]\\n`));
      const content = snap.split(`\n[${page}]\n`)[1]!;
      assert.ok(content.split("\n").every(s => !s || s.startsWith("  ")), `${page} snapshot indentation`);
      for (const value of expected[page]) assert.ok(snap.includes(value), `${page} snapshot missing ${value}`);
      for (const columns of [60, 120]) {
        const frame = boardFrame(view, policy, page, columns, 150, 0, false).lines;
        const plain = frame.map(s => s.slice(2));
        assert.ok(frame.every(s => stringWidth(s) < columns), `${page} ${columns}`);
        assert.ok(plain[0]!.startsWith("caffeine"));
        if (columns === 120) assert.ok(plain[0]!.includes(`[${pages.indexOf(page) + 1} ${page}]`));
        else assert.ok(plain.some(s => s.includes(`${pages.indexOf(page) + 1}/7  ${page}`)));
        assert.ok(plain.at(-2)!.includes(page === "Performance"
          ? "Page 1/1 · groups 1–1 of 1"
          : `${pages.indexOf(page) + 1}/7 ${page}`));
        const rule = "─".repeat(columns - 5);
        assert.deepEqual(plain.flatMap((s, i) => s === rule ? [i] : []), [plain.length - 3]);
        assert.ok(!frame.join("\n").includes(escape));
        const allowed = new Set(Object.values(tokens).flatMap(style => [...style("X").matchAll(new RegExp(escape + "\\[([\\d;]+)m", "g"))].map(m => m[1])));
        const colored = boardFrame(view, policy, page, columns, 150, 0, true).lines.join("\n");
        for (const match of colored.matchAll(new RegExp(escape + "\\[([\\d;]+)m", "g"))) assert.ok(allowed.has(match[1]!), `${page}: ${match[1]}`);
        let underSection = false;
        for (const text of plain.slice(2, -3)) {
          if (/^\[[^\]]+\]$/.test(text)) { underSection = true; continue; }
          if (underSection && text.trim()) assert.ok(text.startsWith("  "), `${page} ${columns}: ${text}`);
        }
        if (columns === 120) for (const value of expected[page]) {
          const text = plain.join("\n");
          assert.ok(text.includes(value), `${page} frame missing ${value}`);
        }
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("catalog descriptions wrap without breaking skill names or clipping role labels", () => {
  const view = emptyBoard();
  const workers = boardFrame(view, policy, "Workers", 40, 80, 0, false).lines.join("\n");
  assert.match(workers, /Independent\s+reviewers/);
  assert.ok(!workers.includes("Independent review…"));
  assert.ok(workers.includes("coordinator-long"));
  const skills = ["first-skill", "second-skill", "third-skill", "fourth-skill"];
  const output = boardFrame(view, { file: "policy", defaults: { builder: skills } }, "Skills", 40, 80, 0, false).lines.join("\n");
  for (const skill of skills) assert.ok(output.includes(skill), skill);
  const selected = thread(1); selected.root = "root has several words that should wrap"; selected.issue = "https://example.test/" + "long".repeat(30); view.threads = [selected]; view.selected = selected;
  const blueprint = boardFrame(view, policy, "Blueprint", 40, 100, 0, false).lines.join("\n");
  for (const word of selected.root.split(" ")) assert.ok(blueprint.includes(word));
  assert.ok(blueprint.includes("https://example.test/") && blueprint.includes("…"));
});

test("mixed CJK table tokens preserve Latin runs while CJK can break", () => {
  const view = emptyBoard();
  const phrases = ["欄位coordinator-long", "日本語path/to/file.ts", "漢".repeat(30), "欄位" + "z".repeat(80)];
  view.events = phrases.map(text => ({ source: "Board", time: 0, text }));
  for (const width of [40, 60]) {
    const lines = boardFrame(view, policy, "Activity", width, 100, 0, false).lines;
    const text = lines.join("\n");
    assert.ok(text.includes("coordinator-long"), `${width}: coordinator`);
    assert.ok(text.includes("path/to/file.ts"), `${width}: path`);
    assert.ok(text.includes("zzz…"), `${width}: clipped long Latin run`);
    assert.equal(lines.filter(line => line.includes("zzz")).length, 1, `${width}: no split remainder`);
    assert.equal((text.match(/漢/g) ?? []).length, 30);
    assert.ok(lines.filter(line => line.includes("漢")).length >= 2);
  }
});

test("selected thread position stays in every header at supported widths", () => {
  const view = emptyBoard(); view.sourceLabel = "Lark delivery";
  view.threads = [thread(1), thread(2)]; view.selected = view.threads[1]!;
  for (const page of ["Threads", "Workers"] as const) for (const width of [40, 60, 120]) {
    const header = boardFrame(view, policy, page, width, 30, 0, false).lines[0]!;
    assert.ok(header.includes("2/2"), `${page} ${width}: ${header}`);
    if (width > 40) assert.ok(header.includes("Lark delivery"));
  }
  delete view.selected; view.threads = [thread(1)];
  assert.ok(!boardFrame(view, policy, "Threads", 60, 30, 0, false).lines[0]!.includes("1/1"));
});

test("footer reserves refresh time before clipping long sources", () => {
  const view = emptyBoard(); view.statusSource = "/" + "a".repeat(60);
  const at = new Date(2020, 0, 1, 8, 52);
  for (const width of [40, 60]) {
    const footer = boardFrame(view, policy, "Workers", width, 20, 0, false, "", undefined, at).lines.at(-2)!;
    assert.ok(footer.includes("08:52"), footer);
    assert.match(footer, /…\s*·/);
    assert.ok(footer.includes("4/7 Workers"));
    assert.ok(stringWidth(footer) < width);
  }
  delete view.statusSource;
  const normal = boardFrame(view, policy, "Workers", 40, 20, 0, false, "", undefined, at).lines.at(-2)!;
  assert.ok(normal.includes("default blueprint · 08:52"));
});

test("specific board roles use their intended tokens", () => {
  const view = emptyBoard(); view.threads = [thread(1)]; view.selected = view.threads[0]!;
  const lines = boardFrame(view, policy, "Threads", 120, 30, 0, true, "failure fixture").lines;
  assert.ok(lines.some(s => s.includes(tokens.accent("[Threads]"))));
  assert.ok(lines.some(s => s.includes("THREAD") && s.includes(escape + "[90m")));
  assert.ok(lines.some(s => s.includes(tokens.selected("›")) || (s.includes("›") && s.includes(escape + "[44m"))));
  assert.ok(lines.some(s => s.includes(tokens.error("failure fixture"))));
});

test("header keeps the baseline source label while the footer names the source", () => {
  const view = emptyBoard();
  const plain = (columns: number) => boardFrame(view, policy, "Workers", columns, 20, 0, false).lines.map(s => s.slice(2));
  assert.match(plain(120)[0]!, /Workflow$/);
  assert.ok(plain(120).at(-2)!.startsWith("default blueprint"));
  view.localRun = true; view.statusSource = "/tmp/run-dir";
  assert.match(plain(120)[0]!, /Local run$/);
  assert.ok(plain(120).at(-2)!.startsWith("/tmp/run-dir"));
});


test("catalog sizes keys against the space needed by values", () => {
  const view = emptyBoard();
  const makeBlueprint = (key: string, label: string) => parseBlueprint(`schemaVersion: 1
roles: { ${key}: ${label} }
stages: { build: { label: Build, roles: [${key}] } }
`, "catalog fixture");
  const longKey = "k".repeat(30), longLabel = "v".repeat(30);
  for (const columns of [40, 60]) {
    const render = (key: string, label: string) => boardFrame(view, policy, "Workers", columns, 80, 0, false, "", makeBlueprint(key, label)).lines;
    const fitting = render("coordinator-operations", "Ops");
    assert.ok(fitting.some(line => line.includes("coordinator-operations") && line.includes("Ops")), `${columns}: fitting key`);
    const long = render(longKey, longLabel);
    assert.ok(long.some(line => line.includes(longKey)), `${columns}: full key`);
    assert.ok(long.some(line => line.includes(longLabel)), `${columns}: full value`);
    assert.ok(long.every(line => stringWidth(line) < columns));
    const defaults = boardFrame(view, policy, "Workers", columns, 80, 0, false).lines.join("\n");
    for (const key of Object.keys(defaultBlueprint.roles)) assert.ok(defaults.includes(key), `${columns}: ${key}`);
    const skill = "create-product-feature-map";
    const skills = boardFrame(view, { file: "policy", defaults: { "map-worker": [skill] } }, "Skills", columns, 80, 0, false).lines.join("\n");
    assert.ok(skills.includes("map-worker"));
    assert.ok(skills.includes(skill), `${columns}: skill value`);
  }
});


test("catalog stacks only rows that cannot fit their widest value word", () => {
  const view = emptyBoard();
  const blueprint = parseBlueprint(`schemaVersion: 1
roles: { coordinator-operations: Ops, build: Implementation }
stages: { check: { label: Check, roles: [build] } }
`, "catalog fixture");
  for (const columns of [40, 60]) {
    const lines = boardFrame(view, policy, "Workers", columns, 80, 0, false, "", blueprint).lines;
    assert.ok(lines.some(s => s.includes("coordinator-operations") && s.includes("Ops")));
    assert.ok(lines.some(s => s.includes("Implementation")));
    const roles = lines.slice(lines.findIndex(s => s.includes("[Roles]")), lines.findIndex(s => s.includes("[Agents]")));
    assert.ok(!roles.some(s => s.includes("…")));
    if (columns === 40) {
      const index = lines.findIndex(s => s.trim() === "build");
      assert.ok(index >= 0 && lines[index + 1]!.trim() === "Implementation");
    } else assert.ok(lines.some(s => s.includes("build") && s.includes("Implementation")));
  }
  for (const columns of [40, 80, 120]) {
    const lines = boardFrame(view, { file: "policy", defaults: { "map-worker": ["create-product-feature-map"] } }, "Skills", columns, 80, 0, false).lines;
    const index = lines.findIndex(s => s.includes("map-worker"));
    if (columns === 40) assert.ok(lines[index + 1]!.includes("create-product-feature-map"));
    else assert.ok(lines[index]!.includes("create-product-feature-map"));
  }
  const expected = ["plan              Planner", "build             Implementer", "review            Independent reviewers", "coordinator-long  Coordinator"];
  for (const columns of [80, 120]) {
    const lines = boardFrame(view, policy, "Workers", columns, 80, 0, false).lines.map(s => s.trim());
    for (const row of expected) assert.ok(lines.includes(row), `${columns}: ${row}`);
  }
  const narrow = boardFrame(view, policy, "Workers", 40, 80, 0, false).lines.join("\n");
  assert.ok(narrow.includes("Independent") && narrow.includes("reviewers") && !narrow.includes("…"));
  const key = "k".repeat(60);
  const single = { ...defaultBlueprint, roles: { [key]: "" } };
  const lines = boardFrame(view, policy, "Workers", 40, 80, 0, false, "", single).lines;
  const keyLine = lines.find(s => s.includes("kkkk"))!;
  assert.equal((keyLine.match(/…/g) ?? []).length, 1);
  assert.ok(lines.every(s => stringWidth(s) < 40));
  assert.equal(lines[lines.indexOf(keyLine) + 1]!.trim(), "");
});

test("catalog handles a 150000-word value in snapshots and frames", () => {
  const view = emptyBoard();
  const blueprint = { ...defaultBlueprint, roles: { check: "word ".repeat(150000).trimEnd() } };
  const result = snapshot(view, policy, false, blueprint, "Workers");
  assert.equal((result.match(/\bword\b/g) ?? []).length, 150000);
  assert.doesNotThrow(() => boardFrame(view, policy, "Workers", 40, 20, 0, false, "", blueprint));
});


test("Node snapshot handles a 150000-word blueprint role", () => {
  const dir = mkdtempSync(join(tmpdir(), "board-large-role-"));
  try {
    const file = join(dir, "blueprint.yml");
    writeFileSync(file, `schemaVersion: 1\nroles:\n  check: "${"word ".repeat(150000).trimEnd()}"\nstages:\n  check: { label: Check, roles: [check] }\n`);
    const result = spawnSync("node", [join(import.meta.dirname, "../../../runtime/lark/board.mjs"), "--blueprint", file, "--view", "workers", "--snapshot"], {
      encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: dir, XDG_STATE_HOME: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal((result.stdout.match(/\bword\b/g) ?? []).length, 150000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("built Node board handles oversized blueprint role catalogs", () => {
  const dir = mkdtempSync(join(tmpdir(), "board-catalog-cap-"));
  try {
    const file = join(dir, "blueprint.yml");
    const entry = join(import.meta.dirname, "../../../runtime/lark/board.mjs");
    const run = (page: string) => spawnSync("node", [entry, "--blueprint", file, "--view", page, "--snapshot"], {
      encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: dir, XDG_STATE_HOME: dir },
    });
    const key = "k".repeat(102);
    writeFileSync(file, `schemaVersion: 1\nroles:\n  ${key}: "${"aaa ".repeat(150000).trimEnd()}"\nstages:\n  check: { label: Check, roles: [${key}] }\n`);
    const workers = run("workers");
    assert.equal(workers.status, 0, workers.stderr);
    assert.ok(workers.stdout.includes(key));
    assert.equal((workers.stdout.match(/\baaa\b/g) ?? []).length, 150000);
    const skills = run("skills");
    assert.equal(skills.status, 0, skills.stderr);
    assert.ok(skills.stdout.includes("[Skills]"));
    const roles = Array.from({ length: 1001 }, (_, i) => `  role${i}: Owner${i}`).join("\n");
    writeFileSync(file, `schemaVersion: 1\nroles:\n${roles}\nstages:\n  check: { label: Check, roles: [role0] }\n`);
    const many = run("workers");
    assert.equal(many.status, 0, many.stderr);
    assert.ok(many.stdout.includes("role0") && many.stdout.includes("role1000"));
    writeFileSync(file, `schemaVersion: 1\nroles:\n  check: ${"x".repeat(10001)}\nstages:\n  check: { label: Check, roles: [check] }\n`);
    const token = run("workers");
    assert.equal(token.status, 0, token.stderr);
    assert.ok(token.stdout.includes("check"));
    const longKey = "k".repeat(10001);
    writeFileSync(file, `schemaVersion: 1\nroles:\n  ? ${longKey}\n  : Owner\nstages:\n  check: { label: Check, roles: [${longKey}] }\n`);
    const oversizedKey = run("workers");
    assert.equal(oversizedKey.status, 0, oversizedKey.stderr);
    assert.ok(oversizedKey.stdout.includes("kkkk"));
    const stages = Array.from({ length: 1000 }, (_, i) => `  stage${i}: { label: Stage${i}, roles: [check] }`).join("\n");
    writeFileSync(file, `schemaVersion: 1\nroles: { check: Owner }\nstages:\n${stages}\n`);
    const largeGraph = run("blueprint");
    assert.equal(largeGraph.status, 0, largeGraph.stderr);
    assert.ok(largeGraph.stdout.includes("Stage999"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("tabs show their number keys when they fit and drop them before collapsing", () => {
  const view = emptyBoard();
  const header = (width: number) => boardFrame(view, policy, "Workers", width, 20, 0, false).lines[0]!;
  assert.match(header(120), /1 Blueprint {2}2 Threads .*\[4 Workers\].*7 Performance/);
  assert.ok(header(100).includes("[Workers]") && !header(100).includes("1 Blueprint"));
  assert.ok(!header(60).includes("Blueprint"));
});
