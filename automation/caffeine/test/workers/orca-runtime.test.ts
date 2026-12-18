import { expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { startJob, statusJob, resumeJob, sendJob } from "../../src/workers/jobs.ts";
import { createOrcaRuntime, orcaRuntime } from "../../src/workers/orca-runtime.ts";
import { openJobs, type SavedJob } from "../../src/workers/store.ts";
import type { OrcaInventory } from "../../src/workers/orca-identity.ts";
import { turn } from "../../src/workers/delivery-worker.ts";
import { Refused, workerSettings } from "../../src/workers/runtime.ts";
import { piHarness } from "../../src/workers/pi-harness.ts";
import submitExtension from "../../workers/herdr-submit.ts";

test("Orca verifies the pinned Pi thinking level and reports drift before submitting", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-level-")));
  const saved = { state: process.env.CAFFEINE_WORKER_STATE, profile: process.env.ORCA_USER_DATA_PATH };
  const store = openJobs(root);
  const job = store.start({
    key: "ready", content: "test", checkout: process.cwd(), pane: "review", explicitBackend: "orca",
    runtime: {
      backend: "orca", enabled: true, dedicated: true, userDataPath: root, statusExtension: __filename,
      provider: "test", model: "fixture", tools: ["read"], thinking: "minimal", startTimeoutMs: 1000,
      delivery: { id: "test", role: "reviewer", run: root },
    },
  });
  store.close();
  process.env.CAFFEINE_WORKER_STATE = process.env.ORCA_USER_DATA_PATH = root;
  const flags = new Map([
    ["caffeine-worker-socket", job.socket], ["caffeine-worker-token", job.launchToken],
    ["caffeine-worker-session", job.sessionFile],
  ]);
  let level = "minimal", sent = 0;
  const hooks: Record<string, Function> = {};
  try {
    submitExtension({
      registerFlag() {}, getFlag: (name) => flags.get(name),
      on(name, callback) { hooks[name] = callback; },
      getActiveTools: () => ["read"], getThinkingLevel: () => level,
      sendUserMessage: () => { sent++; },
    });
    hooks.session_start!({}, {
      model: { provider: "test", id: "fixture" }, isIdle: () => true, hasPendingMessages: () => false,
      sessionManager: { getSessionId: () => "review", getSessionFile: () => job.sessionFile },
    });
    for (let i = 0; i < 100 && !piHarness.readLocator(job); i++) await delay(10);
    const {endpoint, generation} = piHarness.readLocator(job)!;
    const identify = () => piHarness.request(job, endpoint, {kind:"identify"});
    expect(await identify()).toMatchObject({verified:true, ready:true});
    level = "high";
    await expect(orcaRuntime.find(job)).rejects.toBeInstanceOf(Refused);
    expect(await identify()).toMatchObject({refused: expect.stringMatching(/expected minimal, got high/)});
    const submit = () => piHarness.request(job, endpoint, {
      kind: "submit", session: "review", generation, text: "test",
    });
    expect(await submit()).toHaveProperty("refused");
    expect(sent).toBe(0);
    level = "minimal";
    expect(await submit()).toEqual({submitted:true});
    expect(sent).toBe(1);
  } finally {
    hooks.session_shutdown?.();
    if (saved.state === undefined) delete process.env.CAFFEINE_WORKER_STATE;
    else process.env.CAFFEINE_WORKER_STATE = saved.state;
    if (saved.profile === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = saved.profile;
    rmSync(dirname(job.socket!), {recursive:true, force:true});
    rmSync(root, {recursive:true, force:true});
  }
});

test("Orca Pi grants read-only snapshot access for the authenticated turn", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-skills-")));
  const store = openJobs(root);
  const job = store.start({
    key: "ready", content: "test", checkout: process.cwd(), pane: "build", explicitBackend: "orca",
    runtime: {
      backend: "orca", enabled: true, dedicated: true, userDataPath: root, statusExtension: __filename,
      provider: "test", model: "fixture", tools: ["read", "write"], startTimeoutMs: 1000,
      delivery: { id: "test", role: "implementer", run: root },
    },
  });
  store.close();
  const hooks: Record<string, Function> = {};
  const flags = new Map([
    ["caffeine-worker-socket", job.socket], ["caffeine-worker-token", job.launchToken],
    ["caffeine-worker-session", job.sessionFile],
  ]);
  const snapshots = join(root, "worker-skills/snapshots");
  const first = join(snapshots, "a".repeat(64));
  const other = join(snapshots, "b".repeat(64));
  const versions = ["a".repeat(64), ...Array.from({ length: 1_000 }, (_, i) => i.toString(16).padStart(64, "0"))];
  const last = join(snapshots, versions.at(-1)!);
  const entry = join(first, "SKILL.md");
  const otherEntry = join(other, "SKILL.md");
  const lastEntry = join(last, "SKILL.md");
  const refs = join(first, "references");
  const reference = join(refs, "sample.md");
  const hard = join(refs, "hard.md");
  const link = join(refs, "link.md");
  const assigned = join(root, "round-1", `assignment-${"a".repeat(64)}-1.txt`);
  const forged = join(root, "round-1", `assignment-${"b".repeat(64)}-1.txt`);
  try {
    mkdirSync(refs, { recursive: true, mode: 0o700 });
    mkdirSync(other, { mode: 0o700 });
    mkdirSync(last, { mode: 0o700 });
    writeFileSync(entry, "entry", { mode: 0o400 });
    writeFileSync(reference, "description", { mode: 0o400 });
    writeFileSync(otherEntry, "another worker", { mode: 0o400 });
    writeFileSync(lastEntry, "last authorized skill", { mode: 0o400 });
    linkSync(otherEntry, hard);
    symlinkSync(otherEntry, link);
    for (const dir of [first, other, refs, last]) chmodSync(dir, 0o500);
    const pin = join(root, "worker-skills/assignments/build.json");
    mkdirSync(dirname(pin), { mode: 0o700 });
    const contents = JSON.stringify(versions.map((version) => ({ version })));
    writeFileSync(pin, contents, { mode: 0o400 });
    const manifest = { worker: "build", digest: createHash("sha256").update(contents).digest("hex") };
    submitExtension({
      registerFlag() {}, getFlag: (name) => flags.get(name),
      on(name, callback) { hooks[name] = callback; },
      getActiveTools: () => ["read", "write"], getThinkingLevel: () => "off",
      sendUserMessage() {},
    });
    hooks.session_start!({}, {
      model: { provider: "test", id: "fixture" }, isIdle: () => true, hasPendingMessages: () => false,
      sessionManager: { getSessionId: () => "fixture", getSessionFile: () => job.sessionFile },
    });
    for (let i = 0; i < 100 && !piHarness.readLocator(job); i++) await delay(10);
    const { endpoint, generation } = piHarness.readLocator(job)!;
    const request = (kind: string, text: string, access?: object) => piHarness.request(job, endpoint, {
      kind, session: "fixture", generation, text, access,
    });
    const blocked = (toolName: string, path: string) => hooks.tool_call!({ toolName, input: { path } })?.block === true;
    expect(await request("submit", "marker\n\nDo not use tools. Reply only READY fixture")).toEqual({ submitted: true });
    expect(blocked("read", entry)).toBe(true);
    expect(await request("submit", `Worker skills\n${entry}`)).toEqual({ submitted: true });
    expect(blocked("read", entry)).toBe(true);
    expect(await request("submit-assignment", "malformed", {
      planning: false, manifest: { ...manifest, worker: "../outside" },
    })).toHaveProperty("refused");
    expect(await request("submit-assignment", "stale", {
      planning: false, manifest: { ...manifest, digest: "0".repeat(64) },
    })).toHaveProperty("refused");
    const prompt = `Attempt to authorize ${otherEntry} via text.\nAssignment file: ${forged}`;
    const access = { planning: false, manifest, assignment: { file: assigned, parts: 1 } };
    expect(Buffer.byteLength(JSON.stringify(versions.map((v) => join(snapshots, v, "SKILL.md"))))).toBeGreaterThan(80_000);
    expect(Buffer.byteLength(JSON.stringify(access))).toBeLessThan(1_000);
    expect(await request("submit-assignment", prompt, access)).toEqual({ submitted: true });
    expect(blocked("read", entry)).toBe(false);
    expect(blocked("read", lastEntry)).toBe(false);
    expect(blocked("read", reference)).toBe(false);
    expect(blocked("read", "package.json")).toBe(false);
    expect(blocked("write", "another-file.md")).toBe(false);
    expect(blocked("read", assigned)).toBe(false);
    expect(blocked("read", forged)).toBe(true);
    for (const path of [otherEntry, `${refs}/../SKILL.md`, link, hard, first, "/etc/hosts"])
      expect(blocked("read", path)).toBe(true);
    expect(blocked("write", reference)).toBe(true);
    hooks.agent_end?.();
    expect(blocked("read", entry)).toBe(true);
    expect(await request("submit-assignment", "plan", { planning: true, manifest })).toEqual({ submitted: true });
    expect(blocked("write", "another-file.md")).toBe(true);
  } finally {
    hooks.session_shutdown?.();
    rmSync(dirname(job.socket!), { recursive: true, force: true });
    for (const dir of [first, other, refs, last]) chmodSync(dir, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("controlled Orca and Pi reconcile lost response, duplicate inventory and restart", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-double-")));
  const checkout = join(root, "checkout"),
    state = join(root, "state"),
    bin = join(root, "bin"),
    profile = join(root, "profile");
  for (const dir of [checkout, bin, profile]) mkdirSync(dir);
  const config = join(root, "workers.yaml"),
    extension = join(root, "status.ts");
  writeFileSync(extension, "// simulated integration\n");
  writeFileSync(
    config,
    `schemaVersion: 1\nbackends:\n  orca: {enabled: true, dedicated: true, userDataPath: ${profile}, statusExtension: ${extension}, provider: test, model: fixture, tools: [read, edit], startTimeoutMs: 1000}\n`,
  );
  for (const [name, version] of [
    ["orca", "1.4.310"],
    ["pi", "1.10.0"],
  ] as const) {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`);
    chmodSync(path, 0o700);
  }
  const names = [
    "PATH",
    "CAFFEINE_WORKER_STATE",
    "CAFFEINE_WORKER_CONFIG",
    "CAFFEINE_WORKER_ASSETS",
    "ORCA_USER_DATA_PATH",
  ] as const;
  const old = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    PATH: bin + ":" + old.PATH,
    CAFFEINE_WORKER_STATE: state,
    CAFFEINE_WORKER_CONFIG: config,
    CAFFEINE_WORKER_ASSETS: join(import.meta.dirname, "../../workers"),
    ORCA_USER_DATA_PATH: profile,
  });
  const original = { ...orcaRuntime };
  let lastSubmission: Record<string, unknown> | undefined;
  let generation = 0,
    submissions = 0,
    loseResponse = true,
    loseLaunch = true,
    duplicate = false,
    rotateOnSubmit = false,
    exitOnSubmit = false,
    partialOnSubmit = false,
    truncateOnExit = false,
    truncated = false,
    appearAfter = -1,
    unknownTerminal = false,
    busyOnSubmit = false,
    hideOnSubmit = false,
    thinkingDrift = false;
  const exited = new Set<number>();
  let worker:
    | {
        job: SavedJob;
        identity: {
          pane: string;
          cwd: string;
          session: string;
          file: string;
          generation: string;
          endpoint: string;
          ready: boolean;
          verified: boolean;
          processId: number;
        };
      }
    | undefined;
  const io = {
    inventory: (): OrcaInventory => ({
      truncated,
      hostScope: { hostIds: ["local"], omittedHostIds: [] },
      terminals: [
        ...(worker ? [worker.identity.pane, ...(duplicate ? ["tab:copy"] : [])] : []),
        ...(unknownTerminal || appearAfter-- === 0 ? ["tab:unknown"] : []),
      ].map((pane) => ({
        tabId: "tab",
        leafId: pane.split(":")[1]!,
        connected: true,
        executionHostId: "local",
        worktreePath: checkout,
        agentIdentity: "pi",
      })),
    }),
    snapshot: async () => (worker ? [worker] : []),
    processExited: (pid: number) => exited.has(pid),
    create: (job: SavedJob) => {
      generation++;
      const file = job.sessionFile!;
      let session: string;
      try {
        session = JSON.parse(readFileSync(file, "utf8").split("\n")[0]!).id;
      } catch {
        session = randomUUID();
        writeFileSync(file, JSON.stringify({ type: "session", id: session }) + "\n");
      }
      worker = {
        job,
        identity: {
          pane: `tab:p${generation}`,
          cwd: checkout,
          session,
          file,
          generation: `generation-${generation}`,
          endpoint: `/fixture/${generation}`,
          ready: true,
          verified: true,
          processId: 50_000 + generation,
        },
      };
      if (loseLaunch) {
        loseLaunch = false;
        throw new Error("lost launch response");
      }
    },
    submit: async (_job: SavedJob, _endpoint: string, request: Record<string, unknown>) => {
      lastSubmission = request;
      if (rotateOnSubmit) {
        rotateOnSubmit = false;
        worker!.identity.generation = "replaced-at-submit";
        return { refused: "Worker identity changed." };
      }
      submissions++;
      const input = randomUUID(),
        output = randomUUID();
      appendFileSync(
        worker!.identity.file,
        JSON.stringify({
          type: "message",
          id: input,
          parentId: null,
          message: { role: "user", content: request.text },
        }) +
          "\n" +
          (partialOnSubmit
            ? ""
            : JSON.stringify({
                type: "message",
                id: output,
                parentId: input,
                message: {
                  role: "assistant",
                  content: String(request.text).endsWith("\n\nready drift") ? "READY preflight-drift" : "fixture",
                  stopReason: "stop",
                  provider: "test",
                  model: "fixture",
                },
              }) + "\n"),
      );
      if (exitOnSubmit) {
        exited.add(worker!.identity.processId);
        worker = undefined;
        exitOnSubmit = false;
        if (truncateOnExit) truncated = true;
        throw new Error("response lost after worker exit");
      }
      if (busyOnSubmit) {
        worker!.identity.ready = false;
        busyOnSubmit = false;
        throw new Error("response lost while worker remains active");
      }
      if (hideOnSubmit) {
        worker = undefined;
        hideOnSubmit = false;
        throw new Error("worker is alive but its endpoint is unavailable");
      }
      if (loseResponse) {
        loseResponse = false;
        throw new Error("lost response");
      }
      return { submitted: true };
    },
  };
  Object.assign(orcaRuntime, createOrcaRuntime(io));
  const observe = orcaRuntime.observe;
  orcaRuntime.observe = async (...args) => {
    if (thinkingDrift)
      throw new Refused("Pi thinking differs from the pinned level (expected minimal, got high).");
    return observe(...args);
  };
  try {
    // An interrupted advisory launch may leave a terminal without a native
    // identity. Preserve the same required request through operator recovery.
    unknownTerminal = true;
    for (let retry = 0; retry < 2; retry++) {
      await expect(
        startJob({ checkout, key: "first", content: "hello", backend: "orca", pane: "builder" }),
      ).rejects.toThrow(/tab:unknown.*resume the same run/);
    }
    expect(submissions).toBe(0);
    unknownTerminal = false;
    // The first inventory is clean, the second includes an abandoned pane.
    // Neither verification may consume the launch request.
    appearAfter = 1;
    await expect(
      startJob({ checkout, key: "first", content: "hello", backend: "orca", pane: "builder" }),
    ).rejects.toThrow(/tab:unknown.*resume the same run/);
    expect(generation).toBe(0);
    expect(submissions).toBe(0);
    let view = await startJob({
      checkout,
      key: "first",
      content: "hello",
      backend: "orca",
      pane: "builder",
    });
    expect(view.operation?.state).toBe("completed");
    expect(
      (
        await startJob({
          checkout,
          key: "first",
          content: "hello",
          backend: "orca",
          pane: "builder",
        })
      ).id,
    ).toBe(view.id);
    expect(submissions).toBe(1);
    const db = openJobs(state);
    const job = db.byId(view.id);
    db.close();
    const { processId: _legacyPid, ...legacyBinding } = job.binding!;
    expect(await orcaRuntime.finishedAfterExit!(job, legacyBinding)).toBe(false);
    await expect(
      orcaRuntime.submit(job, { ...job.binding!, generation: "stale" }, "bad"),
    ).rejects.toThrow(/identity changed/);
    rotateOnSubmit = true;
    expect((await sendJob(view.id, "stale", "must not arrive")).operation?.state).toBe("refused");
    expect(submissions).toBe(1);
    expect((await resumeJob(view.id)).status).toBe("idle");
    duplicate = true;
    expect((await statusJob(view.id)).status).toMatch(/inventory and live Pi processes differ/);
    duplicate = false;
    expect((await statusJob(view.id)).status).toBe("idle");
    expect(submissions).toBe(1);
    worker = undefined;
    view = await resumeJob(view.id);
    expect(view.status).toBe("idle");
    expect(view.target).not.toBe(job.binding!.target);
    view = await sendJob(view.id, "second", "continue");
    expect(view.operation?.state).toBe("completed");
    expect((await sendJob(view.id, "second", "continue")).operation?.state).toBe("completed");
    expect(submissions).toBe(2);
    worker = undefined;
    const plan = {
      id: "delivery",
      repo: checkout,
      run: root,
      baseline: "base",
      inputTree: "tree",
      profile: workerSettings().orca,
      panes: { implementer: "implementer", reviewer: "reviewer" },
    };
    const driftPlan = { ...plan, panes: { ...plan.panes, reviewer: "reviewer-drift" } };
    const beforeDrift = submissions;
    busyOnSubmit = true;
    expect(await turn(driftPlan, "reviewer", undefined, "preflight-drift", "ready drift")).toBeUndefined();
    expect(submissions).toBe(beforeDrift + 1);
    worker!.identity.ready = true;
    thinkingDrift = true;
    await expect(
      turn(driftPlan, "reviewer", undefined, "preflight-drift", "ready drift"),
    ).rejects.toThrow(/thinking differs.*expected minimal, got high/);
    expect(submissions).toBe(beforeDrift + 1);
    thinkingDrift = false;
    const ready = await turn(driftPlan, "reviewer", undefined, "preflight-drift", "ready drift");
    expect(ready?.reply).toBe("READY preflight-drift");
    expect(submissions).toBe(beforeDrift + 1);
    worker = undefined;
    const result = await turn(plan, "reviewer", undefined, "preflight", "delivery prompt");
    expect(result?.reply).toBe("fixture");
    expect(result?.verifiedModel).toEqual({ provider: "test", model: "fixture" });
    const access = { planning: false, manifest: { worker: "review", digest: "a".repeat(64) } };
    const sentBeforePause = submissions;
    unknownTerminal = true;
    for (let retry = 0; retry < 2; retry++) {
      await expect(
        turn(plan, "reviewer", result!.actor, "review-attempt", "review result", access),
      ).rejects.toThrow(/tab:unknown.*resume the same run/);
    }
    expect(submissions).toBe(sentBeforePause);
    unknownTerminal = false;
    exitOnSubmit = true;
    const review = await sendJob(result!.actor.job, "review-attempt", "review result", "delivery", access);
    expect(review.operation?.state).toBe("completed");
    expect(lastSubmission).toMatchObject({ kind: "submit-assignment", access });
    const beforeRecovery = generation;
    unknownTerminal = true;
    await expect(
      turn(plan, "reviewer", result!.actor, "review-attempt", "review result", access),
    ).rejects.toThrow(/inventory/);
    expect(generation).toBe(beforeRecovery);
    unknownTerminal = false;
    const recovered = await turn(
      plan,
      "reviewer",
      result!.actor,
      "review-attempt",
      "review result",
      access,
    );
    expect(recovered?.reply).toBe("fixture");
    expect(generation).toBe(beforeRecovery);
    busyOnSubmit = true;
    let active = await startJob({
      checkout,
      key: "active",
      content: "still running",
      backend: "orca",
      pane: "active",
    });
    expect(active.operation?.state).toBe("accepted");
    expect((await statusJob(active.id)).operation?.state).toBe("accepted");
    worker!.identity.ready = true;
    active = await statusJob(active.id);
    expect(active.operation?.state).toBe("completed");
    worker = undefined;
    hideOnSubmit = true;
    const hidden = await startJob({
      checkout,
      key: "hidden",
      content: "still alive",
      backend: "orca",
      pane: "hidden",
    });
    expect(hidden.operation?.state).toBe("accepted");
    expect((await statusJob(hidden.id)).operation?.state).toBe("accepted");
    // A native final reply survives an exit, but incomplete inventories and
    // partial transcripts must remain pending until proof is available.
    worker = undefined;
    exitOnSubmit = true;
    truncateOnExit = true;
    let finished = await startJob({
      checkout,
      key: "exit",
      content: "finished before exit",
      backend: "orca",
      pane: "exit",
    });
    expect(finished.operation?.state).toBe("accepted");
    expect((await statusJob(finished.id)).operation?.state).toBe("accepted");
    truncated = false;
    unknownTerminal = true;
    expect((await statusJob(finished.id)).operation?.state).toBe("accepted");
    unknownTerminal = false;
    const savedStore = openJobs(state);
    const savedExit = savedStore.byId(finished.id);
    savedStore.close();
    worker = {
      job: { ...savedExit, id: "other" },
      identity: {
        pane: "tab:copy",
        cwd: checkout,
        session: savedExit.binding!.session!,
        file: savedExit.sessionFile!,
        generation: "copy",
        endpoint: "/fixture/copy",
        ready: false,
        verified: true,
        processId: 60_001,
      },
    };
    expect((await statusJob(finished.id)).operation?.state).toBe("accepted");
    worker = undefined;
    finished = await statusJob(finished.id);
    expect(finished.operation?.state).toBe("completed");
    expect(
      (
        await startJob({
          checkout,
          key: "exit",
          content: "finished before exit",
          backend: "orca",
          pane: "exit",
        })
      ).id,
    ).toBe(finished.id);
    const sendsAfterExit = submissions;
    expect((await statusJob(finished.id)).operation?.state).toBe("completed");
    expect(submissions).toBe(sendsAfterExit);
    worker = undefined;
    partialOnSubmit = true;
    exitOnSubmit = true;
    truncateOnExit = false;
    const partial = await startJob({
      checkout,
      key: "partial",
      content: "interrupted",
      backend: "orca",
      pane: "partial",
    });
    expect(partial.operation?.state).toBe("accepted");
    await expect(resumeJob(partial.id)).rejects.toThrow(/Resolve the last submitted prompt/);
    partialOnSubmit = false;
    writeFileSync(join(bin, "orca"), "#!/bin/sh\nprintf '9.0.0\\n'\n");
    const unsupported = await startJob({
      checkout,
      key: "unsupported",
      content: "no launch",
      backend: "orca",
      pane: "other",
    });
    expect(unsupported.status).toBe("refused");
    expect(unsupported.reason).toMatch(/1\.4\.310/);
    expect(submissions).toBe(sendsAfterExit + 1);
    rmSync(join(bin, "orca"));
    process.env.PATH = bin;
    const absent = await startJob({
      checkout,
      key: "missing",
      content: "no launch",
      backend: "orca",
      pane: "missing",
    });
    expect(absent.status).toBe("refused");
    expect(absent.reason).toMatch(/executable is unavailable/);
  } finally {
    Object.assign(orcaRuntime, original);
    for (const name of names) {
      const value = old[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
