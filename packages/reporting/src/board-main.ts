import { setting } from "@caffeine/core/shared/environment";
import { statSync } from "node:fs";
import { emitKeypressEvents } from "node:readline";
import type { Key } from "node:readline";
import { parseArgs } from "node:util";
import { status as upgradeStatus } from "@caffeine/core/upgrade/state";
import { resolveBaseline } from "@caffeine/core/intake-task/repo-config";
import { readBlueprint } from "./board-blueprint.ts";
import { readHerdrSessions } from "./board-herdr.ts";
import { emptyBoard, loadLocalProgress, type ScopedBoardViews } from "./board-view.ts";
import { larkViews } from "@caffeine/core/shared/lark-views";
import { boardFrame, clean, colorEnabled, pages, readBoardPolicy, snapshot } from "./board-layout.ts";
import { jobStatePath } from "@caffeine/core/jobs/runtime";
import { samplesFile } from "@caffeine/core/performance/store";
import { readListedJobs } from "@caffeine/core/jobs/store";
import { reportingPlugin } from "./plugin.ts";
import { readRunIndex } from "./board-runs.ts";

const usage = [
  "Usage: caffeine board [--blueprint FILE] [--view NAME] [--herdr] [--snapshot]",
  "       caffeine board --run RUN_DIRECTORY [--snapshot]   Show local checkpoint progress.",
  "       caffeine board --runs DIR [--snapshot]   Count saved runs on the Blueprint page.",
  "       caffeine board --repo DIR [--snapshot]   Show the project's active upgrade and latest benchmark.",
  "       caffeine board --scope GROUP_DIRECTORY [--thread ROOT_ID]   Read saved Lark records.",
  "Views: " + pages.join(", ").toLowerCase() + ". A snapshot with --view prints only that page.",
  "Performance filters: --category NAME --complexity NAME --lookback DAYS --source delivery|trial --role NAME --status passed|failed|pending.",
  "Add --herdr to show matching open Pi sessions on the Workers page (read-only).",
  "The optional Lark plugin can infer --scope from CAFFEINE_LARK_STATE, LARK_APP_ID and CAFFEINE_LARK_CHAT_ID.",
  "With no settings, display the default delivery workflow. CAFFEINE_DELIVERY_STATE adds worker evidence.",
  "Set CAFFEINE_BOARD_BLUEPRINT or use --blueprint to load a local YAML blueprint.",
].join("\n");

function storeStamp() {
  try {
    const stat = statSync(samplesFile(), { throwIfNoEntry: false });
    return stat ? `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}` : "";
  } catch (cause) {
    return "!" + (cause as NodeJS.ErrnoException).code;
  }
}

async function run() {
  const { values } = parseArgs({
    options: {
      run: { type: "string" },
      runs: { type: "string" },
      repo: { type: "string" },
      scope: { type: "string" },
      thread: { type: "string" },
      blueprint: { type: "string" },
      view: { type: "string" },
      category: { type: "string" },
      complexity: { type: "string" },
      lookback: { type: "string" },
      source: { type: "string" },
      role: { type: "string" },
      status: { type: "string" },
      herdr: { type: "boolean" },
      snapshot: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  for (const option of ["run", "runs"] as const) {
    if (values[option] !== undefined && (!values[option] || values.scope !== undefined || values.thread !== undefined))
      throw new Error(`Use --${option} DIR separately from --scope and --thread.`);
  }
  const requested = values.view ?? (values.run ? "checkpoints" : undefined);
  const selectedPage = pages.find((page) => page.toLowerCase() === requested);
  if (values.view !== undefined && !selectedPage)
    throw new Error("Unknown view. Choose " + pages.join(", ").toLowerCase() + ".");
  if (values.source !== undefined && !["delivery", "trial"].includes(values.source))
    throw new Error("Source must be delivery or trial.");
  if (values.status !== undefined && !["passed", "failed", "pending"].includes(values.status))
    throw new Error("Status must be passed, failed or pending.");
  const days = values.lookback === undefined ? undefined : Number(values.lookback);
  if (days !== undefined && (!Number.isFinite(days) || days <= 0))
    throw new Error("Lookback must be a positive number of days.");
  const state = setting("LARK_STATE"), app = process.env.LARK_APP_ID, chat = setting("LARK_CHAT_ID");
  let scope = values.scope;
  // The fixed Lark module satisfies ScopedBoardViews in the compile-only contract check.
  const plugin =
    !values.run && !values.runs && (scope || (state && app && chat))
      ? (await larkViews()) as ScopedBoardViews
      : undefined;
  if (!scope && plugin && state && app && chat) scope = plugin.groupDirectory(state, app, chat);
  const { stdin, stdout } = process;
  const printSnapshot = values.snapshot || !stdin.isTTY || !stdout.isTTY;
  let page = selectedPage ? pages.indexOf(selectedPage) : 0;
  const project = values.repo === undefined ? undefined : resolveBaseline(values.repo).repo;
  const blueprintPath = values.blueprint ?? setting("BOARD_BLUEPRINT");
  let root = values.thread;
  let stamp = "";
  const load = () => {
    const showHerdr =
      values.herdr && (pages[page] === "Workers" || (printSnapshot && !selectedPage));
    const view = scope && plugin
      ? plugin.readBoard(scope, root, setting("DELIVERY_STATE"), undefined, showHerdr)
      : emptyBoard();
    if (values.run) { loadLocalProgress(view, values.run); view.statusSource = values.run; }
    else if (plugin && (["Checkpoints","Blueprint","Workers"].includes(pages[page]!) || (printSnapshot && !selectedPage)))
      plugin.loadProgress(view, undefined, setting("DELIVERY_STATE"));
    if (scope) view.statusSource = scope;
    else if (pages[page] === "Blueprint" || (printSnapshot && !selectedPage))
      view.runs = readRunIndex(values.runs);
    if (view.progressNotice && (values.run || pages[page] === "Blueprint")) view.notices.push(view.progressNotice);
    if (view.workflow && blueprintPath) view.notices.push("Showing the pinned run. The display-only blueprint applies to standalone previews.");
    if (!scope && !values.run && pages[page] !== "Performance")
      view.notices.push("Blueprint only. Use --run DIR to see a saved run.");
    if (project) {
      const state = upgradeStatus(project);
      view.notices.push("Upgrade · " + (state.active ? "Active " + state.active.slice(0,12) : "Using repository defaults"));
      if (state.lastTrial) view.notices.push("Benchmark · " + clean(state.lastTrial));
    }
    if (root && !view.selected) throw new Error("Unknown thread in this group: " + root);
    if (pages[page] === "Performance" || (printSnapshot && !selectedPage)) {
      const filters = [values.category && `category ${values.category}`, values.complexity && `complexity ${values.complexity}`, days !== undefined && `last ${days} days`, values.source && `source ${values.source}`, values.role && `role ${values.role}`, values.status && `status ${values.status}`].filter(Boolean).join(" · ") || "all samples";
      try {
        const cutoff = days === undefined ? undefined : Date.now() - days * 86400000;
        stamp = storeStamp();
        const samples = reportingPlugin.implementations.reporting.readSamples().filter(s =>
          (!values.category || s.category === values.category) &&
          (!values.complexity || s.complexity === values.complexity) &&
          (!values.source || s.source === values.source) &&
          (!values.role || s.role === values.role));
        const displayed = samples.filter(s =>
          (!values.status || s.status === values.status) &&
          (cutoff === undefined || (Date.parse(s.at) >= cutoff && Date.parse(s.at) <= Date.now())));
        const suites = new Set(displayed.map(s => s.suite));
        const recommendationSamples = samples.filter(s => s.source === "trial" && suites.has(s.suite));
        view.performance = { samples: displayed, recommendationSamples, filters, ...(setting("PERFORMANCE") === "off" ? { notice: "Performance collection is off." } : {}) };
      } catch {
        view.performance = { samples: [], filters, notice: "Performance records unavailable." };
      }
    }
    if (showHerdr) view.herdr = readHerdrSessions(view);
    if (pages[page] === "Workers" || (printSnapshot && !selectedPage)) {
      try {
        const { jobs, notices } = readListedJobs(jobStatePath());
        view.localJobs = values.run && view.workflow
          ? jobs.filter(job => job.delivery && job.delivery.id === view.progress?.data.coordinatorId)
          : jobs;
        for (const notice of notices) view.notices.push(notice);
      } catch {
        view.localJobs = [];
        view.notices.push("Local job records unavailable. Saved data was retained.");
      }
    }
    return view;
  };
  let view = load();
  let refreshedAt = new Date();
  root = view.selected?.root;
  let policy = readBoardPolicy();
  let blueprint = readBlueprint(view.workflow ? undefined : blueprintPath, plugin?.blueprint);
  if (printSnapshot) {
    console.log(snapshot(view, policy, Boolean(values.thread), blueprint, selectedPage));
    return;
  }
  let scroll = 0,
    group = 0,
    turn = 0,
    error = "",
    closed = false;
  let resizeGroup: number | undefined;
  const render = (resized = false) => {
    // A wider viewport can reveal earlier groups. Retain the original resize
    // target until navigation or a reload changes the view.
    resizeGroup = resized ? resizeGroup ?? group : undefined;
    const frame = boardFrame(
      view,
      policy,
      pages[page]!,
      stdout.columns,
      stdout.rows,
      resized ? 0 : scroll,
      colorEnabled(process.env, stdout.getColorDepth()),
      error,
      blueprint,
      refreshedAt,
      resizeGroup ?? group,
      turn,
      resized,
    );
    scroll = frame.offset;
    group = frame.group;
    turn = 0;
    stdout.write("\x1b[H" + frame.lines.map((text) => text + "\x1b[K").join("\r\n"));
  };
  const resize = () => {
    render(pages[page] === "Performance");
  };
  const refresh = () => {
    try {
      view = load();
      policy = readBoardPolicy();
      root = view.selected?.root;
      blueprint = readBlueprint(view.workflow ? undefined : blueprintPath, plugin?.blueprint);
      error = "";
      refreshedAt = new Date();
    } catch (cause) {
      error = "Refresh failed · " + String(cause);
    }
    render();
  };
  const move = (delta: number) => {
    const current = view.threads.findIndex((row) => row.root === root);
    const next = view.threads[Math.max(0, Math.min(view.threads.length - 1, current + delta))];
    if (next && next.root !== root) {
      root = next.root;
      if (page !== 1) scroll = 0;
      refresh();
    }
  };
  const raw = stdin.isRaw;
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    stdin.off("keypress", keypress);
    stdout.off("resize", resize);
    process.off("SIGTERM", close);
    process.off("SIGINT", close);
    process.off("exit", close);
    stdin.setRawMode(raw);
    stdin.pause();
    stdout.write("\x1b[?25h\x1b[?1049l");
  }
  function keypress(_: string, key: Key) {
    if (key.name === "q" || (key.ctrl && key.name === "c")) {
      close();
      return;
    }
    if (key.name === "left" || key.name === "right") {
      move(key.name === "left" ? -1 : 1);
      return;
    }
    if (key.name === "up" || key.name === "down") {
      const delta = key.name === "up" ? -1 : 1;
      if (page === 1) {
        move(delta);
        return;
      }
      scroll += delta;
      if (pages[page] === "Performance") {
        render();
        return;
      }
    } else if (pages[page] === "Performance" &&
      (key.name === "n" || key.name === "pagedown" || key.name === "p" || key.name === "pageup")) {
      turn = key.name === "n" || key.name === "pagedown" ? 1 : -1;
      render();
      return;
    } else if (key.name === "r") {
      refresh();
      return;
    } else if (key.name === "tab") {
      page = (page + 1) % pages.length;
      scroll = group = 0;
    } else if (/^[1-7]$/.test(key.name ?? "")) {
      page = Number(key.name) - 1;
      scroll = group = 0;
    } else return;
    if (
      pages[page] === "Checkpoints" || pages[page] === "Performance" ||
      (pages[page] === "Blueprint" && !scope && !view.runs) ||
      (pages[page] === "Workers" && (!view.localJobs || (values.herdr && !view.herdr)))
    ) {
      refresh();
      return;
    }
    render();
  }
  emitKeypressEvents(stdin);
  const timer = setInterval(() => {
    if (pages[page] === "Performance" && !error && storeStamp() === stamp) return;
    refresh();
  }, 3000);
  process.once("exit", close);
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  stdout.on("resize", resize);
  stdin.setRawMode(true);
  stdin.on("keypress", keypress);
  stdin.resume();
  stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J");
  render();
}

try {
  await run();
} catch (cause) {
  console.error(clean(cause instanceof Error ? cause.message : String(cause)));
  process.exitCode = 1;
}
