import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paseoRuntime } from "@caffeine/runtimes/paseo-runtime";
import type { SavedJob } from "@caffeine/core/jobs/store";

test("Paseo launches a pinned Codex role and rejects a label match with a different mode", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-paseo-role-")));
  const previousPath = process.env.PATH;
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
    await paseoRuntime.launch(legacy);
    await paseoRuntime.launch(job);
    writeFileSync(mode, "auto-review");
    expect((await paseoRuntime.find(job))?.target).toBe("agent");
    writeFileSync(mode, "auto");
    await expect(paseoRuntime.find(job)).rejects.toThrow("route differs");
    const [plain, routed, lookup] = readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const prefix = ["run", "--cwd", directory, "--title", "caffeine/j-role", "--provider"];
    const suffix = ["--no-wait", "Reply only READY j-role. Use no tools and wait for the next message.",
      "--host", "127.0.0.1:6767", "--json"];
    expect(plain).toEqual([...prefix, "claude", "--mode", "auto", ...suffix]);
    expect(routed).toEqual([...prefix, "codex", "--model", "gpt-6.2-sol", "--thinking", "medium",
      "--mode", "auto-review", "--label", "caffeine.job=j-role", "--label", "caffeine.role=build", ...suffix]);
    expect(lookup).toEqual(["ls", "--global", "--all", "--label", "caffeine.job=j-role", "--host", "127.0.0.1:6767", "--json"]);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Paseo receipts survive long tool-heavy turns and preserve turn boundaries", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-paseo-receipt-")));
  const previousPath = process.env.PATH;
  const timeline = join(directory, "timeline.json");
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
  let entries = require("node:fs").readFileSync(${JSON.stringify(timeline)}, "utf8");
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
