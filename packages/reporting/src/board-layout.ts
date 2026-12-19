import { recovery } from "@caffeine/core/workflow/engine";
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Chalk } from "chalk";
import stringWidth from "string-width";
import { intakeSkillDir } from "@caffeine/core/intake-task/resources";
import { defaultBlueprint, type Blueprint } from "./board-blueprint.ts";
import { renderGraph, type GraphNode, type GraphEdge } from "./board-graph.ts";
import { stage, type BoardView } from "./board-view.ts";
import { moveKey, type RunIndex, type Square } from "./board-runs.ts";
import { recommend, summarize } from "./report.ts";

export const pages = [
  "Blueprint",
  "Threads",
  "Activity",
  "Workers",
  "Skills",
  "Checkpoints",
  "Performance",
] as const;
export type Page = (typeof pages)[number];
export const colorEnabled = (env: NodeJS.ProcessEnv, depth: number) =>
  !env.NO_COLOR && env.TERM !== "dumb" && depth > 1;
export const clean = (s: string) =>
  stripVTControlCharacters(s)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/(?!\u200D)\p{Cf}/gu, "");
const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function clip(text: string, width: number) {
  if (width <= 0) return "";
  if (stringWidth(text) <= width) return text;
  let out = "",
    used = 0;
  for (const { segment } of segments.segment(text)) {
    const size = stringWidth(segment);
    if (used + size > width - 1) break;
    out += segment;
    used += size;
  }
  return out + "…";
}

function wrap(text: string, width: number, cell = false): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/u)) {
    const next = line ? line + " " + word : word;
    if (stringWidth(next) <= width) {
      line = next;
      continue;
    }
    if (cell && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
      const units: string[] = [];
      const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
      for (const { segment } of segments.segment(word)) {
        if (!cjk.test(segment) && units.length && !cjk.test(units[units.length - 1]!)) units[units.length - 1] += segment;
        else units.push(segment);
      }
      if (line) {
        if (stringWidth(line) < width) line += " ";
        else { lines.push(line); line = ""; }
      }
      for (const unit of units) {
        const part = clip(unit, width);
        if (line && stringWidth(line) + stringWidth(part) > width) { lines.push(line.trimEnd()); line = ""; }
        line += part;
      }
      continue;
    }
    // CJK can break between graphemes. Keep Latin words and paths together
    // when they fit a whole cell, then split long tokens at grapheme boundaries.
    if (line && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
      if (stringWidth(line) < width) line += " ";
    } else {
      if (line) lines.push(line);
      line = "";
    }
    if (cell && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word) && stringWidth(word) > width) {
      lines.push(clip(word, width));
      continue;
    }
    let used = stringWidth(line);
    for (const { segment } of segments.segment(word)) {
      const size = stringWidth(segment);
      if (used && used + size > width) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += size <= width ? segment : "…";
      used += Math.min(size, width);
    }
  }
  lines.push(line);
  return lines;
}

// Use the terminal's own palette so light and dark profiles can choose readable colors.
const chalk = new Chalk({ level: 1 });
export const tokens = {
  text: (s: string) => s,
  muted: chalk.gray,
  dim: chalk.dim,
  accent: chalk.cyan,
  success: chalk.green,
  warning: chalk.yellow,
  error: chalk.red,
  selected: chalk.bgBlue,
  title: chalk.bold,
};
type Tone = keyof typeof tokens;
type Span = { text: string; tone: Tone };
type Line = Span & { spans?: Span[]; heading?: boolean; start?: boolean };
const line = (text: string, tone: Tone = "text"): Line => ({ text: clean(text), tone });
function rich(spans: Span[], tone: Tone = "text"): Line {
  return {
    text: spans
      .map((s) => s.text)
      .join("")
      .trimEnd(),
    tone,
    spans,
  };
}
const graphLabel = (text: string) => clean(text).replace(/\s+/gu, " ").trim();
const graphLine = (row: { spans: { text: string; tone?: Tone | undefined }[] }) =>
  rich(row.spans.map((span) => ({ text: span.text, tone: span.tone ?? "text" })));
const divider = (width: number) => line("─".repeat(width), "muted");
const section = (label: string): Line => ({ ...line("[" + label + "]", "accent"), heading: true });

function paint(item: Line, width: number, color: boolean) {
  const fitted = clip(item.text, width);
  if (!color) return fitted;
  if (!item.spans) return tokens[item.tone](fitted);
  // The layout owns the boundaries. Apply ANSI only after clipping whole graphemes.
  const truncated = fitted !== item.text;
  let remaining = fitted.length - (truncated ? 1 : 0);
  let output = "";
  for (const part of item.spans) {
    if (remaining <= 0) break;
    const value = part.text.slice(0, remaining);
    output += tokens[part.tone](value);
    remaining -= value.length;
  }
  return tokens[item.tone](output + (truncated ? "…" : ""));
}

function stateTone(state: string): Tone {
  switch (state) {
    case "blocked":
    case "failed":
      return "error";
    case "queued":
    case "issue filing pending":
    case "awaiting confirmation":
      return "warning";
    case "running":
    case "started":
      return "accent";
    case "review-ready":
    case "brief saved on Board":
    case "ready for kickoff":
      return "success";
    default:
      return "text";
  }
}

type Defaults = Record<string, string[]>;
export type PolicyView = { file: string; defaults?: Defaults };
export function readBoardPolicy(): PolicyView {
  let file = "skills/intake-task/references/skill-policy.json";
  try {
    file = join(intakeSkillDir(), "references", "skill-policy.json");
    const defaults: unknown = JSON.parse(readFileSync(file, "utf8")).defaults;
    if (
      defaults &&
      typeof defaults === "object" &&
      !Array.isArray(defaults) &&
      Object.values(defaults).every(
        (v) => Array.isArray(v) && v.every((n) => typeof n === "string"),
      )
    )
      return { file, defaults: defaults as Defaults };
  } catch {
    /* The remaining board views work even when policy is unavailable. */
  }
  return { file };
}

type TableRow = { cells: string[]; tones?: Tone[]; selected?: boolean };
const row = (...cells: string[]): TableRow => ({ cells });
function append<T>(target: T[], ...sources: T[][]): T[] {
  for (const source of sources) for (const item of source) target.push(item);
  return target;
}
function table(width: number, labels: string[], sizes: number[], rows: TableRow[], single = false) {
  const gap = "  ";
  const flexible = Math.max(
    1,
    width - gap.length * (sizes.length - 1) - sizes.reduce((a, b) => a + b, 0),
  );
  const cols = sizes.map((n) => n || flexible);
  function format(record: TableRow, truncate: boolean, tone: Tone): Line[] {
    const columns = record.cells.map((value, i) => {
      const text = clean(value);
      return truncate ? [clip(text, cols[i]!)] : wrap(text, cols[i]!, true);
    });
    const count = columns.reduce((largest, column) => Math.max(largest, column.length), 0);
    return Array.from({ length: count }, (_, index) => {
      const spans: Span[] = [];
      for (const [i, column] of columns.entries()) {
        const value = column[index] || "";
        spans.push(line(value, record.tones?.[i]));
        if (i < columns.length - 1)
          spans.push(line(" ".repeat(Math.max(0, cols[i]! - stringWidth(value))) + gap));
      }
      return rich(spans, tone);
    });
  }
  const lines = format({ cells: labels }, true, "muted");
  for (const record of rows)
    for (const item of format(record, single, record.selected ? "selected" : "text")) lines.push(item);
  return lines;
}

const squareTones: Record<Square, Tone> = { "■": "success", "⊠": "error", "□": "accent" };
const runCount = (count: number) => `${count} run${count === 1 ? "" : "s"}`;
const squareLimit = 16;
function squareText(squares: Square[]) {
  const size = squares.length;
  if (size <= squareLimit) return squares.join("");
  const shown = squareLimit - 1 - String(size).length;
  return squares.slice(0, shown).join("") + "+" + (size - shown);
}

function colorSquares(item: Line) {
  return rich((item.spans ?? [item]).flatMap(span => {
    const squares = span.tone !== "muted" && /([■⊠□]+)(\+\d+)?$/u.exec(span.text);
    if (!squares) return [span];
    return [line(span.text.slice(0, squares.index), span.tone),
      ...Array.from(squares[1]!, icon => line(icon, squareTones[icon as Square])),
      ...(squares[2] ? [line(squares[2])] : [])];
  }), item.tone);
}

type BoardStage = {
  label: string;
  owner: string;
  prefix: string;
  tone: Tone;
};
function blueprintCards(
  index: RunIndex, width: number, ids: string[], items: BoardStage[], nodes: GraphNode[],
  edges: GraphEdge[], legends: Line[],
) {
  const counts = ids.map(id => index.stages.get(id) ?? []);
  const cards = nodes.map((node, i) => {
    const squares = counts[i];
    if (!squares) return node;
    const text = `${node.text} · ${runCount(squares.length)} ${squareText(squares)}`.trim();
    return { ...node, text };
  });
  const side = width >= 95 ? renderGraph(cards, edges, width - 33, true) : undefined;
  const art = side ?? renderGraph(cards, edges, width, true);
  const graphWidth = side?.reduce((size, item) => Math.max(size, stringWidth(item.text)), 0);
  const panelSize = graphWidth === undefined ? width : Math.min(42, width - 3 - graphWidth);
  const transitions = edges.map(edge => row(
    `${items[edge.from]!.label} → ${items[edge.to]?.label ?? "End"}`,
    edge.label, String(index.moves.get(moveKey(ids[edge.from]!, ids[edge.to] ?? "end")) ?? 0),
  ));
  const taken = transitions.reduce((size, item) => Math.max(size, item.cells[2]!.length), 5);
  const label = Math.max(4, Math.min(15, panelSize - taken - 19));
  const panel = append([line("[Stages]", "accent")],
    table(panelSize, ["NAME", "OWNER", "RUNS"], [0, 12, 8], items.map((item, i) =>
      row(item.label, item.owner, runCount(counts[i]!.length)))),
    [line(""), line("[Transitions]", "accent")],
    table(panelSize, ["EDGE", "LABEL", "TAKEN"], [0, label, taken], transitions));
  const graph = art ? art.map(item => colorSquares(graphLine(item))) :
    table(width, ["STAGE", "RUNS", "STATUS"], [0, 6, squareLimit], items.map((item, i) => ({
      ...row(item.prefix + item.label, String(counts[i]!.length), squareText(counts[i]!)),
      tones: [item.tone],
    }))).map(colorSquares);
  const content = side ? Array.from({ length: Math.max(graph.length, panel.length) }, (_, i) => {
    const left = graph[i];
    const right = panel[i];
    if (!right) return left!;
    const spans = left?.spans ?? [];
    const used = spans.reduce((sum, span) => sum + stringWidth(span.text), 0);
    return rich([...spans,
      line(" ".repeat(Math.max(0, width - panelSize - used))),
      ...(right.spans ?? [right])]);
  }) : append(graph, [line("")], panel);
  return append(content, [line("")], legends, [
    line(""), line(`${index.total} local run${index.total === 1 ? "" : "s"}` +
      (index.review.length ? " · " + runCount(index.review.length) + (index.review.length === 1 ? " needs" : " need") + " review" : "")),
    rich([line("■", "success"), line(" pass  "), line("⊠", "error"), line(" fail  "), line("□", "accent"), line(" current")]),
  ]);
}

function catalog(width: number, label: string, rows: TableRow[]) {
  let size = 1;
  for (const record of rows) size = Math.max(size, stringWidth(clean(record.cells[0] ?? "")));
  size = Math.min(size, width);
  const lines = [section(label)];
  for (const record of rows) {
    const key = clean(record.cells[0] ?? "");
    const value = clean(record.cells[1] ?? "");
    let widest = 0;
    for (const word of value.split(/\s+/u)) widest = Math.max(widest, stringWidth(word));
    if (!value.trim()) lines.push(line(clip(key, width), record.tones?.[0]));
    else if (size + 2 + widest <= width) {
      const formatted = table(width, ["", ""], [size, 0], [record]);
      for (const item of formatted.slice(1)) lines.push(item);
    } else {
      lines.push(line(clip(key, width), record.tones?.[0]));
      for (const part of wrap(value, Math.max(1, width - 2), true))
        lines.push(line("  " + part, record.tones?.[1]));
    }
  }
  return lines;
}

const previewTones = { accent: "accent", running: "accent", waiting: "warning", blocked: "error", ready: "success", review: "accent" } as const;

const performanceCache = new WeakMap<NonNullable<BoardView["performance"]>, {
  groups: ReturnType<typeof summarize>;
  suggestions: ReturnType<typeof recommend>;
  layout?: { width: number; rows: Line[] };
}>();
function performanceData(data: NonNullable<BoardView["performance"]>) {
  let cached = performanceCache.get(data);
  if (!cached) {
    cached = {
      groups: summarize(data.samples),
      suggestions: recommend(data.recommendationSamples ?? data.samples),
    };
    performanceCache.set(data, cached);
  }
  return cached;
}

function issueNumber(url: string | null) {
  const id = url?.match(/\/(?:issues|pull)\/(\d+)$/)?.[1];
  return id ? "#" + id : "—";
}
function body(
  page: Page,
  view: BoardView,
  width: number,
  policy: PolicyView,
  blueprint: Blueprint,
) {
  const compact = width < 72;
  const note = (text: string) => wrap(clean(text), width).map((s) => line(s, "dim"));
  const legend = (label: string, owner: string, detail?: string) =>
    note(label + " · " + owner + (detail ? " · " + detail : ""));
  const flow = view.workflow;
  const execution = view.progress?.data.execution ?? view.execution;
  const publication = execution?.publication;
  const budget=flow && recovery(flow);
  const reviewStopped = flow && budget?.reviewRoundsRemaining===0 &&
    flow.blueprint.stages[flow.stage]?.action==="fix";
  const workflowHeader = flow ? append([
    line(clean(flow.runtime + " → " + flow.target + " · " + flow.checkpoints[flow.index] +
      " · Round " + (reviewStopped ? flow.round-1 : flow.round) + " · " +
      (reviewStopped ? "Blocked" : flow.stage === "end" ? "Completed" : flow.blueprint.stages[flow.stage]!.label)), "accent"),
    ], (budget && flow.stage!=="end" && budget.remaining!==null?note("Attempts remaining "+budget.remaining+
      (budget.remaining>0 && budget.reviewRoundsRemaining!==0 && budget.investigate && flow.blueprint.stages[flow.stage]?.action==="fix" ? " · Investigate and replan":"")):[]),
    (budget?.reviewRoundsRemaining!==undefined && flow.stage!=="end" && flow.blueprint.stages[flow.stage]?.action!=="deliver"
      ? note(budget.reviewRoundsRemaining===0?"Review round limit reached · Keep frozen evidence":"Review rounds remaining "+budget.reviewRoundsRemaining):[]),
    note("Blueprint " + flow.blueprint.digest.slice(0,12) + " · " + flow.history.length + " transitions" +
      (flow.tree ? " · Tree " + flow.tree.slice(0,12) : "")),
    execution?.blueprint ? note("Selected Blueprint " + execution.blueprint) : [],
    publication ? note(["Publication", publication.plugin, publication.state, publication.prUrl].filter(Boolean).join(" · ")) : []) : [];
  if (page === "Performance") {
    const data = view.performance;
    if (!data) return note("Performance records not loaded. Refresh to view them.");
    const lines = note("Filters: " + data.filters);
    if (data.notice) append(lines, note(data.notice));
    if (!data.samples.length) return append(lines, note("No performance samples match these filters."));
    const { groups, suggestions } = performanceData(data);
    const format = (m: { mean: number; count: number } | undefined, suffix = "") =>
      m ? `${Number(m.mean.toFixed(1))}${suffix} (${m.count})` : "—";
    for (const group of groups) {
      lines.push({ ...line(""), start: true });
      append(lines, note(`${group.source}${group.suite ? " · suite " + group.suite : ""} · ${group.runtime} · ${group.role} · ${group.category} · ${group.complexity} · ${group.provider}${group.effort ? " · " + group.effort : ""}`));
      const values = [group.model, String(group.count), format(group.firstPass && { mean: group.firstPass.mean * 100, count: group.firstPass.count }, "%"), format(group.defects), format(group.retries), format(group.freshTokens), format(group.durationMs && { mean: group.durationMs.mean / 1000, count: group.durationMs.count }, "s")];
      if (width < 75) {
        append(lines, note(`Model ${values[0]} · Count ${values[1]} · First pass ${values[2]} · Defects ${values[3]} · Retries ${values[4]} · Fresh ${values[5]} · Time ${values[6]}`));
      } else {
        append(lines, table(width, ["MODEL", "COUNT", "FIRST PASS", "DEFECTS", "RETRIES", "FRESH", "TIME"], [0, 5, 13, 10, 10, 12, 10], [row(...values)], true));
      }
      const more = [group.score && "Score "+format(group.score), group.cacheRead && "Cache reads "+format(group.cacheRead), group.interruptions && "Interruptions "+format(group.interruptions), group.regressions && "Regressions "+format(group.regressions)].filter(Boolean);
      if(more.length) append(lines, note(more.join(" · ")));
    }
    lines.push({ ...line(""), start: true }, section("Recommendations"));
    append(lines, suggestions.length ? suggestions.flatMap(note) : note("No recommendation: insufficient complete matched evidence or no qualifying efficiency advantage."));
    append(lines, note("Averages include only reported values. Parentheses show sample counts. Recommendations include all dates and statuses for visible trial suites. Trial and delivery samples are separate."));
    return lines;
  }
  if (page === "Checkpoints") {
    if (flow && !view.progress)
      return append(workflowHeader, flow.checkpoints.map((id,index) =>
        line(clean((flow.stage==="end" || index < flow.index ? "✓ " : index===flow.index ? "● " : "○ ") + id))));
    if (!view.progress)
      return note(
        view.progressNotice ??
          (view.localRun || view.selected
            ? "No checkpoint progress saved for this run."
            : "Select a thread or use caffeine board --run DIR to see checkpoint progress."),
      );
    const { data, savedAt } = view.progress;
    const items = data.units.flatMap((unit) => unit.checkpoints);
    const passed = items.filter((c) => c.state === "passed").length;
    const rows: Line[] = [];
    const add = (text: string, tone: Tone, indent = "") => {
      for (const part of wrap(clean(text), Math.max(1, width - indent.length)))
        rows.push(line(indent + part, tone));
    };
    append(rows, workflowHeader);
    add(data.title, "text");
    if (view.localRun && data.issue) add(data.issue, "dim");
    add(
      passed + "/" + items.length + " passed  ·  Revision " + data.revision + "  ·  " + savedAt,
      "accent",
    );
    add("User action  " + (data.action ?? "None"), data.action ? "warning" : "text");
    for (const unit of data.units) {
      rows.push(line(""));
      const tokens = unit.freshTokens;
      const usage = tokens
        ? `${tokens.used}/${tokens.limit} (${Math.floor((100 * tokens.used) / tokens.limit)}%)`
        : "unreported";
      add(unit.id + "  ·  Fresh tokens  " + usage, "text");
      for (const c of unit.checkpoints) {
        const [symbol, tone] = (
          {
            passed: ["✓", "success"],
            pending: ["○", "dim"],
            reviewing: ["●", "accent"],
            building: ["●", "accent"],
            blocked: ["!", "error"],
            correcting: ["↻", "warning"],
          } as const
        )[c.state];
        const round = c.round ? " · Round " + c.round : "";
        add(`${symbol} ${c.id} ${c.title} · ${c.state}${round}`, tone);
        if (c.reason) add(c.reason, tone, "    ");
        for (const r of c.reviews ?? []) {
          const color =
            r.mode === "advisory"
              ? "dim"
              : r.status === "PASS"
                ? "success"
                : r.status === "IN_PROGRESS"
                  ? "accent"
                  : "error";
          add(r.scope + "  ·  " + r.mode + "  ·  " + r.status, color, "    ");
        }
      }
    }
    return rows;
  }
  if (page === "Blueprint") {
    const stages = flow?.blueprint.stages;
    const ids = flow ? [] : Object.keys(blueprint.stages);
    if (flow) {
      let id = flow.blueprint.start;
      while (id !== "end") { ids.push(id); id = stages![id]!.next.pass!; }
      append(ids, Object.keys(stages!).filter(key => !ids.includes(key)));
    }
    const items = ids.map(key => {
      const running = stages?.[key];
      const preview = blueprint.stages[key];
      const label = running?.label ?? preview!.label;
      const owner = running?.worker ?? preview!.roles.map(role => blueprint.roles[role]).join(" / ");
      const transitions = running
        ? Object.entries(running.next).map(([label, target]) => ({ target, label }))
        : Object.entries(preview!.next ?? {}).map(([target, label]) => ({ target, label }));
      const detail = [running ? running.check : preview?.summary].concat(transitions.map(edge =>
        edge.label + " → " + (flow ? stages?.[edge.target]?.label ?? "End" : blueprint.stages[edge.target]!.label))).filter(Boolean).join(" · ");
      const last = flow?.history.findLast(event => event.stage === key && event.checkpoint === flow.checkpoints[flow.index]);
      const [prefix, tone] = flow?.stage === key ? ["● ", "accent"] as const : last?.outcome === "pass" ? ["✓ ", "success"] as const : last?.outcome === "fail" ? ["! ", "error"] as const : ["", flow || !preview?.tone ? "text" : previewTones[preview.tone]] as const;
      return { label, owner, detail, transitions, prefix, tone };
    });
    const graphIds = items.some(item => item.transitions.some(edge => edge.target === "end")) && flow ? ids.concat("end") : ids;
    const nodes: GraphNode[] = items.map(item => ({ text: graphLabel(item.prefix + item.label), ...(item.tone === "text" ? {} : { tone: item.tone }) }));
    if (graphIds.length > ids.length) nodes.push({ text: "End" });
    const edges: GraphEdge[] = items.flatMap((item, from) => item.transitions.map(edge => ({ from, to: graphIds.indexOf(edge.target), label: graphLabel(edge.label) })));
    if (view.runs) return append(workflowHeader, blueprintCards(
      view.runs, width, ids, items, nodes, edges, items.flatMap(item => legend(item.label, item.owner, item.detail)),
    ));
    const art = renderGraph(nodes, edges, width);
    const graph = art ? append(art.map(graphLine), [line("")], items.flatMap(item => legend(item.label, item.owner, item.detail))) : table(
      width,
      compact ? ["STAGE", "OWNER / HANDOFF"] : ["STAGE", "OWNER", "HANDOFF"],
      compact ? [flow ? 16 : 9, 0] : [flow ? 20 : 9, flow ? 20 : 21, 0],
      items.map((item): TableRow => ({
        cells: compact ? [item.prefix + item.label, item.detail ? item.owner + " · " + item.detail : item.owner] : [item.prefix + item.label, item.owner, item.detail],
        tones: [item.tone],
      })),
    );
    if (flow) return append(workflowHeader, graph);
    const t = view.selected;
    if (t)
      append(graph, [line("")], catalog(
          width - 2,
          "Selected thread",
          [
            row("Root", t.root),
            ...(t.issue ? [row("Issue", t.issue)] : []),
            ...(t.pr ? [row("PR", t.pr)] : []),
          ],
        ));
    return graph;
  }
  if (page === "Threads") {
    if (!view.threads.length) return note("No recorded threads.");
    const rows = view.threads.map(
      (t): TableRow => ({
        cells: [
          t.root === view.selected?.root ? "›" : "",
          t.title || t.root,
          stage(t),
          ...(compact ? [] : [issueNumber(t.issue)]),
        ],
        selected: t.root === view.selected?.root,
        tones: ["accent", "text", stateTone(stage(t)), "accent"],
      }),
    );
    return append([section("Threads")], table(
      width,
      compact ? ["", "THREAD", "STATE"] : ["", "THREAD", "STATE", "ISSUE"],
      compact ? [1, 0, Math.min(18, Math.floor(width / 3))] : [1, 0, 20, 7],
      rows,
      true,
    ));
  }
  if (page === "Activity") {
    if (!view.events.length) return note("No recorded activity.");
    const lines: Line[] = [];
    let day = "";
    const rows: TableRow[] = [];
    for (const e of view.events) {
      const d = new Date(e.time);
      const stamp = Number.isFinite(d.valueOf())
        ? d.toISOString().slice(0, 19).replace("T", " ")
        : "?";
      if (compact && day !== stamp.slice(0, 10)) {
        if (rows.length) append(lines, table(width, ["UTC", "EVENT"], [8, 0], rows), [line("")]);
        rows.length = 0;
        day = stamp.slice(0, 10);
        lines.push(section(day));
      }
      const eventTone = e.source === "Delivery" ? stateTone(e.text) : "text";
      rows.push(
        compact
          ? { cells: [stamp.slice(11), e.source + " · " + e.text], tones: ["dim", eventTone] }
          : {
              cells: [stamp, e.source, e.text],
              tones: ["dim", "accent", eventTone],
            },
      );
    }
    return append(lines, table(
        width,
        compact ? ["UTC", "EVENT"] : ["UTC", "SOURCE", "EVENT"],
        compact ? [8, 0] : [19, 8, 0],
        rows,
      ));
  }
  if (page === "Workers") {
    const local = (view.localJobs ?? []).flatMap((job) => append([
      line(`${job.id} · ${job.owner} · ${job.delivery ? job.delivery.role+" · " : ""}${job.status}`, stateTone(job.status)),
      ], note([
        job.target,
        job.native && [job.native.harness, job.native.model, job.native.effort, job.native.session].filter(Boolean).join(" · "),
        job.operation ? `op ${job.operation.seq} ${job.operation.state}` : null,
        job.operation?.input ? `receipt ${job.operation.input}` : null,
        job.observedAt ? `observed ${job.observedAt}` : null,
        job.lastObservation ? `last saved ${job.lastObservation.status} ${job.lastObservation.at}` : null,
        `actions ${job.actions.join(", ")}`,
      ].filter(Boolean).join(" · "))));
    const configured = catalog(
      width,
      "Roles",
      flow ? Object.entries(flow.blueprint.stages).map(([id,stage])=>row(id,stage.worker)) :
        Object.entries(blueprint.roles).map(([id, label]) => row(id, label)),
    );
    const roles = view.workers.map(
      (w): TableRow => ({
        cells: [w.role, w.details ? w.id + " · " + w.details : w.id],
        tones: ["accent"],
      }),
    );
    const result = workflowHeader;
    const describe = (route: NonNullable<NonNullable<typeof execution>["roles"][number]["effective"]>) =>
      [route.provider, route.model, route.effort, route.fast === undefined ? "" : route.fast ? "fast" : "standard speed"].filter(Boolean).join(" / ");
    if (execution?.roles.length) append(result, [section("Pinned role settings")], execution.roles.flatMap(role => note(
      [role.role, role.requested && "requested " + describe(role.requested),
        role.effective && "effective " + describe(role.effective), role.session].filter(Boolean).join(" · "),
    )));
    if (local.length) append(result, [section("Local jobs")], local, [line("")]);
    append(result, configured, [line(""), section("Agents")], roles.length
      ? table(width, ["DELIVERY ROLE", "RECORDED AGENT ID"], [14, 0], roles)
      : note("No agent IDs recorded for this thread."));
    if (view.selected?.runId && roles.length === 1)
      append(result, note("Implementer and reviewer IDs unavailable in the release evidence."));
    if (view.herdr) {
      result.push(line(""), section("Open Pi sessions in Herdr"));
      if (view.herdr.note) append(result, note(view.herdr.note));
      else
        append(result, table(
            width,
            ["ROLE", "PANE", "STATUS"],
            [Math.min(25, Math.floor(width / 3)), 0, 9],
            view.herdr.panes.map((p) => row(p.role, p.pane, p.status)),
          ));
    }
    append(result, [line(""), section("Issue workspace")], note("Saved statuses include earlier attempts."));
    if (!view.agents.length) return append(result, note("No matching local Paseo agent records."));
    const rows = view.agents.map((a) =>
      compact
        ? row(a.title + " · " + a.provider + " · " + a.status, a.id)
        : row(a.title, a.provider, a.status, a.id),
    );
    return append(result, table(
        width,
        compact ? ["AGENT / STATUS", "ID"] : ["AGENT", "PROVIDER", "STATUS", "ID"],
        compact
          ? [Math.max(12, Math.floor(width / 2)), 0]
          : [0, 10, 10, Math.min(36, Math.floor(width / 3))],
        rows,
      ));
  }
  const localPath = relative(process.cwd(), policy.file);
  const policyPath =
    isAbsolute(policy.file) && !localPath.startsWith(".." + sep) ? localPath : policy.file;
  const result = append([section("Skill allowlist")], wrap(clean(policyPath), width).map((s) => line(s)),
    note("Edit defaults for skills loaded at role entry. Use onDemand for task-specific skills."), [line("")]);
  if (!policy.defaults) return append(result, note("Cannot read role defaults from this file."));
  return append(result, catalog(
      width,
      "Roles",
      Object.entries(policy.defaults).map(([role, skills]) => row(role, skills.join(", ") || "—")),
    ), [line("")], note("Task-specific MCP starts at zero by policy. Effective tools depend on the launcher."));
}

// Reserve the section indentation before wrapping or sizing any columns.
function bodyLines(page: Page, view: BoardView, width: number, policy: PolicyView, blueprint: Blueprint) {
  const data = page === "Performance" ? view.performance : undefined;
  const cached = data?.samples.length ? performanceData(data) : undefined;
  if (cached?.layout?.width === width) return cached.layout.rows;
  let inside = false;
  const rows = body(page, view, Math.max(1, width - (page === "Blueprint" ? 0 : 2)), policy, blueprint).map(item => {
    if (item.heading) {
      inside = true;
      return item;
    }
    if (!inside || !item.text) return item;
    return { ...item, text: "  " + item.text, ...(item.spans ? { spans: [line("  ")].concat(item.spans) } : {}) };
  });
  if (cached) cached.layout = { width, rows };
  return rows;
}

export function snapshot(
  view: BoardView,
  policy: PolicyView,
  singleThread: boolean,
  blueprint = defaultBlueprint,
  selectedPage?: Page,
) {
  const t = view.selected;
  const out = ["Caffeine  /  " + (selectedPage==="Performance" ? "Performance" : view.localRun ? "Local run" : view.sourceLabel ?? "Workflow")];
  if (t)
    out.push("Thread  " + t.root + (t.title ? "   " + t.title : ""), "Saved state  " + stage(t));
  for (const [key, value] of [
    ["Issue", t?.issue],
    ["PR", t?.pr],
    ["Reason", t?.reason],
  ])
    if (value) out.push(key + "  " + value);
  append(out, view.notices);
  const visiblePages = selectedPage
    ? [selectedPage]
    : pages.filter((page) => page !== "Threads" || !singleThread);
  const snapshotView = singleThread && t ? { ...view, threads: [t] } : view;
  for (const page of visiblePages) {
    out.push("", `[${page}]`);
    for (const item of bodyLines(page, snapshotView, 110, policy, blueprint))
      out.push(item.text ? "  " + (page === "Blueprint" && view.runs ? clip(item.text, 110) : item.text) : "");
    if (page === "Blueprint" && view.runs?.review.length)
      append(out, ["  [Needs review]"], view.runs.review.map(name => "  " + name));
  }
  return out.map(clean).join("\n");
}

export function boardFrame(
  view: BoardView,
  policy: PolicyView,
  page: Page,
  columns: number,
  height: number,
  offset: number,
  color: boolean,
  error = "",
  blueprint = defaultBlueprint,
  refreshedAt?: Date,
  group = 0,
  turn = 0,
  resized = false,
) {
  const margin = columns >= 42 ? "  " : "";
  const width = Math.max(1, columns - 1 - margin.length * 2);
  const t = view.selected;
  const count = t ? view.threads.indexOf(t) + 1 + "/" + view.threads.length : "";
  const source = view.statusSource ?? (view.localRun ? "Local run" : "default blueprint");
  const label = view.localRun ? "Local run" : (view.sourceLabel ?? "Workflow");
  const countSuffix = !view.localRun && count ? " · " + count : "";
  const headerGroup = view.localRun ? label : count && width < 44 ? count : clip(label, Math.max(1, width - 9 - stringWidth(countSuffix))) + countSuffix;
  const mark = (l: readonly string[]) => l.map((p, i) => pages[i] === page ? "[" + p + "]" : p);
  const fits = (l: string[]) => stringWidth("caffeine  " + l.join("  ") + "  " + headerGroup) <= width;
  const tabs = [mark(pages.map((p, i) => i + 1 + " " + p))].find(fits) ?? mark(pages);
  const tabText = tabs.join("  ");
  const header = fits(tabs)
    ? [rich([line("caffeine", "title"), line("  "), ...tabs.flatMap((tab, i) => [line(i ? "  " : ""), line(tab, pages[i] === page ? "accent" : "muted")]), line(" ".repeat(width - stringWidth("caffeine  " + tabText + headerGroup))), line(headerGroup, "muted")])]
    : [rich([line("caffeine", "title"), line(" ".repeat(Math.max(1, width - 8 - stringWidth(headerGroup)))), line(headerGroup, "muted")]), line(pages.indexOf(page) + 1 + "/" + pages.length + "  " + page, "accent")];
  if (t && page !== "Skills" && page !== "Threads") {
    header.push(line(t.title || t.root, "title"));
    header.push(
      line(
        [
          stage(t),
          t.issue ? "Issue " + issueNumber(t.issue) : "",
          t.pr ? "PR " + issueNumber(t.pr) : "",
        ]
          .filter(Boolean)
          .join("   ·   "),
        stateTone(stage(t)),
      ),
    );
    if (t.reason) append(header, wrap(clean(t.reason), width).map((s) => line(s, "error")));
  }
  for (const message of view.notices) header.push(line(message, "dim"));
  const top = header.slice(0, Math.max(1, height - 5));
  if (height >= 15) top.push(line(""));
  const available = Math.max(0, height - top.length - 3);
  let rows = bodyLines(page, view, width, policy, blueprint);
  let position = `${pages.indexOf(page) + 1}/${pages.length} ${page}`;
  let descriptors: number[] | undefined;
  if (page === "Performance") {
    const starts: number[] = [];
    rows.forEach((row, index) => { if (row.start) starts.push(index); });
    const total = starts.length - 1; // The final mark starts the recommendations.
    group = Math.max(0, Math.min(group, total - 1));
    if (total > 0) {
      const head = starts[0]!;
      const cap = available - head;
      const pageStarts = [0];
      let first = 0;
      let current = 0;
      for (let i = 1; i < total; i++) {
        if (starts[i + 1]! - starts[first]! <= cap) continue;
        first = i;
        if (i <= group) current = pageStarts.length;
        pageStarts.push(i);
      }
      const next = Math.max(0, Math.min(current + turn, pageStarts.length - 1));
      first = pageStarts[next]!;
      const end = pageStarts[next + 1] ?? total;
      const skipped = starts[first]! - head;
      if (next !== current) {
        offset = 0;
      } else if (resized) {
        const descriptor = starts[group]! - skipped + 1;
        offset = group > first || descriptor >= available ? descriptor : 0;
      }
      group = first;
      descriptors = starts.slice(first, end).map(start => start - skipped + 1);
      rows = rows.slice(0, head).concat(rows.slice(starts[first], end === total ? rows.length : starts[end]));
      const pageLabel = `Page ${next + 1}/${pageStarts.length} · `;
      const range = `${first + 1}–${end}`;
      position = pageLabel + `groups ${range} of ${total}`;
      if (stringWidth(position) + 4 > width) position = pageLabel + `${range}/${total}`;
    }
  }
  if (page === "Threads") {
    const selected = rows.findIndex((l) => l.tone === "selected");
    if (selected >= 0) offset = Math.min(Math.max(0, selected - 1), Math.max(offset, selected - available + 1));
  }
  offset = Math.max(0, Math.min(offset, Math.max(0, rows.length - available)));
  if (descriptors) {
    const visible = descriptors.findIndex(row => row >= offset && row < offset + available);
    group += visible >= 0 ? visible : Math.max(0, descriptors.findLastIndex(row => row - 1 <= offset));
  }
  if (page === "Threads" && rows.length > available && rows[0]?.text === "[Threads]") rows[0] = section(`Threads (${count})`);
  const visible = rows.slice(offset, offset + available);
  if (page === "Threads" && offset > 0 && rows.length > available && visible.length) visible[0] = section(`Threads (${count})`);
  while (visible.length < available) visible.push(line(""));
  const keys = page === "Performance"
    ? [
        "1–7 views    ← → thread    ↑ ↓ browse    n/p page    r refresh    q quit",
        "1–7 views · ↔ thread · ↕ scroll · n/p page · q quit",
      ].find(hint => stringWidth(hint) <= width) ?? "1–7 view  ↔  ↕  n/p page  q quit"
    : width < 40
      ? "1–7 view  ↔  ↕  q quit"
      : width < 55
        ? "1–7 views · ↔ thread · ↕ scroll · q quit"
        : "1–7 views    ← → thread    ↑ ↓ browse    r refresh    q quit";
  const status =
    rows.length > available && width >= 75 ? "    " + (offset + 1) + "/" + rows.length : "";
  const room = Math.max(1, width - stringWidth(position) - 1);
  const time = refreshedAt ? refreshedAt.toTimeString().slice(0, 5) : "";
  const fullTime = time ? " · refreshed " + time : "";
  const shortTime = time ? " · " + time : "";
  const suffix = stringWidth(source + fullTime) <= room ? fullTime : room >= 8 + stringWidth(shortTime) ? shortTime : "";
  const statusLeft = clip(source, room - stringWidth(suffix)) + suffix;
  const footer = statusLeft + " ".repeat(Math.max(1, width - stringWidth(statusLeft) - stringWidth(position))) + position;
  const lines = append(top, visible, [divider(width), line(footer, "muted"), line(error || keys + status, error ? "error" : "muted")]).slice(
    0,
    height,
  );
  const output = lines.map((item) => margin + paint(item, width, color));
  return { lines: output, offset, group };
}
