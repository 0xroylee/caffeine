import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
import * as Schema from "effect/Schema";
import type { BoardView } from "./board-view.ts";

const Pi = Schema.Literal("pi");
const isPiRun = Schema.is(
  Schema.Struct({
    provider: Pi,
    runtimeInfo: Schema.Struct({ provider: Pi, sessionId: Schema.String }),
    persistence: Schema.Struct({
      provider: Pi,
      sessionId: Schema.String,
      nativeHandle: Schema.String,
    }),
  }),
);
export function piSessionPath(run: unknown) {
  if (
    isPiRun(run) &&
    run.runtimeInfo.sessionId &&
    run.runtimeInfo.sessionId === run.persistence.sessionId &&
    isAbsolute(run.persistence.nativeHandle)
  )
    return run.persistence.nativeHandle;
  return undefined;
}

const list = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({ agents: Schema.Array(Schema.Unknown) }),
  }),
);
const isPiPane = Schema.is(
  Schema.Struct({
    agent: Pi,
    cwd: Schema.String,
    pane_id: Schema.String,
    agent_status: Schema.String,
    agent_session: Schema.Struct({
      agent: Pi,
      source: Schema.Literal("herdr:pi"),
      kind: Schema.Literal("path"),
      value: Schema.String,
    }),
  }),
);

export type HerdrView = { panes: { role: string; pane: string; status: string }[]; note?: string };

export function readHerdrSessions(view: BoardView): HerdrView {
  const bindings = view.agents.flatMap((agent) => {
    const roles = view.workers.filter((w) => w.id === agent.id);
    if (!agent.piSession || !roles.length) return [];
    return [{ role: roles.map((w) => w.role).join(" / "), ...agent.piSession }];
  });
  if (!bindings.length)
    return { panes: [], note: "No uniquely bound Pi session in the saved delivery roles." };
  try {
    const raw = execFileSync("herdr", ["agent", "list"], {
      encoding: "utf8",
      timeout: 1000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const agents = list(JSON.parse(raw)).result.agents.filter(isPiPane);
    const panes = bindings.flatMap((binding) => {
      const hits = agents.filter(
        (a) => a.cwd === binding.checkout && a.agent_session.value === binding.path,
      );
      const [hit] = hits;
      return hits.length === 1 && hit?.pane_id && hit.agent_status
        ? [{ role: binding.role, pane: hit.pane_id, status: hit.agent_status }]
        : [];
    });
    return panes.length
      ? { panes }
      : { panes, note: "No unique open Herdr pane matches the recorded Pi sessions." };
  } catch {
    return { panes: [], note: "Herdr unavailable. Check the CLI and local server." };
  }
}
