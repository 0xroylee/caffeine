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

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/u)) {
    const next = line ? line + " " + word : word;
    if (stringWidth(next) <= width) {
      line = next;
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
const styles = {
  normal: (s: string) => s,
  title: chalk.bold,
  accent: chalk.cyan.bold,
  dim: chalk.dim,
  active: chalk.bold,
  tab: chalk.bgCyan.black.bold,
  running: chalk.blue.bold,
  waiting: chalk.yellow.bold,
  blocked: chalk.red.bold,
  ready: chalk.green.bold,
  review: chalk.magenta.bold,
};
type Tone = keyof typeof styles;
type Span = { text: string; tone: Tone };
type Line = Span & { spans?: Span[] };
const line = (text: string, tone: Tone = "normal"): Line => ({ text: clean(text), tone });
function rich(spans: Span[], tone: Tone = "normal"): Line {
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
  rich(row.spans.map((span) => ({ text: span.text, tone: span.tone ?? "normal" })));
const divider = (width: number) => line("─".repeat(width), "dim");

function paint(item: Line, width: number, color: boolean) {
  const fitted = clip(item.text, width);
  if (!color) return fitted;
  if (!item.spans) return styles[item.tone](fitted);
  // The layout owns the boundaries. Apply ANSI only after clipping whole graphemes.
  const truncated = fitted !== item.text;
  let remaining = fitted.length - (truncated ? 1 : 0);
  let output = "";
  for (const part of item.spans) {
    if (remaining <= 0) break;
    const value = part.text.slice(0, remaining);
    output += styles[part.tone](value);
    remaining -= value.length;
  }
  return styles[item.tone](output + (truncated ? "…" : ""));
}

function stateTone(state: string): Tone {
  switch (state) {
    case "blocked":
    case "failed":
      return "blocked";
    case "queued":
    case "issue filing pending":
    case "awaiting confirmation":
      return "waiting";
    case "running":
    case "started":
      return "running";
    case "review-ready":
    case "brief saved on Board":
    case "ready for kickoff":
      return "ready";
    default:
      return "normal";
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
      return truncate ? [clip(text, cols[i]!)] : wrap(text, cols[i]!);
    });
    const count = Math.max(...columns.map((c) => c.length));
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
  const lines = [...format({ cells: labels }, true, "accent"), divider(width)];
  for (const record of rows)
    lines.push(...format(record, single, record.selected ? "active" : "normal"));
  return lines;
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
  const budget=flow && recovery(flow);
  const reviewStopped = flow && budget?.reviewRoundsRemaining===0 &&
    flow.blueprint.stages[flow.stage]?.action==="fix";
  const workflowHeader = flow ? [
    line(clean(flow.runtime + " → " + flow.target + " · " + flow.checkpoints[flow.index] +
      " · Round " + (reviewStopped ? flow.round-1 : flow.round) + " · " +
      (reviewStopped ? "Blocked" : flow.stage === "end" ? "Completed" : flow.blueprint.stages[flow.stage]!.label)), "accent"),
    ...(budget && flow.stage!=="end" && budget.remaining!==null?note("Attempts remaining "+budget.remaining+
      (budget.remaining>0 && budget.reviewRoundsRemaining!==0 && budget.investigate && flow.blueprint.stages[flow.stage]?.action==="fix" ? " · Investigate and replan":"")):[]),
    ...(budget?.reviewRoundsRemaining!==undefined && flow.stage!=="end" && flow.blueprint.stages[flow.stage]?.action!=="deliver"
      ? note(budget.reviewRoundsRemaining===0?"Review round limit reached · Keep frozen evidence":"Review rounds remaining "+budget.reviewRoundsRemaining):[]),
    ...note("Blueprint " + flow.blueprint.digest.slice(0,12) + " · " + flow.history.length + " transitions" +
      (flow.tree ? " · Tree " + flow.tree.slice(0,12) : "")),
  ] : [];
  if (page === "Performance") {
    const data = view.performance;
    if (!data) return note("Performance records not loaded. Refresh to view them.");
    const lines = [...note("Filters: " + data.filters)];
    if (data.notice) lines.push(...note(data.notice));
    if (!data.samples.length) return [...lines, ...note("No performance samples match these filters.")];
    const groups = summarize(data.samples);
    const format = (m: { mean: number; count: number } | undefined, suffix = "") =>
      m ? `${Number(m.mean.toFixed(1))}${suffix} (${m.count})` : "—";
    for (const group of groups) {
      lines.push(line(""), ...note(`${group.source}${group.suite ? " · suite " + group.suite : ""} · ${group.runtime} · ${group.role} · ${group.category} · ${group.complexity} · ${group.provider}${group.effort ? " · " + group.effort : ""}`));
      const values = [group.model, String(group.count), format(group.firstPass && { mean: group.firstPass.mean * 100, count: group.firstPass.count }, "%"), format(group.defects), format(group.retries), format(group.freshTokens), format(group.durationMs && { mean: group.durationMs.mean / 1000, count: group.durationMs.count }, "s")];
      if (width < 75) {
        lines.push(...note(`Model ${values[0]} · Count ${values[1]} · First pass ${values[2]} · Defects ${values[3]} · Retries ${values[4]} · Fresh ${values[5]} · Time ${values[6]}`));
      } else {
        lines.push(...table(width, ["MODEL", "COUNT", "FIRST PASS", "DEFECTS", "RETRIES", "FRESH", "TIME"], [0, 5, 13, 10, 10, 12, 10], [row(...values)], true));
      }
      const more = [group.score && "Score "+format(group.score), group.cacheRead && "Cache reads "+format(group.cacheRead), group.interruptions && "Interruptions "+format(group.interruptions), group.regressions && "Regressions "+format(group.regressions)].filter(Boolean);
      if(more.length)lines.push(...note(more.join(" · ")));
    }
    lines.push(line(""), line("Recommendations", "title"));
    const suggestions = recommend(data.recommendationSamples ?? data.samples);
    lines.push(...(suggestions.length ? suggestions.flatMap(note) : note("No recommendation: insufficient complete matched evidence or no qualifying efficiency advantage.")));
    lines.push(...note("Averages include only reported values. Parentheses show sample counts. Recommendations include all dates and statuses for visible trial suites. Trial and delivery samples are separate."));
    return lines;
  }
  if (page === "Checkpoints") {
    if (flow && !view.progress)
      return [...workflowHeader, ...flow.checkpoints.map((id,index) =>
        line(clean((flow.stage==="end" || index < flow.index ? "✓ " : index===flow.index ? "● " : "○ ") + id)))];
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
    rows.push(...workflowHeader);
    add(data.title, "title");
    if (view.localRun && data.issue) add(data.issue, "dim");
    add(
      passed + "/" + items.length + " passed  ·  Revision " + data.revision + "  ·  " + savedAt,
      "accent",
    );
    add("User action  " + (data.action ?? "None"), data.action ? "waiting" : "normal");
    for (const unit of data.units) {
      rows.push(line(""));
      const tokens = unit.freshTokens;
      const usage = tokens
        ? `${tokens.used}/${tokens.limit} (${Math.floor((100 * tokens.used) / tokens.limit)}%)`
        : "unreported";
      add(unit.id + "  ·  Fresh tokens  " + usage, "title");
      for (const c of unit.checkpoints) {
        const [symbol, tone] = (
          {
            passed: ["✓", "ready"],
            pending: ["○", "dim"],
            reviewing: ["●", "review"],
            building: ["●", "running"],
            blocked: ["!", "blocked"],
            correcting: ["↻", "waiting"],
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
                ? "ready"
                : r.status === "IN_PROGRESS"
                  ? "review"
                  : "blocked";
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
      ids.push(...Object.keys(stages!).filter(key => !ids.includes(key)));
    }
    const items = ids.map(key => {
      const running = stages?.[key];
      const preview = blueprint.stages[key];
      const label = running?.label ?? preview!.label;
      const owner = running?.worker ?? preview!.roles.map(role => blueprint.roles[role]).join(" / ");
      const transitions = running
        ? Object.entries(running.next).map(([label, target]) => ({ target, label }))
        : Object.entries(preview!.next ?? {}).map(([target, label]) => ({ target, label }));
      const detail = [running ? running.check : preview?.summary, ...transitions.map(edge =>
        edge.label + " → " + (flow ? stages?.[edge.target]?.label ?? "End" : blueprint.stages[edge.target]!.label))].filter(Boolean).join(" · ");
      const last = flow?.history.findLast(event => event.stage === key && event.checkpoint === flow.checkpoints[flow.index]);
      const [prefix, tone] = flow?.stage === key ? ["● ", "running"] as const : last?.outcome === "pass" ? ["✓ ", "ready"] as const : last?.outcome === "fail" ? ["! ", "blocked"] as const : ["", flow ? "normal" : preview?.tone ?? "normal"] as const;
      return { label, owner, detail, transitions, prefix, tone };
    });
    const graphIds = items.some(item => item.transitions.some(edge => edge.target === "end")) && flow ? [...ids, "end"] : ids;
    const nodes: GraphNode[] = items.map(item => ({ text: graphLabel(item.prefix + item.label), ...(item.tone === "normal" ? {} : { tone: item.tone }) }));
    if (graphIds.length > ids.length) nodes.push({ text: "End" });
    const edges: GraphEdge[] = items.flatMap((item, from) => item.transitions.map(edge => ({ from, to: graphIds.indexOf(edge.target), label: graphLabel(edge.label) })));
    const art = renderGraph(nodes, edges, width);
    const graph = art ? [...art.map(graphLine), line(""), ...items.flatMap(item => legend(item.label, item.owner, item.detail))] : table(
      width,
      compact ? ["STAGE", "OWNER / HANDOFF"] : ["STAGE", "OWNER", "HANDOFF"],
      compact ? [flow ? 16 : 9, 0] : [flow ? 20 : 9, flow ? 20 : 21, 0],
      items.map((item): TableRow => ({
        cells: compact ? [item.prefix + item.label, item.detail ? item.owner + " · " + item.detail : item.owner] : [item.prefix + item.label, item.owner, item.detail],
        // The table keeps its baseline tones; only the graph colours a failed stage.
        tones: [flow && item.tone === "blocked" ? "normal" : item.tone],
      })),
    );
    if (flow) return [...workflowHeader, ...graph];
    const t = view.selected;
    if (t)
      graph.push(
        line(""),
        line("Selected thread", "title"),
        ...table(
          width,
          ["FIELD", "VALUE"],
          [8, 0],
          [
            row("Root", t.root),
            ...(t.issue ? [row("Issue", t.issue)] : []),
            ...(t.pr ? [row("PR", t.pr)] : []),
          ],
        ),
      );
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
        tones: ["tab", "normal", stateTone(stage(t)), "accent"],
      }),
    );
    return table(
      width,
      compact ? ["", "THREAD", "STATE"] : ["", "THREAD", "STATE", "ISSUE"],
      compact ? [1, 0, Math.min(18, Math.floor(width / 3))] : [1, 0, 20, 7],
      rows,
      true,
    );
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
        if (rows.length) lines.push(...table(width, ["UTC", "EVENT"], [8, 0], rows), line(""));
        rows.length = 0;
        day = stamp.slice(0, 10);
        lines.push(line(day, "title"));
      }
      const eventTone = e.source === "Delivery" ? stateTone(e.text) : "normal";
      rows.push(
        compact
          ? { cells: [stamp.slice(11), e.source + " · " + e.text], tones: ["dim", eventTone] }
          : {
              cells: [stamp, e.source, e.text],
              tones: ["dim", e.source === "Board" ? "accent" : "review", eventTone],
            },
      );
    }
    return [
      ...lines,
      ...table(
        width,
        compact ? ["UTC", "EVENT"] : ["UTC", "SOURCE", "EVENT"],
        compact ? [8, 0] : [19, 8, 0],
        rows,
      ),
    ];
  }
  if (page === "Workers") {
    const local = (view.localJobs ?? []).flatMap((job) => [
      line(`${job.id} · ${job.owner} · ${job.delivery ? job.delivery.role+" · " : ""}${job.status}`, stateTone(job.status)),
      ...note([
        job.target,
        job.operation ? `op ${job.operation.seq} ${job.operation.state}` : null,
        job.operation?.input ? `receipt ${job.operation.input}` : null,
        job.observedAt ? `observed ${job.observedAt}` : null,
        job.lastObservation ? `last saved ${job.lastObservation.status} ${job.lastObservation.at}` : null,
        `actions ${job.actions.join(", ")}`,
      ].filter(Boolean).join(" · ")),
    ]);
    const configured = table(
      width,
      ["ROLE KEY", "BLUEPRINT ROLE"],
      [13, 0],
      flow ? Object.entries(flow.blueprint.stages).map(([id,stage])=>row(id,stage.worker)) :
        Object.entries(blueprint.roles).map(([id, label]) => row(id, label)),
    );
    const roles = view.workers.map(
      (w): TableRow => ({
        cells: [w.role, w.details ? w.id + " · " + w.details : w.id],
        tones: [w.role === "Reviewer" ? "review" : w.role === "Implementer" ? "running" : "accent"],
      }),
    );
    const result = [
      ...workflowHeader,
      ...(local.length ? [line("Local jobs", "title"), ...local, line("")] : []),
      ...configured,
      line(""),
      ...(roles.length
        ? table(width, ["DELIVERY ROLE", "RECORDED AGENT ID"], [14, 0], roles)
        : note("No agent IDs recorded for this thread.")),
    ];
    if (view.selected?.runId && roles.length === 1)
      result.push(...note("Implementer and reviewer IDs unavailable in the release evidence."));
    if (view.herdr) {
      result.push(line(""), line("Open Pi sessions in Herdr", "title"));
      if (view.herdr.note) result.push(...note(view.herdr.note));
      else
        result.push(
          ...table(
            width,
            ["ROLE", "PANE", "STATUS"],
            [Math.min(25, Math.floor(width / 3)), 0, 9],
            view.herdr.panes.map((p) => row(p.role, p.pane, p.status)),
          ),
        );
    }
    result.push(
      line(""),
      line("Issue workspace", "title"),
      ...note("Saved statuses include earlier attempts."),
    );
    if (!view.agents.length) return [...result, ...note("No matching local Paseo agent records.")];
    const rows = view.agents.map((a) =>
      compact
        ? row(a.title + " · " + a.provider + " · " + a.status, a.id)
        : row(a.title, a.provider, a.status, a.id),
    );
    return [
      ...result,
      ...table(
        width,
        compact ? ["AGENT / STATUS", "ID"] : ["AGENT", "PROVIDER", "STATUS", "ID"],
        compact
          ? [Math.max(12, Math.floor(width / 2)), 0]
          : [0, 10, 10, Math.min(36, Math.floor(width / 3))],
        rows,
      ),
    ];
  }
  const localPath = relative(process.cwd(), policy.file);
  const policyPath =
    isAbsolute(policy.file) && !localPath.startsWith(".." + sep) ? localPath : policy.file;
  const result = [
    line("Skill allowlist", "title"),
    ...wrap(clean(policyPath), width).map((s) => line(s)),
    ...note(
      "Edit defaults for skills loaded at role entry. Use onDemand for task-specific skills.",
    ),
    line(""),
  ];
  if (!policy.defaults) return [...result, ...note("Cannot read role defaults from this file.")];
  return [
    ...result,
    ...table(
      width,
      ["ROLE", "DEFAULT SKILLS"],
      [13, 0],
      Object.entries(policy.defaults).map(([role, skills]) => row(role, skills.join(", ") || "—")),
    ),
    line(""),
    ...note("Task-specific MCP starts at zero by policy. Effective tools depend on the launcher."),
  ];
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
  out.push(...view.notices);
  const visiblePages = selectedPage
    ? [selectedPage]
    : pages.filter((page) => page !== "Threads" || !singleThread);
  const snapshotView = singleThread && t ? { ...view, threads: [t] } : view;
  for (const page of visiblePages) {
    out.push("", page, ...body(page, snapshotView, 112, policy, blueprint).map((l) => l.text));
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
) {
  const margin = columns >= 42 ? "  " : "";
  const width = Math.max(1, columns - 1 - margin.length * 2);
  const t = view.selected;
  const count = t ? view.threads.indexOf(t) + 1 + "/" + view.threads.length : "";
  const brand = "CAFFEINE";
  const group = view.localRun
    ? "Local run"
    : width < 44
      ? count
      : (view.sourceLabel ?? "Workflow") + (count ? "  ·  " + count : "");
  const header = [
    line(
      brand + " ".repeat(Math.max(1, width - brand.length - stringWidth(group))) + group,
      "accent",
    ),
  ];
  const tabs = pages.map((p, i) => (p === page ? "[" + (i + 1) + " " + p + "]" : i + 1 + " " + p));
  header.push(
    stringWidth(tabs.join("  ")) > width
      ? line(pages.indexOf(page) + 1 + "/" + pages.length + "  " + page, "tab")
      : rich(
          tabs.flatMap((tab, i) => [
            line(i ? "  " : ""),
            line(tab, pages[i] === page ? "tab" : "dim"),
          ]),
        ),
    divider(width),
  );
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
    if (t.reason) header.push(...wrap(clean(t.reason), width).map((s) => line(s, "blocked")));
  }
  for (const message of view.notices) header.push(line(message, "dim"));
  const top = header.slice(0, Math.max(1, height - 5));
  if (height >= 15) top.push(line(""));
  const available = Math.max(0, height - top.length - 1);
  const rows = body(page, view, width, policy, blueprint);
  if (page === "Threads") {
    const selected = rows.findIndex((l) => l.tone === "active");
    if (selected >= 0) offset = Math.min(selected, Math.max(offset, selected - available + 1));
  }
  offset = Math.max(0, Math.min(offset, Math.max(0, rows.length - available)));
  const visible = rows.slice(offset, offset + available);
  while (visible.length < available) visible.push(line(""));
  const keys =
    width < 40
      ? "1–7 view  ↔  ↕  q quit"
      : width < 55
        ? "1–7 views · ↔ thread · ↕ scroll · q quit"
        : "1–7 views    ← → thread    ↑ ↓ browse    r refresh    q quit";
  const status =
    rows.length > available && width >= 75 ? "    " + (offset + 1) + "/" + rows.length : "";
  const lines = [...top, ...visible, line(error || keys + status, error ? "blocked" : "dim")].slice(
    0,
    height,
  );
  const output = lines.map((item) => margin + paint(item, width, color));
  return { lines: output, offset };
}
