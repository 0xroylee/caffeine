import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { paseoReply, paseoRuntime } from "@caffeine/runtimes/paseo-runtime";
import type { SavedJob } from "@caffeine/core/jobs/store";

test("Paseo launches a pinned Codex role and rejects a label match with a different mode", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-paseo-role-")));
  const previousPath = process.env.PATH;
  const placementKeys = ["PASEO_AGENT_ID", "PASEO_WORKSPACE_ID", "PASEO_AGENT_CWD"] as const;
  const previousPlacement = placementKeys.map(key => [key, process.env[key]] as const);
  const calls = join(directory, "calls");
  const mode = join(directory, "mode");
  const legacy: SavedJob = {
    id: "j-role", checkout: directory,
    runtime: { backend: "paseo", enabled: true, host: "127.0.0.1:6767", provider: "claude" },
    pane: null, launch: "attempted", binding: null, observation: null, failure: null,
    launchToken: null, socket: null, sessionFile: null,
  };
  const job: SavedJob = {
    ...legacy,
    runtime: {
      backend: "paseo", enabled: true, host: "127.0.0.1:6767", role: "build",
      provider: "codex", model: "gpt-6.2-sol", thinking: "medium", mode: "auto-review",
    },
  };
  writeFileSync(join(directory, "paseo"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const print = value => console.log(JSON.stringify(value));
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
if (args[0] === "ls") print([{ id: "agent", name: "renamed", cwd: process.cwd(), archivedAt: null }]);
else if (args[0] === "inspect") {
  print({ Cwd: process.cwd(), Provider: "codex", Status: "idle", Model: "gpt-6.2-sol", Thinking: "medium",
    Mode: fs.readFileSync(${JSON.stringify(mode)}, "utf8") });
} else if (args[0] === "logs") print({ items: [{ type: "assistant_message", text: "READY j-role" }] });
else print({});
`, { mode: 0o700 });
  try {
    process.env.PATH = directory + ":" + previousPath;
    for (const key of placementKeys) delete process.env[key];
    await paseoRuntime.launch(legacy);
    await paseoRuntime.launch(job);
    writeFileSync(mode, "auto-review");
    expect((await paseoRuntime.find(job))?.target).toBe("agent");
    writeFileSync(mode, "auto");
    await expect(paseoRuntime.find(job)).rejects.toThrow("route differs");
    process.env.PASEO_AGENT_ID = "invoker";
    process.env.PASEO_WORKSPACE_ID = "workspace";
    process.env.PASEO_AGENT_CWD = directory;
    await paseoRuntime.launch(legacy);
    process.env.PASEO_AGENT_CWD = dirname(directory);
    await paseoRuntime.launch(legacy);
    const recorded = readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const [plain, routed, lookup] = recorded;
    const prefix = ["run", "--cwd", directory, "--title", "caffeine/j-role", "--provider"];
    const suffix = ["--no-wait", "Reply only READY j-role. Use no tools and wait for the next message.",
      "--host", "127.0.0.1:6767", "--json"];
    expect(plain).toEqual([...prefix, "claude", "--mode", "auto", ...suffix]);
    expect(routed).toEqual([...prefix, "codex", "--model", "gpt-6.2-sol", "--thinking", "medium",
      "--mode", "auto-review", "--label", "caffeine.job=j-role", "--label", "caffeine.role=build", ...suffix]);
    expect(lookup).toEqual(["ls", "--global", "--all", "--label", "caffeine.job=j-role", "--host", "127.0.0.1:6767", "--json"]);
    expect(recorded.slice(-2)).toEqual([
      plain,
      ["run", "--cwd", directory, "--new-workspace", "local", "--label", "caffeine.local-workspace=j-role", "--title", "caffeine/j-role",
        "--provider", "claude", "--mode", "auto", ...suffix],
    ]);
  } finally {
    for (const [key, value] of previousPlacement) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Paseo receipts survive long tool-heavy turns and preserve turn boundaries", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-paseo-receipt-")));
  const previousPath = process.env.PATH;
  const timeline = join(directory, "timeline.json");
  const logViews = join(directory, "log-views");
  const executable = join(directory, "paseo");
  const job: SavedJob = {
    id: "j-test",
    checkout: directory,
    runtime: { backend: "paseo", enabled: true, host: "127.0.0.1:6767", provider: "pi" },
    pane: null,
    launch: "bound",
    binding: null,
    observation: null,
    failure: null,
    launchToken: null,
    socket: null,
    sessionFile: null,
  };
  const target = { target: "test-agent", session: null, generation: null, endpoint: null };
  const user = {
    type: "user_message",
    text: "[caffeine j-test/1 marker]\n\nunique operation prompt",
    messageId: "input",
  };
  const entries = [
    user,
    { type: "assistant_message", text: "Starting.", messageId: "interim" },
    ...Array.from({ length: 108 }, () => ({ type: "tool_call" })),
    { type: "assistant_message", text: "Finished.", messageId: "final" },
  ];
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const [action, , ...options] = process.argv.slice(2);
if (action === "inspect") {
  console.log(JSON.stringify({ Cwd: process.cwd(), Provider: "pi", Status: "idle" }));
} else if (action === "ls") {
  console.log(JSON.stringify([{ id: "test-agent", name: "caffeine/j-test", cwd: process.cwd(), archivedAt: null }]));
} else {
  const fs = require("node:fs");
  fs.appendFileSync(${JSON.stringify(logViews)}, (options.includes("--filter") ? "text" : "unfiltered") + "\\n");
  let entries = fs.readFileSync(${JSON.stringify(timeline)}, "utf8");
  entries = JSON.parse(entries);
  if (options.includes("--tail")) entries = entries.slice(-Number(options[options.indexOf("--tail") + 1]));
  if (options.includes("--filter")) entries = entries.filter(entry => entry.type !== "tool_call");
  console.log(JSON.stringify({ items: entries }));
}
`,
    { mode: 0o700 },
  );
  try {
    process.env.PATH = directory + ":" + previousPath;
    writeFileSync(timeline, JSON.stringify(entries));
    expect(await paseoRuntime.receipt(job, target, user.text)).toEqual({
      input: "input",
      output: "final",
    });
    expect(readFileSync(logViews, "utf8")).toBe("text\n");
    const exact = { type: "assistant_message", messageId: "exact", text: "  Exact reply.\n" };
    writeFileSync(timeline, JSON.stringify([...entries, exact]));
    expect(paseoReply(job, target, "exact")).toBe(exact.text);
    expect(() => paseoReply(job, target, "absent")).toThrow(/verified Paseo reply/);
    writeFileSync(timeline, JSON.stringify([...entries, exact, exact]));
    expect(() => paseoReply(job, target, "exact")).toThrow(/verified Paseo reply/);
    writeFileSync(timeline, JSON.stringify(entries));
    for (const suffix of ["\n", "\r\n", "  \t\n\n"]) {
      expect(await paseoRuntime.receipt(job, target, user.text + suffix)).toEqual({
        input: "input",
        output: "final",
      });
    }
    expect(await paseoRuntime.receipt(job, target, user.text + " changed\n")).toBeNull();
    for (const altered of [
      user.text.replace("marker", "other"),
      user.text.replace("operation ", "operation  "),
    ]) {
      expect(await paseoRuntime.receipt(job, target, altered + "\n")).toBeNull();
    }
    writeFileSync(timeline, JSON.stringify([...entries, { ...user, text: user.text + "\n" }]));
    expect(await paseoRuntime.receipt(job, target, user.text + "\n")).toBeNull();
    writeFileSync(
      timeline,
      JSON.stringify([
        ...entries,
        { type: "user_message", text: "Different request", messageId: "later" },
        { type: "assistant_message", text: "Different reply", messageId: "later-result" },
      ]),
    );
    expect(await paseoRuntime.receipt(job, target, user.text)).toEqual({
      input: "input",
      output: null,
    });
    writeFileSync(timeline, JSON.stringify([{ type: "assistant_message", text: "READY j-test ok" }]));
    expect(await paseoRuntime.find(job)).toBeNull();
    writeFileSync(timeline, JSON.stringify([{ type: "assistant_message", text: "READY j-test." }]));
    expect(await paseoRuntime.find(job)).toEqual(target);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(directory, { recursive: true });
  }
});

test("Paseo finds a checkout listed relative to HOME", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-paseo-home-")));
  const checkout = join(home, "project");
  const listedCwd = join(home, "listed-cwd");
  const inspectedCwd = join(home, "inspected-cwd");
  mkdirSync(checkout);
  const job = {
    id: "j-home", checkout, pane: null,
    runtime: { backend: "paseo", enabled: true, host: "127.0.0.1:6767", provider: "pi" },
  } as const;
  writeFileSync(join(home, "paseo"), `#!/usr/bin/env node
const fs = require("node:fs");
const [action] = process.argv.slice(2);
if (action === "ls") {
  console.log(JSON.stringify([{ id: "agent", name: "caffeine/j-home",
    cwd: fs.readFileSync(${JSON.stringify(listedCwd)}, "utf8"), archivedAt: null }]));
} else if (action === "inspect") {
  console.log(JSON.stringify({ Cwd: fs.readFileSync(${JSON.stringify(inspectedCwd)}, "utf8"), Provider: "pi", Status: "idle" }));
} else {
  console.log(JSON.stringify({ items: [{ type: "assistant_message", text: "READY j-home" }] }));
}
`, { mode: 0o700 });
  // Bun caches its home directory, so start the fixture with HOME already set.
  const find = (cwd: string, expected = checkout, inspected = expected) => {
    writeFileSync(listedCwd, cwd);
    writeFileSync(inspectedCwd, inspected);
    const result = spawnSync(process.execPath, ["-e", `
import { paseoRuntime } from "@caffeine/runtimes/paseo-runtime";
try { console.log(JSON.stringify(await paseoRuntime.find(JSON.parse(process.argv[1])))); }
catch (error) { console.log(JSON.stringify({ error: error.message })); }
`, JSON.stringify({ ...job, checkout: expected })], {
      cwd: import.meta.dirname,
      env: { ...process.env, HOME: home, PATH: home + ":" + process.env.PATH },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  try {
    expect(find("~/project")?.target).toBe("agent");
    expect(find("~/other")).toBeNull();
    expect(find("~")).toBeNull();
    expect(find("~other", home)).toBeNull();
    expect(find("project")).toBeNull();
    expect(find("~", home)).toMatchObject({ target: "agent" });
    expect(find("~", home, checkout)).toMatchObject({ error: expect.stringContaining("route differs") });
    expect(find("~", home, "~")).toMatchObject({ error: expect.stringContaining("route differs") });
    expect(find("~", home)).toMatchObject({ target: "agent" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Paseo recovers agent-sent receipts hidden from the text view", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-paseo-agent-receipt-")));
  const previousPath = process.env.PATH;
  const timeline = join(directory, "timeline.json");
  const job: SavedJob = {
    id: "j-agent", checkout: directory, pane: null,
    runtime: { backend: "paseo", enabled: true, host: "127.0.0.1:6767", provider: "pi" },
    launch: "bound", binding: null, observation: null, failure: null,
    launchToken: null, socket: null, sessionFile: null,
  };
  const target = { target: "agent", session: null, generation: null, endpoint: null };
  const prompt = "[caffeine j-agent/2 marker]\n\nRead the assignment.";
  const input = {
    type: "tool_call", name: "agent_message", status: "completed", error: null,
    callId: "paseo-agent-message:1", agentMessage: { event: "message", text: prompt },
  };
  const after = [
    ...Array.from({ length: 108 }, () => ({ type: "tool_call" })),
    { type: "assistant_message", messageId: "final", text: "Done." },
  ];
  writeFileSync(join(directory, "paseo"), `#!/usr/bin/env node
const [action, , ...options] = process.argv.slice(2);
if (action === "inspect") {
  console.log(JSON.stringify({ Cwd: process.cwd(), Provider: "pi", Status: "idle" }));
} else {
  let items = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(timeline)}, "utf8"));
  if (options.includes("--filter")) items = items.filter(entry => entry.type !== "tool_call");
  console.log(JSON.stringify({ items }));
}
`, { mode: 0o700 });
  const save = (items: unknown[]) => writeFileSync(timeline, JSON.stringify(items));
  const receipt = (text = prompt) => paseoRuntime.receipt(job, target, text);
  try {
    process.env.PATH = directory + ":" + previousPath;
    save([input, ...after]);
    const expected = { input: input.callId, output: "final" };
    expect(await receipt()).toEqual(expected);
    expect(await receipt(prompt + " \r\n")).toEqual(expected);
    expect(await receipt(prompt.replace("marker", "other"))).toBeNull();
    expect(await receipt(prompt.replace("assignment", "brief"))).toBeNull();
    save([input, ...after, { ...input, callId: "paseo-agent-message:2" }]);
    expect(await receipt()).toBeNull();
    for (const invalid of [{ status: "failed" }, { error: "Delivery failed" }, { callId: "" }]) {
      save([{ ...input, ...invalid }, ...after]);
      expect(await receipt()).toBeNull();
    }
    for (const later of [
      { type: "user_message", text: "Next request", messageId: "later" },
      { ...input, callId: "paseo-agent-message:2", agentMessage: { event: "message", text: "Next request" } },
    ]) {
      save([input, ...after, later, { type: "assistant_message", text: "Other reply", messageId: "other" }]);
      expect(await receipt()).toEqual({ input: input.callId, output: null });
    }
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(directory, { recursive: true, force: true });
  }
});
