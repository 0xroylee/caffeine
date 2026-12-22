import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { billingFor, resolveRoutes, workerRoles } from "@caffeine/core/routes/resolve";
import type { Route } from "@caffeine/core/routes/resolve";
const cli = resolve(import.meta.dir, "../../skills/intake-task/scripts/routes.mjs");
const primary: Route = { provider: "opencode", model: "opencode-go/primary", effort: "high" };
const backup: Route = { provider: "claude", model: "backup", effort: "high" };
const same: Route = { provider: "opencode", model: "opencode-go/next", effort: "high" };
const failed = ["--failed", "--failed-kind", "provider-error", "--reason", "quota"];
function setup(candidates: Route[] = [primary, backup], downgrade = false, options = ["high"]) {
  const dir = mkdtempSync(join(tmpdir(), "pick-correction-")),
    bin = join(dir, "bin"),
    pin = join(dir, "routes.json"),
    log = join(dir, "route-events.jsonl");
  mkdirSync(bin);
  const config = join(dir, "catalog.json");
  const catalog = (models: Record<string, unknown>) =>
    writeFileSync(config, JSON.stringify(models));
  catalog({
    [primary.provider]: [
      { id: primary.model, thinkingOptionIds: ["high"] },
      { id: same.model, thinkingOptionIds: ["high"] },
    ],
    claude: [{ id: backup.model, thinkingOptionIds: options }],
  });
  writeFileSync(
    join(bin, "paseo"),
    `#!/usr/bin/env node\nconst fs=require('fs'); fs.appendFileSync(${JSON.stringify(join(dir, "paseo-calls"))}, "x"); const data=JSON.parse(fs.readFileSync(${JSON.stringify(config)},'utf8')); const a=process.argv.slice(2); if(a[1]==='diagnostic') console.log(JSON.stringify({available:data[a[2]]!==false})); else console.log(JSON.stringify({models:data[a[2]]||[]}));\n`,
    { mode: 0o755 },
  );
  const routes = resolveRoutes();
  for (const role of workerRoles)
    routes[role] = {
      ...routes[role],
      route: candidates[0]!,
      candidates: candidates.map((route) => ({ route, billing: billingFor(route) })),
      effortDowngrade: downgrade,
    };
  // Keep all non-worker routes valid in --check.
  routes["coordinator-short"] = { ...routes["coordinator-short"], route: backup };
  routes["coordinator-long"] = { ...routes["coordinator-long"], route: backup };
  routes.grill = { ...routes.grill, route: backup };
  const save = () => writeFileSync(pin, JSON.stringify({ routes }));
  save();
  const run = (...args: string[]) =>
    spawnSync("node", [cli, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
        PATH: `${bin}:${process.env.PATH}`,
      },
    });
  const pick = (...args: string[]) => run("pick", "--pin", pin, "--json", ...args);
  const entries = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
  const events = () => entries().flatMap((x: any) => x.events);
  const writeRows = (...rows: any[]) =>
    writeFileSync(
      log,
      rows
        .map((row, i) => JSON.stringify({ seq: i + 1, at: "now", op: "pick", ...row }))
        .join("\n") + "\n",
    );
  const verify = (effort = "high", role = "build") => {
    mkdirSync(join(dir, ".paseo/agents/a"), { recursive: true });
    writeFileSync(
      join(dir, ".paseo/agents/a/agent.json"),
      JSON.stringify({ runtimeInfo: { provider: "claude", sessionId: "s" } }),
    );
    mkdirSync(join(dir, ".claude/projects/x"), { recursive: true });
    writeFileSync(
      join(dir, ".claude/projects/x/s.jsonl"),
      [
        JSON.stringify({
          type: "assistant",
          requestRef: "r",
          message: { model: "backup", content: [{ type: "text", text: "READY x" }] },
        }),
        JSON.stringify({ type: "api-request", id: "r", params: { output_config: { effort } } }),
      ].join("\n") + "\n",
    );
    return run("verify", "--pin", pin, "--role", role, "--agent", "agent", "--token", "x");
  };
  return {
    dir,
    calls: () => {
      try {
        return readFileSync(join(dir, "paseo-calls"), "utf8").length;
      } catch {
        return 0;
      }
    },
    pin,
    log,
    routes,
    save,
    catalog,
    run,
    pick,
    entries,
    events,
    writeRows,
    verify,
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
function row(kind: string, candidate: number, route: Route, extra: object = {}) {
  return { kind, role: "build", candidate, route, ...extra };
}
function expectSelected(r: ReturnType<ReturnType<typeof setup>["pick"]>, index: number) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).roles.build.candidate, index);
}
for (const lateReady of [true, false]) {
  test(`reviewer on the primary route survives sibling fallback (${lateReady ? "late READY" : "recovery"})`, () => {
    const f = setup([backup, { ...backup, model: "backup2" }]);
    try {
      f.catalog({claude: ["backup", "backup2"].map(id => ({id, thinkingOptionIds:["high"]}))});
      assert.equal(f.pick("--role", "review", "--attempt", "x").status, 0);
      if (!lateReady) assert.equal(f.verify("high", "review").status, 0);
      const next = f.pick("--role", "review", ...failed, "--attempt", "replacement");
      assert.equal(JSON.parse(next.stdout).roles.review.candidate, 1);
      assert.equal(f.verify("high", "review").status, 0);
      assert.equal(f.events().at(-1).route.model, "backup");
      assert.equal(f.events().at(-1).agentId, "agent");
      // Reverification must not move the current selection back to the primary.
      assert.equal(JSON.parse(f.pick("--role", "review").stdout).roles.review.candidate, 1);
      assert.equal(f.verify("medium", "review").status, 4, "real drift still fails");
      for (const options of [[], ["--attempt", "replacement"], [...failed, "--failed-attempt", "x"]]) {
        const stopped = f.pick("--role", "review", ...options);
        assert.equal(stopped.status, 1);
        assert.match(stopped.stderr, /route mismatch/);
      }
    } finally {
      f.close();
    }
  });
}
test("a late primary failure leaves the selected reviewer fallback available", () => {
  const f = setup([backup, { ...backup, model: "backup2" }]);
  try {
    f.catalog({claude:["backup", "backup2"].map(id => ({id, thinkingOptionIds:["high"]}))});
    for (const key of ["left","right"]) assert.equal(f.pick("--role","review","--attempt",key).status,0);
    const recover = (launch:string, replacement:string) => f.pick("--role","review",...failed,
      "--failed-attempt",launch,"--attempt",replacement);
    assert.equal(recover("left","new-left").status,0);
    const before = f.events().length;
    assert.equal(recover("unknown","unknown-retry").status,1);
    assert.equal(recover("right","new-right").status,0);
    assert.equal(recover("right","new-right").status,0);
    assert.equal(recover("new-left","new-right").status,1);
    assert.equal(f.events().length,before);
    assert.equal(JSON.parse(f.pick("--role","review").stdout).roles.review.candidate,1);
    assert.equal(recover("new-right","next").status,6);
  } finally {f.close();}
});
test("selection survives ordinary all and role picks after failure", () => {
  const f = setup([backup, { ...backup, model: "backup2" }]);
  try {
    f.catalog({
      claude: [
        { id: "backup", thinkingOptionIds: ["high"] },
        { id: "backup2", thinkingOptionIds: ["high"] },
      ],
    });
    assert.equal(f.pick("--all").status, 0);
    expectSelected(f.pick("--role", "build", ...failed), 1);
    expectSelected(f.pick("--all"), 1);
    expectSelected(f.pick("--role", "build"), 1);
    assert.equal(
      f.events().filter((e: any) => e.role === "build" && e.kind === "selected").length,
      2,
    );
  } finally {
    f.close();
  }
});
test("none effort is accepted with empty thinking IDs", () => {
  const none = { ...backup, effort: "none" } as Route,
    f = setup([none]);
  try {
    for (const id of ["coordinator-short", "coordinator-long", "grill"] as const)
      f.routes[id].route = { ...backup, model: "healthy" };
    f.save();
    f.catalog({
      claude: [
        { id: "backup", thinkingOptionIds: [], thinkingOptions: "none" },
        { id: "healthy", thinkingOptionIds: ["high"] },
      ],
    });
    assert.equal(f.run("ls", "--pin", f.pin, "--check").status, 0);
    assert.equal(f.pick("--role", "build").status, 0);
  } finally {
    f.close();
  }
});
test("Antigravity subscription matches the exact Gemini Neon model only", () => {
  const neon = { ...backup, provider: "antigravity", model: "gemini-4-neon" };
  assert.equal(billingFor(neon), "subscription");
  assert.equal(billingFor({ ...neon, model: neon.model + "-other" }), "api");
  assert.equal(billingFor({ ...neon, provider: "gemini" }), "api");
});
test("unlisted billing providers use API including prototype names", () => {
  for (const provider of ["constructor", "__proto__", "toString", "other"])
    assert.equal(billingFor({ ...backup, provider }), "api");
});
test("pending approval is sticky and terminal decline blocks", () => {
  const f = setup();
  try {
    f.catalog({ opencode: [], claude: [{ id: "backup", thinkingOptionIds: ["high"] }] });
    assert.equal(f.pick("--role", "build").status, 5);
    const n = f.events().length;
    assert.equal(f.pick("--role", "build").status, 5);
    assert.equal(f.events().length, n);
    assert.equal(f.pick("--role", "build", "--decline").status, 6);
  } finally {
    f.close();
  }
});
test("invalid complete journal records fail every reader", () => {
  const f = setup();
  try {
    writeFileSync(f.log, '{"kind":"selected","role":"build"}\n');
    for (const args of [
      ["pick", "--pin", f.pin, "--role", "build"],
      ["ls", "--pin", f.pin],
      ["verify", "--pin", f.pin, "--role", "build", "--agent", "agent", "--token", "x"],
    ]) {
      const r = f.run(...args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /route-events\.jsonl/);
    }
  } finally {
    f.close();
  }
});
test("reordered route fields cannot bypass mismatch", () => {
  const f = setup();
  try {
    const reordered = { effort: "high", model: primary.model, provider: primary.provider };
    f.writeRows(
      { events: [row("selected", 0, primary)] },
      {
        op: "verify",
        events: [{ kind: "verified", role: "build", route: reordered, result: "mismatch" }],
      },
    );
    const before = readFileSync(f.log, "utf8");
    const r = f.pick("--role", "build", ...failed);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /route mismatch recorded/);
    assert.equal(readFileSync(f.log, "utf8"), before);
  } finally {
    f.close();
  }
});
test("torn approval operation retries atomically", () => {
  const f = setup();
  try {
    f.catalog({ opencode: [], claude: [{ id: "backup", thinkingOptionIds: ["high"] }] });
    assert.equal(f.pick("--role", "build").status, 5);
    const prior = readFileSync(f.log, "utf8");
    writeFileSync(f.log, prior + '{"seq":2,"op":"pick","events":[{"kind":"approved"');
    const r = f.pick(
      "--role",
      "build",
      "--approve",
      "1",
      "--approval",
      "yes",
      "--attempt",
      "approval-1",
    );
    expectSelected(r, 1);
    assert.deepEqual(
      f
        .entries()
        .at(-1)
        .events.map((e: any) => e.kind),
      ["approved", "selected"],
    );
    const bytes = readFileSync(f.log, "utf8");
    assert.equal(
      f.pick("--role", "build", "--approve", "1", "--approval", "yes", "--attempt", "approval-1")
        .stdout,
      r.stdout,
    );
    assert.equal(readFileSync(f.log, "utf8"), bytes);
  } finally {
    f.close();
  }
});
test("ls --check checks the selected fallback", () => {
  const f = setup([backup, { ...backup, model: "backup2" }]);
  try {
    for (const id of ["coordinator-short", "coordinator-long", "grill"] as const)
      f.routes[id].route = { ...backup, model: "healthy" };
    f.save();
    f.catalog({
      claude: [
        { id: "backup2", thinkingOptionIds: ["high"] },
        { id: "healthy", thinkingOptionIds: ["high"] },
      ],
    });
    assert.equal(f.pick("--all").status, 0);
    assert.equal(f.run("ls", "--pin", f.pin, "--check").status, 0);
  } finally {
    f.close();
  }
});
const callers = ["all", "role", "failed", "approve", "decline"] as const;
type Caller = (typeof callers)[number];
function callerArgs(caller: Caller): string[] {
  if (caller === "all") return ["--all"];
  if (caller === "failed") return ["--role", "build", ...failed];
  if (caller === "approve") return ["--role", "build", "--approve", "1", "--approval", "yes"];
  if (caller === "decline") return ["--role", "build", "--decline"];
  return ["--role", "build"];
}
for (const caller of callers) {
  test(`${caller}: different billing is guarded in both directions`, () => {
    for (const [from, to] of [
      [primary, backup],
      [backup, primary],
    ] as const) {
      const routes = caller === "decline" ? [from, to, to] : [from, to];
      const f = setup(routes);
      try {
        f.catalog({
          opencode: [{ id: primary.model, thinkingOptionIds: ["high"] }],
          claude: [{ id: backup.model, thinkingOptionIds: ["high"] }],
        });
        // The primary is missing where the entry starts at candidate zero.
        if (caller === "all" || caller === "role")
          f.catalog(
            from.provider === "opencode"
              ? { opencode: [], claude: [{ id: backup.model, thinkingOptionIds: ["high"] }] }
              : { opencode: [{ id: primary.model, thinkingOptionIds: ["high"] }], claude: [] },
          );
        if (caller === "approve" || caller === "decline")
          f.writeRows({ events: [row("needs-approval", 1, to)] });
        const r = f.pick(...callerArgs(caller));
        assert.equal(r.status, caller === "approve" ? 0 : 5, r.stderr);
        const selected = f.events().filter((e: any) => e.kind === "selected" && e.role === "build");
        assert.equal(selected.length, caller === "approve" ? 1 : 0);
      } finally {
        f.close();
      }
    }
  });
  test(`${caller}: effort skip and downgrade with matching verification`, () => {
    for (const downgrade of [false, true]) {
      const first: Route = { ...backup, model: "missing" };
      const candidates =
        caller === "approve"
          ? [primary, backup]
          : caller === "decline"
            ? [first, primary, backup]
            : [first, backup];
      const f = setup(candidates, downgrade, ["medium", "default", "max"]);
      try {
        f.catalog({
          opencode: [{ id: primary.model, thinkingOptionIds: ["high"] }],
          claude: [{ id: backup.model, thinkingOptionIds: ["medium", "default", "max"] }],
        });
        if (caller === "approve" || caller === "decline")
          f.writeRows({
            events: [row("needs-approval", 1, caller === "approve" ? backup : primary)],
          });
        const r = f.pick(...callerArgs(caller));
        assert.equal(r.status, downgrade ? 0 : 6, r.stderr);
        const events = f.events().filter((e: any) => e.role === "build");
        assert.equal(
          events.some((e: any) => e.kind === "downgrade"),
          downgrade,
        );
        assert.equal(
          events.some(
            (e: any) =>
              e.kind === (caller === "approve" ? "approval-lapsed" : "skipped") &&
              e.reason === "effort-unsupported",
          ),
          !downgrade,
        );
        if (downgrade) {
          assert.equal(JSON.parse(r.stdout).roles.build.route.effort, "medium");
          assert.equal(f.verify("medium").status, 0);
        }
      } finally {
        f.close();
      }
    }
  });
  test(`${caller}: mismatch stops before any journal write`, () => {
    const f = setup();
    try {
      f.writeRows(
        { events: [row("selected", 0, primary)] },
        {
          op: "verify",
          events: [{ kind: "verified", role: "build", route: primary, result: "mismatch" }],
        },
      );
      const before = readFileSync(f.log, "utf8");
      const r = f.pick(...callerArgs(caller));
      assert.equal(r.status, 1);
      assert.match(r.stderr, /route mismatch recorded/);
      assert.equal(readFileSync(f.log, "utf8"), before);
    } finally {
      f.close();
    }
  });
}
for (const caller of ["all", "failed", "decline"] as const) {
  test(`${caller}: prototype-named providers remain API`, () => {
    for (const provider of ["constructor", "__proto__", "toString"]) {
      const unusual = { ...primary, provider },
        f = setup([unusual, backup, backup]);
      try {
        f.catalog(
          Object.fromEntries([
            [provider, []],
            ["claude", [{ id: "backup", thinkingOptionIds: ["high"] }]],
          ]),
        );
        if (caller === "decline") f.writeRows({ events: [row("needs-approval", 1, backup)] });
        const r = f.pick(...callerArgs(caller));
        assert.equal(r.status, 5, r.stderr);
      } finally {
        f.close();
      }
    }
  });
}
test("journal rejects invalid sequence, operation and required event fields", () => {
  const f = setup();
  try {
    const selected = row("selected", 0, primary);
    const bad: any[] = [
      { seq: 2, at: "now", op: "pick", events: [] },
      { seq: 1, at: "now", op: "other", events: [] },
      { seq: 1, at: "now", op: "pick", events: [{ ...selected, kind: "unknown" }] },
      { seq: 1, at: "now", op: "pick", events: [{ ...selected, role: "bogus" }] },
      { seq: 1, at: "now", op: "pick", events: [{ ...selected, candidate: -1 }] },
      { seq: 1, at: "now", op: "pick", events: [{ ...selected, candidate: 2 }] },
      { seq: 1, at: "now", op: "pick", events: [{ ...selected, route: { provider: "codex" } }] },
      {
        seq: 1,
        at: "now",
        op: "pick",
        events: [{ ...selected, kind: "approved", approval: "  " }],
      },
      {
        seq: 1,
        at: "now",
        op: "verify",
        events: [{ kind: "verified", role: "build", route: primary, result: "unknown" }],
      },
    ];
    for (const item of bad) {
      writeFileSync(f.log, JSON.stringify(item) + "\n");
      const r = f.run("ls", "--pin", f.pin);
      assert.equal(r.status, 1, JSON.stringify(item));
      assert.match(r.stderr, /route-events\.jsonl/);
    }
  } finally {
    f.close();
  }
});
test("an unavailable probe cannot clear a recorded mismatch", () => {
  const f = setup();
  try {
    f.writeRows(
      { events: [row("selected", 0, primary)] },
      {
        op: "verify",
        events: [{ kind: "verified", role: "build", route: primary, result: "mismatch" }],
      },
      {
        op: "verify",
        events: [{ kind: "verified", role: "build", route: primary, result: "unavailable" }],
      },
    );
    const before = readFileSync(f.log, "utf8");
    const r = f.pick("--role", "build", ...failed);
    assert.equal(r.status, 1);
    assert.equal(readFileSync(f.log, "utf8"), before);
  } finally {
    f.close();
  }
});
test("decline prioritizes later same-billing candidates", () => {
  const first = { ...backup, model: "missing" },
    later = { ...backup, model: "backup2" },
    f = setup([first, primary, primary, later], true, ["medium"]);
  try {
    f.catalog({
      opencode: [{ id: primary.model, thinkingOptionIds: ["high"] }],
      claude: [{ id: later.model, thinkingOptionIds: ["medium"] }],
    });
    f.writeRows({ events: [row("needs-approval", 1, primary)] });
    const r = f.pick("--role", "build", "--decline");
    expectSelected(r, 3);
    assert.equal(JSON.parse(r.stdout).roles.build.route.effort, "medium");
  } finally {
    f.close();
  }
});
test("downgrade can select none without a thinking option", () => {
  const f = setup([{ ...backup, model: "missing" }, backup], true, []);
  try {
    f.catalog({ claude: [{ id: "backup", thinkingOptionIds: [] }] });
    const r = f.pick("--role", "build");
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).roles.build.route.effort, "none");
    assert.ok(f.events().some((event: any) => event.kind === "downgrade"));
  } finally {
    f.close();
  }
});
test("failed fallback remains pending across ordinary role and all picks", () => {
  const codex: Route = { provider: "codex", model: "first", effort: "high" };
  const api: Route = { provider: "opencode", model: "opencode-go/glm-5.4", effort: "high" };
  const f = setup([codex, backup, api]);
  try {
    const catalog = (codexUp: boolean, claudeUp: boolean) =>
      f.catalog({
        codex: codexUp ? [{ id: "first", thinkingOptionIds: ["high"] }] : false,
        claude: claudeUp ? [{ id: "backup", thinkingOptionIds: ["high"] }] : false,
        opencode: [{ id: api.model, thinkingOptionIds: ["high"] }],
      });
    catalog(true, true);
    expectSelected(f.pick("--role", "build"), 0);
    catalog(false, true);
    expectSelected(f.pick("--role", "build", ...failed), 1);
    expectSelected(f.pick("--role", "build"), 1);
    expectSelected(f.pick("--all"), 1);
    catalog(false, false);
    assert.equal(
      f.pick("--role", "build", "--failed", "--failed-kind", "unavailable", "--reason", "down")
        .status,
      5,
    );
    const before = f.events().filter((e: any) => e.role === "build").length;
    for (const args of [["--role", "build"], ["--all"]]) {
      const r = f.pick(...args);
      assert.equal(r.status, 5);
      assert.equal(JSON.parse(r.stdout).roles.build.candidate, 2);
      assert.equal(f.events().filter((e: any) => e.role === "build").length, before);
    }
    const ls = JSON.parse(f.run("ls", "--pin", f.pin, "--json").stdout);
    assert.equal(ls.build.current, null);
    assert.equal(ls.build.state.status, "needs-approval");
    const checked = f.run("ls", "--pin", f.pin, "--check", "--json");
    assert.equal(checked.status, 3);
    assert.equal(JSON.parse(checked.stdout).build.status, "no-current-selection");
    const verified = f.verify();
    assert.equal(verified.status, 2);
    assert.match(verified.stdout, /no current selection/);
    const event = f.events().at(-1);
    assert.equal(event.kind, "verified");
    assert.equal(event.agentId, "agent");
    assert.equal(event.reason, "no current selection");
    assert.equal(event.route, undefined);
    assert.equal(f.pick("--role", "build").status, 5);
  } finally {
    f.close();
  }
});
test("exhausted failure remains blocked across ordinary role and all picks", () => {
  const codex: Route = { provider: "codex", model: "first", effort: "high" },
    f = setup([codex, backup]);
  try {
    f.catalog({
      codex: [{ id: "first", thinkingOptionIds: ["high"] }],
      claude: [{ id: "backup", thinkingOptionIds: ["high"] }],
    });
    expectSelected(f.pick("--role", "build"), 0);
    f.catalog({ codex: false, claude: false });
    assert.equal(f.pick("--role", "build", ...failed).status, 6);
    const before = f.events().filter((e: any) => e.role === "build").length;
    for (const args of [["--role", "build"], ["--all"]]) {
      const r = f.pick(...args);
      assert.equal(r.status, 6);
      assert.equal(JSON.parse(r.stdout).roles.build.status, "blocked");
      assert.equal(f.events().filter((e: any) => e.role === "build").length, before);
    }
    const ls = JSON.parse(f.run("ls", "--pin", f.pin, "--json").stdout);
    assert.equal(ls.build.current, null);
    assert.equal(ls.build.state.status, "blocked");
    const checked = f.run("ls", "--pin", f.pin, "--check", "--json");
    assert.equal(checked.status, 3);
    assert.equal(JSON.parse(checked.stdout).build.status, "no-current-selection");
    const verified = f.verify();
    assert.equal(verified.status, 2);
    assert.match(verified.stdout, /no current selection/);
    const event = f.events().at(-1);
    assert.equal(event.kind, "verified");
    assert.equal(event.agentId, "agent");
    assert.equal(event.reason, "no current selection");
    assert.equal(event.route, undefined);
    assert.equal(f.pick("--role", "build").status, 6);
  } finally {
    f.close();
  }
});
test("a failed-only operation returns its recorded pending outcome", () => {
  const f = setup();
  try {
    f.writeRows({
      events: [row("failed", 0, primary, { reason: "provider-error: down" })],
      output: {
        status: "needs-approval",
        roles: { build: { status: "needs-approval", candidate: 1, route: backup } },
      },
    });
    const before = f.events().length;
    const r = f.pick("--role", "build");
    assert.equal(r.status, 5);
    assert.equal(JSON.parse(r.stdout).roles.build.candidate, 1);
    assert.equal(f.events().length, before);
    assert.equal(f.verify().status, 2);
  } finally {
    f.close();
  }
});
const lapsePrimary: Route = { provider: "codex", model: "primary", effort: "high" };
const lapseApi: Route = { provider: "opencode", model: "opencode-go/glm-5.4", effort: "high" };
const lapseApiLater: Route = { provider: "opencode", model: "opencode-go/later", effort: "high" };
function approvalFixture(later: Route = backup, downgrade = false) {
  const f = setup([lapsePrimary, lapseApi, later], downgrade);
  const catalog = (apiModels: { id: string; thinkingOptionIds: string[] }[]) =>
    f.catalog({
      codex: false,
      opencode: apiModels,
      claude: [{ id: backup.model, thinkingOptionIds: ["high"] }],
    });
  const available = (efforts = ["high"]) =>
    catalog([
      { id: lapseApi.model, thinkingOptionIds: efforts },
      ...(later.provider === "opencode" ? [{ id: later.model, thinkingOptionIds: ["high"] }] : []),
    ]);
  const lapse = () =>
    catalog(
      later.provider === "opencode" ? [{ id: later.model, thinkingOptionIds: ["high"] }] : [],
    );
  return { ...f, available, lapse };
}
test("approval evaluates only the named candidate after catalog change", () => {
  const f = approvalFixture();
  try {
    f.available();
    assert.equal(f.pick("--role", "build").status, 5);
    f.lapse();
    const result = f.pick("--role", "build", "--approve", "1", "--approval", "only candidate one");
    assert.equal(result.status, 6);
    assert.match(result.stdout, /approved candidate 1 is no longer usable/);
    assert.deepEqual(JSON.parse(result.stdout).roles.build, {
      status: "blocked",
      candidate: 1,
      reason: "approved candidate 1 is no longer usable",
    });
    const events = f.events().filter((e: any) => e.role === "build");
    assert.deepEqual(
      events.map((e: any) => e.kind),
      ["skipped", "needs-approval", "approval-lapsed"],
    );
    assert.equal(events.at(-1).reason, "model-not-in-catalog");
    assert.equal(f.verify().status, 2);
    const view = JSON.parse(f.run("ls", "--pin", f.pin, "--json").stdout);
    assert.equal(view.build.state.status, "approval-lapsed");
    assert.equal(view.build.current, null);
    const check = f.run("ls", "--pin", f.pin, "--check", "--json");
    assert.equal(check.status, 3);
    assert.equal(JSON.parse(check.stdout).build.status, "no-current-selection");
    const repeated = f.pick("--role", "build", "--approve", "1", "--approval", "again");
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /No matching approval pending/);
    f.catalog({
      codex: [{ id: lapsePrimary.model, thinkingOptionIds: ["high"] }],
      opencode: [],
      claude: [{ id: backup.model, thinkingOptionIds: ["high"] }],
    });
    expectSelected(f.pick("--role", "build"), 2);
  } finally {
    f.close();
  }
});
test("after a lapse, another billing change requests fresh approval", () => {
  const f = approvalFixture(lapseApiLater);
  try {
    f.available();
    assert.equal(f.pick("--role", "build").status, 5);
    f.lapse();
    assert.equal(f.pick("--role", "build", "--approve", "1", "--approval", "one").status, 6);
    f.catalog({
      codex: [{ id: lapsePrimary.model, thinkingOptionIds: ["high"] }],
      opencode: [{ id: lapseApiLater.model, thinkingOptionIds: ["high"] }],
      claude: [{ id: backup.model, thinkingOptionIds: ["high"] }],
    });
    const r = f.pick("--role", "build");
    assert.equal(r.status, 5);
    assert.equal(JSON.parse(r.stdout).roles.build.candidate, 2);
    assert.equal(
      f.events().filter((e: any) => e.role === "build" && e.kind === "selected").length,
      0,
    );
  } finally {
    f.close();
  }
});
for (const keyed of [false, true])
  test(`usable approval selects exactly its candidate${keyed ? " with attempt replay" : ""}`, () => {
    const f = approvalFixture(backup, true);
    try {
      f.available(["medium"]);
      assert.equal(f.pick("--role", "build").status, 5);
      const args = [
        "--role",
        "build",
        "--approve",
        "1",
        "--approval",
        "my exact words",
        ...(keyed ? ["--attempt", "key"] : []),
      ];
      const r = f.pick(...args);
      expectSelected(r, 1);
      assert.equal(JSON.parse(r.stdout).roles.build.route.effort, "medium");
      const events = f.events().filter((e: any) => e.role === "build");
      assert.deepEqual(
        events.slice(-3).map((e: any) => e.kind),
        ["downgrade", "approved", "selected"],
      );
      assert.equal(events.at(-2).approval, "my exact words");
      if (keyed) {
        const before = readFileSync(f.log, "utf8");
        f.lapse();
        const replay = f.pick(...args);
        assert.equal(replay.status, 0);
        assert.equal(replay.stdout, r.stdout);
        assert.equal(readFileSync(f.log, "utf8"), before);
      }
    } finally {
      f.close();
    }
  });
test("lapsed approval attempt replays the same blocked result", () => {
  const f = approvalFixture();
  try {
    f.available();
    assert.equal(f.pick("--role", "build").status, 5);
    f.lapse();
    const args = [
      "--role",
      "build",
      "--approve",
      "1",
      "--approval",
      "one",
      "--attempt",
      "lapse-key",
    ];
    const first = f.pick(...args);
    assert.equal(first.status, 6);
    const bytes = readFileSync(f.log, "utf8");
    f.available();
    const replay = f.pick(...args);
    assert.equal(replay.status, 6);
    assert.equal(replay.stdout, first.stdout);
    assert.equal(readFileSync(f.log, "utf8"), bytes);
  } finally {
    f.close();
  }
});
test("all resumes a lapsed role while retaining other selections", () => {
  const f = approvalFixture();
  try {
    f.writeRows({
      events: workerRoles
        .filter((role) => role !== "build")
        .map((role) => ({ role, kind: "selected", candidate: 0, route: lapsePrimary })),
    });
    f.available();
    assert.equal(f.pick("--role", "build").status, 5);
    f.lapse();
    assert.equal(f.pick("--role", "build", "--approve", "1", "--approval", "one").status, 6);
    const before = f.events().filter((e: any) => e.role !== "build").length,
      r = f.pick("--all");
    expectSelected(r, 2);
    assert.equal(f.events().filter((e: any) => e.role !== "build").length, before);
    for (const role of workerRoles.filter((role) => role !== "build"))
      assert.equal(JSON.parse(r.stdout).roles[role].candidate, 0);
  } finally {
    f.close();
  }
});
test("journal rejects malformed approval-lapsed events", () => {
  const f = approvalFixture();
  try {
    for (const event of [
      { kind: "approval-lapsed", role: "build" },
      { kind: "approval-lapsed", role: "build", candidate: 1, route: lapseApi },
      { kind: "approval-lapsed", role: "build", candidate: 9, route: lapseApi, reason: "down" },
    ]) {
      f.writeRows({ events: [event] });
      const r = f.run("ls", "--pin", f.pin);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /route-events\.jsonl/);
    }
  } finally {
    f.close();
  }
});
test("mismatch blocks approval and attempt replay after lapse", () => {
  const f = approvalFixture();
  try {
    f.writeRows(
      { events: [row("selected", 0, lapsePrimary)] },
      {
        op: "verify",
        events: [{ role: "build", kind: "verified", route: lapsePrimary, result: "mismatch" }],
      },
      { events: [row("needs-approval", 1, lapseApi)] },
      {
        events: [row("approval-lapsed", 1, lapseApi, { reason: "provider-unavailable" })],
        attempt: "old",
        request: { role: "build" },
        output: {
          status: "blocked",
          roles: {
            build: {
              status: "blocked",
              candidate: 1,
              reason: "approved candidate 1 is no longer usable",
            },
          },
        },
      },
    );
    const before = readFileSync(f.log, "utf8");
    for (const args of [
      ["--role", "build", "--approve", "1", "--approval", "one"],
      ["--role", "build", "--attempt", "old"],
      ["--all"],
    ]) {
      const r = f.pick(...args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /route mismatch recorded/);
      assert.equal(readFileSync(f.log, "utf8"), before);
    }
  } finally {
    f.close();
  }
});
test("a lapse at the last candidate becomes blocked on the next pick", () => {
  const f = setup([lapsePrimary, lapseApi]);
  try {
    f.catalog({ codex: false, opencode: [{ id: lapseApi.model, thinkingOptionIds: ["high"] }] });
    assert.equal(f.pick("--role", "build").status, 5);
    f.catalog({ codex: false, opencode: [] });
    assert.equal(f.pick("--role", "build", "--approve", "1", "--approval", "one").status, 6);
    const r = f.pick("--role", "build");
    assert.equal(r.status, 6);
    assert.equal(JSON.parse(r.stdout).roles.build.status, "blocked");
    const view = JSON.parse(f.run("ls", "--pin", f.pin, "--json").stdout);
    assert.equal(view.build.state.status, "blocked");
  } finally {
    f.close();
  }
});
test("verification and checked listing report no current route after approval lapse", () => {
  const f = approvalFixture();
  try {
    f.available();
    assert.equal(f.pick("--role", "build").status, 5);
    f.lapse();
    assert.equal(f.pick("--role", "build", "--approve", "1", "--approval", "one").status, 6);
    const verified = f.run(
      "verify",
      "--pin",
      f.pin,
      "--role",
      "build",
      "--agent",
      "agent",
      "--token",
      "x",
      "--json",
    );
    assert.equal(verified.status, 2);
    assert.equal(JSON.parse(verified.stdout).reason, "no current selection");
    const listing = f.run("ls", "--pin", f.pin, "--check", "--json");
    assert.equal(listing.status, 3);
    const build = JSON.parse(listing.stdout).build;
    assert.equal(build.status, "no-current-selection");
    assert.equal(build.state.status, "approval-lapsed");
  } finally {
    f.close();
  }
});
test("attempt key rejects approval of a different candidate without a Paseo call", () => {
  const f = setup([lapsePrimary, lapseApi, lapseApiLater]);
  try {
    f.catalog({
      codex: false,
      opencode: [
        { id: lapseApi.model, thinkingOptionIds: ["high"] },
        { id: lapseApiLater.model, thinkingOptionIds: ["high"] },
      ],
    });
    assert.equal(f.pick("--all").status, 5);
    const first = f.pick("--role", "build", "--approve", "1", "--approval", "x", "--attempt", "K");
    expectSelected(first, 1);
    assert.equal(f.pick("--role", "build", ...failed).status, 5);
    f.catalog({ codex: false, opencode: [{ id: lapseApi.model, thinkingOptionIds: ["high"] }] });
    const before = readFileSync(f.log, "utf8"),
      calls = f.calls();
    const conflict = f.pick(
      "--role",
      "build",
      "--approve",
      "2",
      "--approval",
      "x",
      "--attempt",
      "K",
    );
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /attempt K was already used for a different request/);
    assert.equal(readFileSync(f.log, "utf8"), before);
    assert.equal(f.calls(), calls);
    const fresh = f.pick(
      "--role",
      "build",
      "--approve",
      "2",
      "--approval",
      "x",
      "--attempt",
      "fresh",
    );
    assert.equal(fresh.status, 6);
    assert.match(fresh.stdout, /approved candidate 2 is no longer usable/);
  } finally {
    f.close();
  }
});
test("an attempt key cannot cross roles and leaves review pending", () => {
  const f = approvalFixture();
  try {
    f.available();
    assert.equal(f.pick("--all").status, 5);
    expectSelected(
      f.pick("--role", "build", "--approve", "1", "--approval", "yes", "--attempt", "K"),
      1,
    );
    const before = readFileSync(f.log, "utf8"),
      calls = f.calls();
    const r = f.pick("--role", "review", "--approve", "1", "--approval", "yes", "--attempt", "K");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /attempt K was already used for a different request/);
    assert.equal(readFileSync(f.log, "utf8"), before);
    assert.equal(f.calls(), calls);
    assert.equal(
      JSON.parse(f.run("ls", "--pin", f.pin, "--json").stdout).review.state.status,
      "needs-approval",
    );
  } finally {
    f.close();
  }
});
test("an attempt key cannot change between all and role", () => {
  for (const allFirst of [true, false]) {
    const f = approvalFixture();
    try {
      f.available();
      const first = allFirst ? ["--all"] : ["--role", "build"],
        second = allFirst ? ["--role", "build"] : ["--all"];
      assert.equal(f.pick(...first, "--attempt", "K").status, 5);
      const before = readFileSync(f.log, "utf8"),
        calls = f.calls();
      const r = f.pick(...second, "--attempt", "K");
      assert.equal(r.status, 1);
      assert.match(r.stderr, /attempt K was already used for a different request/);
      assert.equal(readFileSync(f.log, "utf8"), before);
      assert.equal(f.calls(), calls);
    } finally {
      f.close();
    }
  }
});
test("exact failed retry replays without another catalog query", () => {
  const second = { ...backup, model: "backup2" },
    f = setup([backup, second]);
  try {
    f.catalog({
      claude: [
        { id: backup.model, thinkingOptionIds: ["high"] },
        { id: second.model, thinkingOptionIds: ["high"] },
      ],
    });
    expectSelected(f.pick("--role", "build"), 0);
    const args = ["--role", "build", ...failed, "--attempt", "K"],
      first = f.pick(...args);
    expectSelected(first, 1);
    const before = readFileSync(f.log, "utf8"),
      calls = f.calls();
    f.catalog({ claude: false });
    const replay = f.pick(...args);
    assert.equal(replay.status, 0);
    assert.equal(replay.stdout, first.stdout);
    assert.equal(readFileSync(f.log, "utf8"), before);
    assert.equal(f.calls(), calls);
  } finally {
    f.close();
  }
});
test("attempt request comparison includes approval words and failure reason", () => {
  const f = approvalFixture();
  try {
    f.available();
    assert.equal(f.pick("--role", "build").status, 5);
    expectSelected(
      f.pick("--role", "build", "--approve", "1", "--approval", "yes", "--attempt", "K"),
      1,
    );
    const before = readFileSync(f.log, "utf8"),
      calls = f.calls();
    for (const args of [
      ["--role", "build", "--approve", "1", "--approval", "different", "--attempt", "K"],
      ["--role", "build", ...failed, "--attempt", "K"],
    ]) {
      const r = f.pick(...args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /different request/);
      assert.equal(readFileSync(f.log, "utf8"), before);
      assert.equal(f.calls(), calls);
    }
  } finally {
    f.close();
  }
});
test("mismatch takes precedence over exact retry and cross-role key reuse", () => {
  const f = setup([backup]);
  try {
    f.catalog({ claude: [{ id: backup.model, thinkingOptionIds: ["high"] }] });
    const args = ["--role", "build", "--attempt", "K"];
    expectSelected(f.pick(...args), 0);
    assert.equal(f.verify("low").status, 4);
    const before = readFileSync(f.log, "utf8"),
      calls = f.calls();
    const exact = f.pick(...args);
    assert.equal(exact.status, 1);
    assert.match(exact.stderr, /route mismatch recorded/);
    const conflict = f.pick("--role", "build", ...failed, "--attempt", "K");
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /route mismatch recorded/);
    const other = f.pick("--role", "review", "--attempt", "K");
    assert.equal(other.status, 1);
    assert.match(other.stderr, /different request/);
    assert.equal(readFileSync(f.log, "utf8"), before);
    assert.equal(f.calls(), calls);
  } finally {
    f.close();
  }
});
test("journal rejects missing or malformed attempt requests", () => {
  const f = setup();
  try {
    const output = { status: "blocked", roles: { build: { status: "blocked" } } };
    for (const request of [
      undefined,
      null,
      {},
      { role: "no-such-role" },
      { role: "build", all: true },
      { all: false },
      { role: "build", failed: "yes" },
      { role: "build", failed: true, failedKind: "provider-error" },
      { role: "build", approve: 1 },
      { role: "build", decline: true, extra: true },
    ]) {
      f.writeRows({
        attempt: "K",
        ...(request === undefined ? {} : { request }),
        output,
        events: [],
      });
      const r = f.run("ls", "--pin", f.pin);
      assert.equal(r.status, 1, JSON.stringify(request));
      assert.match(r.stderr, /route-events\.jsonl/);
    }
  } finally {
    f.close();
  }
});
test("failure attempt keys include failed kind and reason", () => {
  const second = { ...backup, model: "backup2" },
    f = setup([backup, second]);
  try {
    f.catalog({
      claude: [
        { id: backup.model, thinkingOptionIds: ["high"] },
        { id: second.model, thinkingOptionIds: ["high"] },
      ],
    });
    expectSelected(f.pick("--role", "build"), 0);
    expectSelected(f.pick("--role", "build", ...failed, "--attempt", "K"), 1);
    const before = readFileSync(f.log, "utf8"),
      calls = f.calls();
    for (const args of [
      ["--failed", "--failed-kind", "unavailable", "--reason", "quota"],
      ["--failed", "--failed-kind", "provider-error", "--reason", "other"],
    ]) {
      const r = f.pick("--role", "build", ...args, "--attempt", "K");
      assert.equal(r.status, 1);
      assert.match(r.stderr, /different request/);
      assert.equal(f.calls(), calls);
      assert.equal(readFileSync(f.log, "utf8"), before);
    }
  } finally {
    f.close();
  }
});
test("invalid options are rejected before reading the journal", () => {
  const f = setup();
  try {
    writeFileSync(f.log, "{bad\n");
    const r = f.pick("--role", "build", "--approve", "1", "--attempt", "K");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Invalid pick options/);
  } finally {
    f.close();
  }
});
test("a pick that changes no selection appends no journal line (#96)", () => {
  const f = setup([backup]);
  try {
    f.catalog({ claude: [{ id: "backup", thinkingOptionIds: ["high"] }] });
    expectSelected(f.pick("--role", "build"), 0);
    assert.equal(f.entries().length, 1);
    const before = readFileSync(f.log, "utf8");
    expectSelected(f.pick("--role", "build"), 0);
    assert.equal(readFileSync(f.log, "utf8"), before);
    assert.equal(f.pick("--all").status, 0);
    assert.equal(f.entries().length, 2);
    const all = readFileSync(f.log, "utf8");
    assert.equal(f.pick("--all").status, 0);
    assert.equal(readFileSync(f.log, "utf8"), all);
    assert.ok(f.entries().every((row: any) => row.events.length > 0));
    // An attempt key keeps its line so the key stays bound to its request.
    expectSelected(f.pick("--role", "build", "--attempt", "K"), 0);
    assert.equal(f.entries().length, 3);
    assert.deepEqual(f.entries()[2].events, []);
    assert.match(f.pick("--role", "review", "--attempt", "K").stderr, /attempt K was already used/);
  } finally {
    f.close();
  }
});
test("journal rejects a saved attempt request naming a non-worker role (#96)", () => {
  const f = setup();
  try {
    const output = { status: "blocked", roles: { build: { status: "blocked" } } };
    f.writeRows({ attempt: "K", request: { role: "build" }, output, events: [] });
    assert.equal(f.run("ls", "--pin", f.pin).status, 0);
    for (const role of ["coordinator-short", "coordinator-long", "grill"]) {
      f.writeRows({ attempt: "K", request: { role }, output, events: [] });
      const r = f.run("ls", "--pin", f.pin);
      assert.equal(r.status, 1, role);
      assert.match(r.stderr, /route-events\.jsonl/);
    }
  } finally {
    f.close();
  }
});
