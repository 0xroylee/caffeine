import { emitKeypressEvents } from "node:readline";
import type { Key } from "node:readline";
import { parseArgs } from "node:util";
import { readBlueprint } from "./board-blueprint.ts";
import { readHerdrSessions } from "./board-herdr.ts";
import { emptyBoard, loadProgress, readBoard } from "./board-view.ts";
import { groupDirectory } from "./state-paths.ts";
import { boardFrame, clean, pages, readBoardPolicy, snapshot } from "./board-layout.ts";
import { jobStatePath } from "../workers/runtime.ts";
import { readJobs } from "../workers/store.ts";

const usage = [
  "Usage: board [--scope GROUP_DIRECTORY] [--thread LARK_ROOT_ID] [--blueprint FILE] [--view NAME] [--herdr] [--snapshot]",
  "       board --run RUN_DIRECTORY [--snapshot]   Show local checkpoint progress without Lark.",
  "Views: " + pages.join(", ").toLowerCase() + ". A snapshot with --view prints only that page.",
  "Add --herdr to show matching open Pi sessions on the Workers page (read-only).",
  "With no scope, use COFFEE_LARK_STATE, LARK_APP_ID and COFFEE_LARK_CHAT_ID.",
  "With no settings, display the workflow blueprint. COFFEE_DELIVERY_STATE adds worker evidence.",
  "Set COFFEE_BOARD_BLUEPRINT or use --blueprint to load a local YAML blueprint.",
].join("\n");
function run() {
  const { values } = parseArgs({
    options: {
      run: { type: "string" },
      scope: { type: "string" },
      thread: { type: "string" },
      blueprint: { type: "string" },
      view: { type: "string" },
      herdr: { type: "boolean" },
      snapshot: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (
    values.run !== undefined &&
    (!values.run || values.scope !== undefined || values.thread !== undefined)
  )
    throw new Error("Use --run DIR separately from --scope and --thread.");
  const requested = values.view ?? (values.run ? "checkpoints" : undefined);
  const selectedPage = pages.find((page) => page.toLowerCase() === requested);
  if (values.view !== undefined && !selectedPage)
    throw new Error("Unknown view. Choose " + pages.join(", ").toLowerCase() + ".");
  const { COFFEE_LARK_STATE: state, LARK_APP_ID: app, COFFEE_LARK_CHAT_ID: chat } = process.env;
  let scope = values.scope;
  if (!values.run && !scope && (state || app || chat)) {
    if (!state || !app || !chat)
      throw new Error("Set all three Lark settings or pass --scope GROUP_DIRECTORY.");
    scope = groupDirectory(state, app, chat);
  }
  const { stdin, stdout } = process;
  const printSnapshot = values.snapshot || !stdin.isTTY || !stdout.isTTY;
  let page = selectedPage ? pages.indexOf(selectedPage) : 0;
  const blueprintPath = values.blueprint ?? process.env.COFFEE_BOARD_BLUEPRINT;
  let root = values.thread;
  const load = () => {
    const showHerdr =
      values.herdr && (pages[page] === "Workers" || (printSnapshot && !selectedPage));
    const view = scope
      ? readBoard(scope, root, process.env.COFFEE_DELIVERY_STATE, undefined, showHerdr)
      : emptyBoard();
    if (values.run) view.localRun = true;
    if (values.run || ["Checkpoints","Blueprint","Workers"].includes(pages[page]!) || (printSnapshot && !selectedPage))
      loadProgress(view, values.run, process.env.COFFEE_DELIVERY_STATE);
    if (view.progressNotice && (values.run || pages[page] === "Blueprint")) view.notices.push(view.progressNotice);
    if (view.workflow && blueprintPath) view.notices.push("Showing the pinned run. The display-only blueprint applies to standalone previews.");
    if (!scope && !values.run)
      view.notices.push("Blueprint only. Supply a group scope to see its threads.");
    if (root && !view.selected) throw new Error("Unknown thread in this group: " + root);
    if (showHerdr) view.herdr = readHerdrSessions(view);
    if (pages[page] === "Workers" || (printSnapshot && !selectedPage)) {
      try {
        const { jobs, notices } = readJobs(jobStatePath());
        view.localJobs = values.run && view.workflow
          ? jobs.filter(job => job.delivery && job.delivery.id === view.progress?.data.coordinatorId)
          : jobs;
        view.notices.push(...notices);
      } catch {
        view.localJobs = [];
        view.notices.push("Local job records unavailable. Saved data was retained.");
      }
    }
    return view;
  };
  let view = load();
  root = view.selected?.root;
  let policy = readBoardPolicy();
  let blueprint = readBlueprint(view.workflow ? undefined : blueprintPath);
  if (printSnapshot) {
    console.log(snapshot(view, policy, Boolean(values.thread), blueprint, selectedPage));
    return;
  }
  let scroll = 0,
    error = "",
    closed = false;
  const render = () => {
    const frame = boardFrame(
      view,
      policy,
      pages[page]!,
      stdout.columns,
      stdout.rows,
      scroll,
      !process.env.NO_COLOR && process.env.TERM !== "dumb" && stdout.getColorDepth() > 1,
      error,
      blueprint,
    );
    scroll = frame.offset;
    stdout.write("\x1b[H" + frame.lines.map((text) => text + "\x1b[K").join("\r\n"));
  };
  const refresh = () => {
    try {
      view = load();
      policy = readBoardPolicy();
      root = view.selected?.root;
      blueprint = readBlueprint(view.workflow ? undefined : blueprintPath);
      error = "";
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
    stdout.off("resize", render);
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
    } else if (key.name === "r") {
      refresh();
      return;
    } else if (key.name === "tab") {
      page = (page + 1) % pages.length;
      scroll = 0;
    } else if (/^[1-6]$/.test(key.name ?? "")) {
      page = Number(key.name) - 1;
      scroll = 0;
    } else return;
    if (
      pages[page] === "Checkpoints" ||
      (pages[page] === "Workers" && (!view.localJobs || (values.herdr && !view.herdr)))
    ) {
      refresh();
      return;
    }
    render();
  }
  emitKeypressEvents(stdin);
  const timer = setInterval(refresh, 3000);
  process.once("exit", close);
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  stdout.on("resize", render);
  stdin.setRawMode(true);
  stdin.on("keypress", keypress);
  stdin.resume();
  stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J");
  render();
}

try {
  run();
} catch (cause) {
  console.error(clean(cause instanceof Error ? cause.message : String(cause)));
  process.exitCode = 1;
}
