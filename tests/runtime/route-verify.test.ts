import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { verifyRoute } from "@caffeine/core/routes/verify/index";
import type { Route } from "@caffeine/core/routes/resolve";
const cli = resolve(import.meta.dir, "../../skills/intake-task/scripts/routes.mjs");
function fixture(provider: string) {
  const home = mkdtempSync(join(tmpdir(), "route-verify-"));
  const write = (path: string, value: string) => {
    const f = join(home, path);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, value);
    return f;
  };
  const jsonl = (path: string, records: unknown[]) =>
    write(path, records.map((x) => JSON.stringify(x)).join("\n") + "\n");
  write(
    ".paseo/agents/a/agent-1.json",
    JSON.stringify({ runtimeInfo: { provider, sessionId: "session-1", modeId: "build" } }),
  );
  const env = { home };
  const check = (expected: Route, token = "abc") =>
    verifyRoute({ agentId: "agent-1", token, expected, env });
  const run = (...args: string[]) =>
    spawnSync("node", [cli, "verify", "--agent", "agent-1", "--token", "abc", ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        XDG_DATA_HOME: join(home, ".local/share"),
        XDG_CONFIG_HOME: join(home, "config"),
      },
    });
  return {
    home,
    write,
    jsonl,
    check,
    run,
    close: () => rmSync(home, { recursive: true, force: true }),
  };
}
const route = (provider: string, model: string, effort: Route["effort"] = "high"): Route => ({
  provider,
  model,
  effort,
});
for (const provider of ["claude", "codex", "pi", "opencode"]) {
  test(`${provider} verifies the READY reply against the exact launch token`, () => {
    const f = fixture(provider);
    const db = provider === "opencode"
      ? new DatabaseSync(f.write(".local/share/opencode/opencode.db", ""))
      : undefined;
    try {
      db?.exec(
        "CREATE TABLE message (id TEXT, session_id TEXT, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT)",
      );
      const piMessage = (text: string) => ({
        type: "message",
        message: {
          role: "assistant", provider: "vendor", model: "model", thinkingLevel: "high",
          content: [{ type: "text", text }],
        },
      });
      const write = (text: string, ...additional: string[]) => {
        switch (provider) {
          case "claude":
            f.jsonl(".claude/projects/test/session-1.jsonl", [
              { type: "assistant", requestRef: "r", message: {
                model: "model", content: [{ type: "text", text }],
              } },
              { type: "api-request", id: "r", params: { output_config: { effort: "high" } } },
            ]);
            break;
          case "codex":
            f.jsonl(".codex/sessions/2026/rollout-test-session-1.jsonl", [
              { type: "turn_context", payload: { turn_id: "r", model: "model", effort: "high" } },
              { type: "event_msg", payload: { type: "task_complete", turn_id: "r", last_agent_message: text } },
            ]);
            break;
          case "pi":
            f.jsonl(".pi/agent/sessions/cwd/file_session-1.jsonl", [
              { type: "model_change", provider: "vendor", modelId: "model" },
              { type: "thinking_level_change", thinkingLevel: "high" },
              ...[text, ...additional].map(piMessage),
            ]);
            break;
          case "opencode":
            db!.exec("DELETE FROM message; DELETE FROM part");
            db!.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
              "m", "session-1", JSON.stringify({ role: "assistant", providerID: "vendor", modelID: "model", variant: "high" }),
            );
            db!.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
              "p", "m", "session-1", JSON.stringify({ type: "text", text }),
            );
            break;
        }
      };
      const expected = route(provider, provider === "pi" || provider === "opencode" ? "vendor/model" : "model");
      const flags = ["--provider", "claude", "--model", "model", "--effort", "high"];
      write("READY abc ok");
      const rejected = f.check(expected);
      assert.equal(rejected.status, "unavailable");
      assert.match(rejected.reason ?? "", /READY evidence unavailable/);
      if (provider === "claude") assert.equal(f.run(...flags).status, 2);

      write("READY abc.");
      assert.equal(f.check(expected).status, "match");
      if (provider === "claude") assert.equal(f.run(...flags).status, 0);
      if (provider === "pi") {
        write("READY REVIEW1-efb47b80.");
        assert.equal(f.check(expected, "REVIEW1-efb47b80").status, "match");
        write("READY abc", "READY abc.");
        assert.equal(f.check(expected).status, "unavailable");
      }
    } finally {
      db?.close();
      f.close();
    }
  });
}
test("Claude route and CLI exit codes", () => {
  const f = fixture("claude");
  try {
    const expected = route("claude", "claude-test");
    const records = [
      {
        type: "assistant",
        requestRef: "r",
        message: { model: "claude-test", content: [{ type: "text", text: "READY abc" }] },
      },
      { type: "api-request", id: "r", params: { output_config: { effort: "high" } } },
    ];
    f.jsonl(".claude/projects/test/session-1.jsonl", records);
    assert.equal(f.check(expected).status, "match");
    assert.equal(f.check(expected).evidence.provider, "strong");
    assert.equal(f.check({ ...expected, mode: "build" }).evidence.mode, "inspect-only");
    assert.equal(f.check({ ...expected, mode: "plan" }).status, "mismatch");
    const flags = ["--provider", "claude", "--model", "claude-test", "--effort"];
    assert.equal(f.run(...flags, "low").status, 4);
    assert.equal(f.run(...flags, "high").status, 0);
    f.jsonl(".claude/projects/test/session-1.jsonl", [{ type: "user" }]);
    assert.equal(f.run(...flags, "high").status, 2);
  } finally {
    f.close();
  }
});
test("Codex chooses READY turn and verifies every Fast tier", () => {
  const f = fixture("codex");
  try {
    const expected = { ...route("codex", "model-ready"), fast: true };
    const write = () =>
      f.jsonl(".codex/sessions/2026/rollout-test-session-1.jsonl", [
        {
          type: "turn_context",
          payload: { turn_id: "ready", model: "model-ready", effort: "high" },
        },
        {
          type: "event_msg",
          payload: { type: "task_complete", turn_id: "ready", last_agent_message: "READY abc" },
        },
        { type: "turn_context", payload: { turn_id: "later", model: "other", effort: "low" } },
      ]);
    write();
    const log = (tier: string) =>
      f.jsonl(".paseo/daemon.log", [
        {
          msg: "Starting Codex app-server turn",
          agentId: "agent-1",
          threadId: "session-1",
          serviceTier: tier,
        },
      ]);
    assert.equal(f.check(expected).status, "unavailable");
    log("priority");
    assert.equal(f.check(expected).status, "match");
    assert.equal(f.check(route("codex", "model-ready")).status, "mismatch");
    log("default");
    assert.equal(f.check(expected).status, "mismatch");
  } finally {
    f.close();
  }
});
test("Codex ignores daemon fragments but requires valid session records", () => {
  const f = fixture("codex");
  try {
    const expected = { ...route("codex", "model-ready"), fast: true };
    const path = ".codex/sessions/2026/rollout-test-session-1.jsonl";
    const records = [
      { type: "turn_context", payload: { turn_id: "ready", model: "model-ready", effort: "high" } },
      {
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "ready", last_agent_message: "READY abc" },
      },
    ].map((x) => JSON.stringify(x));
    const log = JSON.stringify({
      msg: "Starting Codex app-server turn",
      agentId: "agent-1",
      threadId: "session-1",
      serviceTier: "priority",
    });
    f.write(".paseo/daemon.log", `3: repository(owner: "fake") {\n  fragment\n${log}\n{"level":40`);
    f.write(
      ".paseo/2026-01-01-daemon.log",
      "    rebaseMergeAllowed\ncontinued fragment\nnull\n[]\n",
    );
    f.write(path, records.join("\n") + '\n{"type":"partial"');
    assert.equal(f.check(expected).status, "match");
    const flags = ["--provider", "codex", "--model", "model-ready", "--effort", "low", "--fast"];
    assert.equal(f.run(...flags).status, 4);
    f.write(path, records[0] + "\n{broken\n" + records[1] + "\n");
    const bad = f.check(expected);
    assert.equal(bad.status, "unavailable");
    assert.ok(bad.reason?.includes("rollout-test-session-1.jsonl"));
    f.write(path, records.join("\n") + "\n{broken\n");
    assert.equal(f.check(expected).status, "unavailable");
    f.write(".paseo/daemon.log", "unparseable only\n");
    f.write(path, records.join("\n") + "\n");
    assert.equal(f.check(expected).status, "unavailable");
  } finally {
    f.close();
  }
});
test("Pi ignores a torn last session line and rejects a bad middle line", () => {
  const f = fixture("pi");
  try {
    const path = ".pi/agent/sessions/cwd/file_session-1.jsonl";
    const records = [
      { type: "model_change", provider: "openai-codex", modelId: "model" },
      { type: "thinking_level_change", thinkingLevel: "high" },
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "openai-codex",
          model: "model",
          thinkingLevel: "high",
          content: [{ type: "text", text: "READY abc" }],
        },
      },
    ].map((x) => JSON.stringify(x));
    const expected = route("pi", "openai-codex/model");
    f.write(path, records.join("\n") + '\n{"partial"');
    assert.equal(f.check(expected).status, "match");
    f.write(path, records[0] + "\n{broken\n" + records.slice(1).join("\n") + "\n");
    const result = f.check(expected);
    assert.equal(result.status, "unavailable");
    assert.ok(result.reason?.includes("file_session-1.jsonl"));
  } finally {
    f.close();
  }
});
test("Pi recovery cannot reuse stale READY proof after a settings change", () => {
  const f = fixture("pi");
  try {
    const path = ".pi/agent/sessions/cwd/file_session-1.jsonl";
    const expected = route("pi", "openai-codex/model");
    const model = (modelId:string) => ({type:"model_change",provider:"openai-codex",modelId});
    const effort = (thinkingLevel:string) => ({type:"thinking_level_change",thinkingLevel});
    const ready = (token:string) => ({type:"message",message:{role:"assistant",provider:"openai-codex",
      model:"model",thinkingLevel:"high",content:[{type:"text",text:"READY "+token}]}});
    const launch = [model("model"),effort("high"),ready("abc")];
    for (const drift of [model("other"),effort("low")]) {
      f.jsonl(path,[...launch,drift]);
      assert.equal(f.check(expected).status,"mismatch");
      assert.equal(f.check(expected,"fresh").status,"unavailable");
      f.jsonl(path,[...launch,drift,model("model"),effort("high"),ready("fresh")]);
      assert.equal(f.check(expected,"fresh").status,"match");
    }
  } finally { f.close(); }
});
test("Pi checks message and preceding changes", () => {
  const f = fixture("pi");
  try {
    const expected = route("pi", "openai-codex/model");
    const write = (model: string, level: string) =>
      f.jsonl(".pi/agent/sessions/cwd/file_session-1.jsonl", [
        { type: "model_change", provider: "openai-codex", modelId: "model" },
        { type: "thinking_level_change", thinkingLevel: level },
        {
          type: "message",
          message: {
            role: "assistant",
            provider: "openai-codex",
            model,
            thinkingLevel: "high",
            content: [{ type: "text", text: "READY abc" }],
          },
        },
      ]);
    write("model", "high");
    assert.equal(f.check(expected).status, "match");
    write("wrong", "high");
    assert.equal(f.check(expected).status, "mismatch");
    write("model", "low");
    assert.equal(f.check(expected).status, "mismatch");
  } finally {
    f.close();
  }
});
test("OpenCode variants, errors and missing records", () => {
  const f = fixture("opencode");
  try {
    const dbPath = f.write(".local/share/opencode/opencode.db", "");
    const db = new DatabaseSync(dbPath);
    db.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT)",
    );
    const insert = (model: string, variant?: string, error?: object) => {
      db.exec("DELETE FROM message; DELETE FROM part");
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "m",
        "session-1",
        JSON.stringify({
          role: "assistant",
          providerID: "vendor",
          modelID: model,
          ...(variant !== undefined ? { variant } : {}),
          ...(error ? { error } : {}),
        }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
        "p",
        "m",
        "session-1",
        JSON.stringify({ type: "text", text: "READY abc" }),
      );
    };
    const high = route("opencode", "vendor/deepseek");
    insert("deepseek", "high");
    assert.equal(f.check(high).status, "match");
    assert.equal(f.check(high).evidence.effort, "opencode-variant");
    assert.equal(f.check(high).evidence.provider, "strong");
    insert("deepseek", "max");
    assert.equal(f.check(high).status, "mismatch");
    const none = route("opencode", "vendor/glm", "none");
    insert("glm");
    assert.equal(f.check(none).status, "match");
    insert("glm", "none");
    assert.equal(f.check(none).status, "mismatch");
    insert("glm", "");
    assert.equal(f.check(none).status, "mismatch");
    insert("glm", "high");
    assert.equal(f.check(none).status, "mismatch");
    assert.equal(f.check(none, "absent").status, "unavailable");
    insert("glm", undefined, { name: "APIError" });
    assert.equal(f.check(none).reason, "APIError");
    assert.equal(f.check({ ...none, mode: "plan" }).status, "unavailable");
    assert.equal(
      f.run("--provider", "opencode", "--model", "vendor/glm", "--effort", "none", "--mode", "plan")
        .status,
      2,
    );
    db.close();
    rmSync(dbPath);
    assert.equal(f.check(none).status, "unavailable");
    assert.equal(
      f.run("--provider", "opencode", "--model", "vendor/glm", "--effort", "none", "--mode", "plan")
        .status,
      2,
    );
  } finally {
    f.close();
  }
});
test("common provider, mode, unknown provider and isolated roots", () => {
  const f = fixture("unknown");
  try {
    assert.equal(f.check(route("claude", "x")).status, "mismatch");
    const result = f.check(route("unknown", "x"));
    assert.equal(result.status, "unavailable");
    assert.equal(result.reason, "inspect-only");
    assert.equal(f.run("--provider", "unknown", "--model", "x", "--effort", "high").status, 2);
    f.write(
      ".paseo/agents/a/agent-1.json",
      JSON.stringify({ runtimeInfo: { provider: "unknown" } }),
    );
    assert.equal(f.check(route("unknown", "x")).reason, "inspect-only");
    const other = fixture("claude");
    try {
      assert.equal(
        verifyRoute({
          agentId: "agent-1",
          token: "abc",
          expected: route("claude", "x"),
          env: { home: other.home, paseoAgentsDir: join(other.home, "missing") },
        }).status,
        "unavailable",
      );
    } finally {
      other.close();
    }
  } finally {
    f.close();
  }
});
test("verify rejects mixed inputs and ignores malformed host routes", () => {
  const f = fixture("unknown");
  try {
    f.write("config/caffeine/routes.json", "invalid");
    const pin = f.write(
      "pin.json",
      JSON.stringify({ routes: { build: { route: route("unknown", "x") } } }),
    );
    assert.equal(f.run("--pin", pin, "--role", "build", "--provider", "unknown").status, 1);
    assert.equal(f.run("--pin", pin, "--role", "build").status, 2);
    assert.equal(
      f.run("--pin=", "--provider", "unknown", "--model", "x", "--effort", "high").status,
      1,
    );
    for (const args of [
      ["--pin=", "--role", "build"],
      ["--pin", pin, "--role="],
      ["--provider=", "--model", "x", "--effort", "high"],
      ["--provider", "unknown", "--model=", "--effort", "high"],
      ["--provider", "unknown", "--model", "x", "--effort="],
    ])
      assert.equal(f.run(...args).status, 1);
    for (const flag of ["--agent=", "--token="])
      assert.equal(
        f.run(flag, "--provider", "unknown", "--model", "x", "--effort", "high").status,
        1,
      );
  } finally {
    f.close();
  }
});

test("READY correlation keys are required for Claude and Codex", () => {
  const c = fixture("claude"),
    x = fixture("codex");
  try {
    for (const key of [undefined, "", "  "]) {
      c.jsonl(".claude/projects/test/session-1.jsonl", [
        {
          type: "assistant",
          ...(key === undefined ? {} : { requestRef: key }),
          message: { model: "model", content: [{ type: "text", text: "READY abc" }] },
        },
        {
          type: "api-request",
          ...(key === undefined ? {} : { id: key }),
          params: { output_config: { effort: "high" } },
        },
      ]);
      assert.equal(c.check(route("claude", "model")).status, "unavailable");
      x.jsonl(".codex/sessions/rollout-a-session-1.jsonl", [
        {
          type: "turn_context",
          payload: {
            ...(key === undefined ? {} : { turn_id: key }),
            model: "model",
            effort: "high",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "task_complete",
            ...(key === undefined ? {} : { turn_id: key }),
            last_agent_message: "READY abc",
          },
        },
      ]);
      assert.equal(x.check(route("codex", "model")).status, "unavailable");
    }
  } finally {
    c.close();
    x.close();
  }
});
test("explicit Fast requires evidence and unsupported providers block", () => {
  const f = fixture("codex"),
    c = fixture("claude");
  try {
    f.jsonl(".codex/sessions/rollout-a-session-1.jsonl", [
      { type: "turn_context", payload: { turn_id: "t", model: "model", effort: "high" } },
      {
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "t", last_agent_message: "READY abc" },
      },
    ]);
    const expected = route("codex", "model");
    assert.equal(f.check({ ...expected, fast: false }).status, "unavailable");
    assert.equal(f.check({ ...expected, fast: true }).status, "unavailable");
    f.jsonl(".paseo/daemon.log", [
      {
        msg: "Starting Codex app-server turn",
        agentId: "agent-1",
        threadId: "session-1",
        serviceTier: "default",
      },
    ]);
    assert.equal(f.check({ ...expected, fast: false }).status, "match");
    assert.equal(f.check({ ...expected, fast: true }).status, "mismatch");
    for (const provider of ["claude", "pi", "opencode"]) {
      c.write(
        ".paseo/agents/a/agent-1.json",
        JSON.stringify({ runtimeInfo: { provider, sessionId: "session-1" } }),
      );
      for (const fast of [true, false]) {
        const result = c.check({ ...route(provider, "model"), fast });
        assert.equal(result.status, "unavailable");
        assert.equal(result.reason, `fast unsupported for ${provider}`);
      }
    }
  } finally {
    f.close();
    c.close();
  }
});
test("provider mismatch outranks missing Fast evidence", () => {
  const f = fixture("codex");
  try {
    f.jsonl(".codex/sessions/rollout-a-session-1.jsonl", [
      { type: "turn_context", payload: { turn_id: "t", model: "model", effort: "low" } },
      {
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "t", last_agent_message: "READY abc" },
      },
    ]);
    assert.equal(f.check({ ...route("codex", "model"), fast: true }).status, "mismatch");
    assert.ok(
      f
        .check({ ...route("codex", "model"), fast: true })
        .reason?.includes("effort: Codex READY turn_context"),
    );
    assert.equal(
      f.run("--provider", "codex", "--model", "model", "--effort", "high", "--fast").status,
      4,
    );
  } finally {
    f.close();
  }
});
test("provider field mismatches outrank other missing provider fields", () => {
  const c = fixture("claude"),
    x = fixture("codex"),
    p = fixture("pi"),
    o = fixture("opencode");
  try {
    c.jsonl(".claude/projects/test/session-1.jsonl", [
      {
        type: "assistant",
        requestRef: "r",
        message: { model: "wrong", content: [{ type: "text", text: "READY abc" }] },
      },
      { type: "api-request", id: "r", params: {} },
    ]);
    assert.equal(c.check(route("claude", "model")).status, "mismatch");
    x.jsonl(".codex/sessions/rollout-a-session-1.jsonl", [
      { type: "turn_context", payload: { turn_id: "t", model: "wrong" } },
      {
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "t", last_agent_message: "READY abc" },
      },
    ]);
    assert.equal(x.check(route("codex", "model")).status, "mismatch");
    p.jsonl(".pi/agent/sessions/cwd/file_session-1.jsonl", [
      { type: "model_change", provider: "provider", modelId: "wrong" },
      { type: "thinking_level_change", thinkingLevel: "high" },
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "provider",
          model: "wrong",
          content: [{ type: "text", text: "READY abc" }],
        },
      },
    ]);
    assert.equal(p.check(route("pi", "provider/model")).status, "mismatch");
    const path = o.write(".local/share/opencode/opencode.db", ""),
      db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT)",
    );
    db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
      "m",
      "session-1",
      JSON.stringify({ role: "assistant", variant: "low" }),
    );
    db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
      "p",
      "m",
      "session-1",
      JSON.stringify({ type: "text", text: "READY abc" }),
    );
    db.close();
    assert.equal(o.check(route("opencode", "provider/model")).status, "mismatch");
  } finally {
    c.close();
    x.close();
    p.close();
    o.close();
  }
});

test("Codex missing READY context still checks daemon tier", () => {
  const f = fixture("codex");
  try {
    f.jsonl(".codex/sessions/rollout-test-session-1.jsonl", [
      { type: "turn_context", payload: { turn_id: "earlier", model: "other", effort: "low" } },
      {
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "ready", last_agent_message: "READY abc" },
      },
    ]);
    const log = (tier: string) =>
      f.jsonl(".paseo/daemon.log", [
        {
          msg: "Starting Codex app-server turn",
          agentId: "agent-1",
          threadId: "session-1",
          serviceTier: tier,
        },
      ]);
    const args = ["--provider", "codex", "--model", "model", "--effort", "high", "--fast"];
    log("default");
    assert.equal(f.run(...args).status, 4);
    log("priority");
    const missing = f.check({ ...route("codex", "model"), fast: true });
    assert.equal(missing.status, "unavailable");
    assert.ok(missing.reason?.includes("model") && missing.reason.includes("effort"));
    assert.equal(f.run(...args).status, 2);
  } finally {
    f.close();
  }
});
test("Pi compares each change independently when the other is missing", () => {
  const f = fixture("pi");
  try {
    const path = ".pi/agent/sessions/cwd/file_session-1.jsonl";
    const msg = {
      type: "message",
      message: {
        role: "assistant",
        provider: "openai-codex",
        model: "m",
        thinkingLevel: "high",
        content: [{ type: "text", text: "READY abc" }],
      },
    };
    const expected = route("pi", "openai-codex/m");
    const model = (id: string) => ({ type: "model_change", provider: "openai-codex", modelId: id });
    const effort = (level: string) => ({ type: "thinking_level_change", thinkingLevel: level });
    f.jsonl(path, [model("other"), msg]);
    assert.equal(f.check(expected).status, "mismatch");
    assert.equal(
      f.run("--provider", "pi", "--model", "openai-codex/m", "--effort", "high").status,
      4,
    );
    f.jsonl(path, [model("m"), msg]);
    const missing = f.check(expected);
    assert.equal(missing.status, "unavailable");
    assert.ok(missing.reason?.includes("effort"));
    f.jsonl(path, [effort("low"), msg]);
    assert.equal(f.check(expected).status, "mismatch");
    f.jsonl(path, [effort("high"), msg]);
    assert.equal(f.check(expected).status, "unavailable");
  } finally {
    f.close();
  }
});
test("Claude keeps READY model when keyed request is absent", () => {
  const f = fixture("claude");
  try {
    const write = (model: string) =>
      f.jsonl(".claude/projects/test/session-1.jsonl", [
        {
          type: "assistant",
          requestRef: "r",
          message: { model, content: [{ type: "text", text: "READY abc" }] },
        },
      ]);
    write("wrong");
    assert.equal(f.check(route("claude", "model")).status, "mismatch");
    write("model");
    const missing = f.check(route("claude", "model"));
    assert.equal(missing.status, "unavailable");
    assert.ok(missing.reason?.includes("effort"));
  } finally {
    f.close();
  }
});
test("OpenCode compares variant when the model is missing", () => {
  const f = fixture("opencode");
  try {
    const path = f.write(".local/share/opencode/opencode.db", ""),
      db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT)",
    );
    db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
      "p",
      "m",
      "session-1",
      JSON.stringify({ type: "text", text: "READY abc" }),
    );
    const write = (variant: string) => {
      db.exec("DELETE FROM message");
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "m",
        "session-1",
        JSON.stringify({ role: "assistant", variant }),
      );
    };
    write("low");
    assert.equal(f.check(route("opencode", "vendor/model")).status, "mismatch");
    write("high");
    const missing = f.check(route("opencode", "vendor/model"));
    assert.equal(missing.status, "unavailable");
    assert.ok(missing.reason?.includes("model"));
    db.close();
  } finally {
    f.close();
  }
});

test("OpenCode rejects errored and duplicate READY records as claims", () => {
  const f = fixture("opencode");
  try {
    const path = f.write(".local/share/opencode/opencode.db", ""),
      db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT)",
    );
    const write = (model: string, variant: string, error?: string, duplicate = false) => {
      db.exec("DELETE FROM message; DELETE FROM part");
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "m",
        "session-1",
        JSON.stringify({
          role: "assistant",
          providerID: "vendor",
          modelID: model,
          variant,
          ...(error !== undefined ? { error: { name: error } } : {}),
        }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
        "p",
        "m",
        "session-1",
        JSON.stringify({ type: "text", text: "READY abc" }),
      );
      if (duplicate)
        db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
          "p2",
          "m",
          "session-1",
          JSON.stringify({ type: "text", text: "READY abc" }),
        );
    };
    const expected = route("opencode", "vendor/glm");
    write("glm", "low", "APIError");
    let result = f.check(expected);
    assert.equal(result.status, "unavailable");
    assert.equal(result.reason, "APIError");
    assert.equal(result.evidence.provider, "inspect-only");
    assert.equal(result.observed.model, undefined);
    assert.equal(
      f.run("--provider", "opencode", "--model", "vendor/glm", "--effort", "high").status,
      2,
    );
    write("glm", "low", "");
    result = f.check(expected);
    assert.equal(result.status, "unavailable");
    assert.equal(result.reason, "OpenCode error");
    write("wrong", "high", "MessageAbortedError");
    result = f.check(expected);
    assert.equal(result.status, "unavailable");
    assert.equal(result.reason, "MessageAbortedError");
    write("wrong", "low", undefined, true);
    assert.equal(f.check(expected).status, "unavailable");
    db.exec("DELETE FROM part");
    db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run("p", "m", "session-1", "{broken");
    assert.equal(f.check(expected).status, "unavailable");
    db.close();
  } finally {
    f.close();
  }
});
test("Claude disqualifies unkeyed, sidechain, user, duplicate and malformed records", () => {
  const f = fixture("claude");
  try {
    const path = ".claude/projects/test/session-1.jsonl",
      expected = route("claude", "model");
    const assistant = {
      type: "assistant",
      requestRef: "r",
      message: { model: "wrong", content: [{ type: "text", text: "READY abc" }] },
    };
    const request = { type: "api-request", id: "r", params: { output_config: { effort: "low" } } };
    for (const rows of [
      [{ ...assistant, requestRef: undefined }, request],
      [{ ...assistant, isSidechain: true }, request],
      [{ ...assistant, type: "user" }, request],
      [assistant, assistant, request],
    ]) {
      f.jsonl(path, rows);
      assert.equal(f.check(expected).status, "unavailable");
    }
    f.write(path, JSON.stringify(assistant) + "\n{broken\n" + JSON.stringify(request) + "\n");
    assert.equal(f.check(expected).status, "unavailable");
  } finally {
    f.close();
  }
});
test("Codex disqualifies unkeyed, duplicate, malformed and unrelated records", () => {
  const f = fixture("codex");
  try {
    const path = ".codex/sessions/rollout-test-session-1.jsonl",
      expected = { ...route("codex", "model"), fast: true };
    const completion = {
      type: "event_msg",
      payload: { type: "task_complete", turn_id: "t", last_agent_message: "READY abc" },
    };
    const context = {
      type: "turn_context",
      payload: { turn_id: "t", model: "wrong", effort: "low" },
    };
    const log = (agentId: string, threadId: string, tier: string) =>
      f.jsonl(".paseo/daemon.log", [
        { msg: "Starting Codex app-server turn", agentId, threadId, serviceTier: tier },
      ]);
    log("other", "session-1", "default");
    f.jsonl(path, [
      context,
      { ...completion, payload: { ...completion.payload, turn_id: undefined } },
    ]);
    assert.equal(f.check(expected).status, "unavailable");
    log("agent-1", "other", "default");
    f.jsonl(path, [context, completion, completion]);
    assert.equal(f.check(expected).status, "unavailable");
    f.write(path, JSON.stringify(context) + "\n{broken\n" + JSON.stringify(completion) + "\n");
    assert.equal(f.check(expected).status, "unavailable");
    log("agent-1", "session-1", "default");
    assert.equal(f.check(expected).status, "mismatch");
  } finally {
    f.close();
  }
});
test("Pi disqualifies duplicate and malformed READY records", () => {
  const f = fixture("pi");
  try {
    const path = ".pi/agent/sessions/cwd/file_session-1.jsonl",
      expected = route("pi", "vendor/model");
    const msg = {
      type: "message",
      message: {
        role: "assistant",
        provider: "vendor",
        model: "wrong",
        thinkingLevel: "low",
        content: [{ type: "text", text: "READY abc" }],
      },
    };
    f.jsonl(path, [msg, msg]);
    assert.equal(f.check(expected).status, "unavailable");
    f.write(
      path,
      JSON.stringify(msg) +
        "\n{broken\n" +
        JSON.stringify({ type: "model_change", provider: "vendor", modelId: "wrong" }) +
        "\n",
    );
    assert.equal(f.check(expected).status, "unavailable");
  } finally {
    f.close();
  }
});
test("mismatch reason names the conflicting record and field", () => {
  const f = fixture("pi");
  try {
    f.jsonl(".pi/agent/sessions/cwd/file_session-1.jsonl", [
      { type: "model_change", provider: "vendor", modelId: "model" },
      { type: "thinking_level_change", thinkingLevel: "low" },
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "vendor",
          model: "model",
          thinkingLevel: "high",
          content: [{ type: "text", text: "READY abc" }],
        },
      },
    ]);
    const result = f.check(route("pi", "vendor/model"));
    assert.equal(result.status, "mismatch");
    assert.ok(
      result.reason?.includes("effort") &&
        result.reason.includes("thinking_level_change") &&
        result.reason.includes("low") &&
        result.reason.includes("high"),
    );
  } finally {
    f.close();
  }
});

test("mismatch reason lists every conflicting field", () => {
  const f = fixture("claude");
  try {
    f.jsonl(".claude/projects/test/session-1.jsonl", [
      {
        type: "assistant",
        requestRef: "r",
        message: { model: "wrong", content: [{ type: "text", text: "READY abc" }] },
      },
      { type: "api-request", id: "r", params: { output_config: { effort: "low" } } },
    ]);
    const result = f.check(route("claude", "model"));
    assert.equal(result.status, "mismatch");
    assert.ok(
      result.reason?.includes("model: Claude READY message") &&
        result.reason.includes("effort: Claude api-request"),
    );
  } finally {
    f.close();
  }
});
test("a Fast tier mismatch names its record once across daemon log lines (#96)", () => {
  const f = fixture("codex");
  try {
    f.jsonl(".codex/sessions/2026/rollout-test-session-1.jsonl", [
      { type: "turn_context", payload: { turn_id: "ready", model: "model-ready", effort: "high" } },
      {
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "ready", last_agent_message: "READY abc" },
      },
    ]);
    const turn = (serviceTier: string) => ({
      msg: "Starting Codex app-server turn",
      agentId: "agent-1",
      threadId: "session-1",
      serviceTier,
    });
    f.jsonl(".paseo/daemon.log", Array.from({ length: 6 }, () => turn("priority")));
    const reason = "fast: Codex daemon turn (serviceTier priority) true ≠ expected false";
    const result = f.check(route("codex", "model-ready"));
    assert.equal(result.status, "mismatch");
    assert.equal(result.reason, reason);
    const r = f.run("--provider", "codex", "--model", "model-ready", "--effort", "high");
    assert.equal(r.status, 4);
    assert.equal(r.stdout, `mismatch: ${reason}\n`);
    // Distinct records still each appear once.
    f.jsonl(".paseo/daemon.log", [1, 2, 3].flatMap(() => [turn("priority"), turn("default")]));
    assert.equal(
      f.check({ ...route("codex", "model-ready"), fast: true }).reason,
      "fast: Codex daemon turn (serviceTier default) false ≠ expected true",
    );
  } finally {
    f.close();
  }
});
