import { randomUUID } from "node:crypto";
import { lstatSync, chmodSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createServer } from "node:net";

type PiContext = {
  model?: { provider: string; id: string };
  isIdle(): boolean;
  hasPendingMessages(): boolean;
  sessionManager: { getSessionId(): string; getSessionFile(): string | undefined };
};
type Pi = {
  registerFlag(name: string, options: { description: string; type: "string" }): void;
  getFlag(name: string): unknown;
  on(
    event: "session_start" | "session_shutdown" | "agent_end",
    callback: (event: unknown, ctx: PiContext) => void,
  ): void;
  on(
    event: "tool_call",
    callback: (event: {
      toolName: string;
      input: { path?: string };
    }) => { block: true; reason: string } | undefined,
  ): void;
  getActiveTools(): string[];
  getThinkingLevel(): string;
  sendUserMessage(text: string): void;
};

// Restrict managed Pi file operations. Trusted project checks still execute on the host.
export function allowedPath(root: string, raw: string) {
  if (!raw || /^[@~]/.test(raw) || raw.split(sep).includes("..")) return false;
  const names = relative(root, resolve(root, raw)).split(sep);
  let current = root;
  for (const name of names) {
    if (name === ".." || name.toLowerCase() === ".git" || name.toLowerCase().startsWith(".env"))
      return false;
    current = join(current, name);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1)) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

// Pi loads this file in the actual worker so lookup and submission share its session.
export default function (pi: Pi) {
  for (const [name, description] of [
    ["caffeine-worker-socket", "Private Caffeine socket"],
    ["caffeine-worker-token", "Caffeine launch token"],
    ["caffeine-worker-session", "Caffeine session file"],
  ] as const)
    pi.registerFlag(name, { description, type: "string" });
  let active: ReturnType<typeof createServer> | undefined;
  let managed: { role: string; run: string; tools: string[] } | undefined;
  let assignment = false;
  let planning = false;
  let assignmentFile: string | undefined;
  let assignmentParts = 0;
  pi.on("tool_call", ({ toolName, input }) => {
    if (!managed) return;
    const path = input.path ?? ".";
    const part = path.match(/-([1-9]\d*)\.txt$/);
    const name = relative(managed.run, path);
    const assigned =
      part &&
      Number(part[1]) <= assignmentParts &&
      path.replace(/-\d+\.txt$/, "-1.txt") === assignmentFile &&
      /^(?:CP[1-9]\d*\/)?round-[1-9]\d*(?:-attempt-[1-9]\d*)?\/assignment-[a-f0-9]{64}-[1-9]\d*\.txt$/.test(name);
    const review =
      managed.role === "reviewer" &&
      /^(?:CP[1-9]\d*\/)?round-[1-9]\d*(?:-attempt-[1-9]\d*)?\/(candidate\.diff|check-[0-9]+\.log)$/.test(name);
    const evidence = toolName === "read" && (assigned || review) && allowedPath(managed.run, path);
    if (
      !assignment ||
      (planning && (toolName === "write" || toolName === "edit")) ||
      !managed.tools.includes(toolName) ||
      (!evidence && !allowedPath(process.cwd(), path))
    )
      return { block: true, reason: "Outside the managed Pi assignment." };
    return;
  });
  pi.on("session_start", (_event, ctx) => {
    const path = pi.getFlag("caffeine-worker-socket");
    const token = pi.getFlag("caffeine-worker-token");
    const sessionFile = pi.getFlag("caffeine-worker-session");
    const session = ctx.sessionManager.getSessionId();
    const pane = process.env.ORCA_PANE_KEY;
    const cwd = process.cwd();
    if (
      typeof path !== "string" ||
      typeof token !== "string" ||
      sessionFile !== ctx.sessionManager.getSessionFile()
    )
      return;
    const generation = randomUUID();
    const endpoint = join(dirname(path), `p-${generation.slice(0, 12)}.sock`);
    let accepting = false;
    const server = createServer((connection) => {
      connection.setTimeout(2500, () => connection.destroy());
      connection.on("error", () => connection.destroy());
      connection.setEncoding("utf8");
      let input = "";
      connection.on("data", (chunk: string) => {
        input += chunk;
        if (Buffer.byteLength(input) > 80_000) return connection.destroy();
        if (!input.endsWith("\n")) return;
        connection.removeAllListeners("data");
        const reply = (value: object) => connection.end(JSON.stringify(value) + "\n");
        try {
          const request = JSON.parse(input);
          if (
            !accepting ||
            active !== server ||
            request.token !== token ||
            ctx.sessionManager.getSessionId() !== session ||
            ctx.sessionManager.getSessionFile() !== sessionFile ||
            process.cwd() !== cwd ||
            (request.pane !== undefined && request.pane !== pane)
          )
            return reply({ refused: "Worker identity changed." });
          const profile = request.profile;
          if (profile && pi.getThinkingLevel() !== (profile.thinking ?? "off")) {
            const hint = profile.thinking !== undefined
              ? " Set backends.orca.thinking in workers.yaml to a supported level before starting a new run."
              : "";
            return reply({
              refused: `Pi thinking differs from the pinned level (expected ${profile.thinking ?? "off"}, got ${pi.getThinkingLevel()}).${hint}`,
            });
          }
          if (
            profile &&
            (ctx.model?.provider !== profile.provider ||
              ctx.model?.id !== profile.model ||
              JSON.stringify(pi.getActiveTools().sort()) !==
                JSON.stringify([...profile.tools].sort()))
          )
            return reply({
              refused: "Pi model or tools differ from the managed delivery.",
            });
          if (profile) managed = profile;
          const ready = ctx.isIdle() && !ctx.hasPendingMessages();
          if (request.kind === "identify")
            return reply({ session, generation, ready, verified: !!profile, pane, cwd, file: sessionFile, processId: process.pid });
          if (
            request.kind !== "submit" ||
            request.session !== session ||
            request.generation !== generation
          )
            return reply({ refused: "Worker identity changed." });
          if (!ready) return reply({ refused: "Pi worker is busy." });
          if (typeof request.text !== "string" || !request.text.trim())
            return reply({ refused: "Empty prompt." });
          assignment = !request.text.includes("\n\nDo not use tools. Reply only READY ");
          planning = request.text.split("\n\n", 2)[1]?.startsWith("Plan the confirmed task without editing files.") === true;
          assignmentFile = request.text.match(/^[^\n]+\n\n[^\n]+ Read the full assignment with the read tool before acting\.\nAssignment file: (.+)\n/)?.[1];
          assignmentParts = Number(request.text.split("\n", 5)[4]?.match(/^Assignment parts: (\d+)$/)?.[1]);
          pi.sendUserMessage(request.text);
          reply({ submitted: true });
        } catch {
          connection.destroy();
        }
      });
    });
    server.on("error", () => {
      accepting = false;
    });
    active = server;
    server.listen(endpoint, () => {
      chmodSync(endpoint, 0o600);
      const temporary = path + "." + generation;
      writeFileSync(temporary, JSON.stringify({ endpoint, generation, session, processId: process.pid }), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(temporary, path);
      accepting = true;
    });
  });
  pi.on("agent_end", () => {
    assignment = false;
  });
  pi.on("session_shutdown", () => {
    const server = active;
    active = undefined;
    server?.close();
  });
}
