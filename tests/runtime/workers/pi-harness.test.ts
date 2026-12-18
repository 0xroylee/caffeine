import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piHarness } from "../../../packages/runtimes/src/pi-harness.ts";
import { herdrRuntime, piReceipt as legacyReceipt } from "../../../packages/runtimes/src/herdr-runtime.ts";
import { herdrConfigRoot } from "../../../packages/core/src/jobs/runtime.ts";
import type { SavedJob, Operation } from "../../../packages/core/src/jobs/store.ts";

test("Pi receipt and delivery evidence refuse duplicates, interrupted turns and stale sessions", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-harness-"));
  const file = join(root, "session.jsonl");
  const binding = {
    target: "tab:a",
    session: "session",
    generation: "g1",
    endpoint: join(root, "socket"),
  };
  const job: SavedJob = {
    id: "j-1",
    checkout: root,
    pane: "builder",
    binding,
    launch: "bound",
    observation: null,
    failure: null,
    launchToken: "token",
    socket: join(root, "locator"),
    sessionFile: file,
    runtime: {
      backend: "orca",
      enabled: true,
      dedicated: true,
      userDataPath: root,
      statusExtension: join(root, "status"),
      provider: "test",
      model: "model",
      tools: ["read"],
      startTimeoutMs: 1000,
      delivery: { id: "delivery", run: root, role: "implementer" },
    },
  };
  const operation: Operation = {
    seq: 1,
    marker: "marker",
    prompt: "task",
    state: "completed",
    input: "in",
    output: "out",
    failure: null,
  };
  const header = { type: "session", id: "session" };
  const input = {
    type: "message",
    id: "in",
    parentId: null,
    message: { role: "user", content: "marker\n\ntask" },
  };
  const output = {
    type: "message",
    id: "out",
    parentId: "in",
    message: {
      role: "assistant",
      content: "done",
      provider: "test",
      model: "model",
      stopReason: "stop",
    },
  };
  const save = (...rows: unknown[]) =>
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  try {
    expect(piHarness.response({ submitted: true }).submitted).toBe(true);
    expect(() => piHarness.response({ submitted: "yes" })).toThrow();
    save(header, input, output);
    expect(await piHarness.receipt(job, binding, "marker\n\ntask")).toEqual({
      input: "in",
      output: "out",
    });
    expect(await legacyReceipt(job, binding, "marker\n\ntask")).toEqual({
      input: "in",
      output: "out",
    });
    expect((await piHarness.deliveryReply(job, operation)).reply).toBe("done");
    save(header, input);
    expect(await piHarness.receipt(job, binding, "marker\n\ntask")).toEqual({
      input: "in",
      output: null,
    });
    await expect(piHarness.deliveryReply(job, operation)).rejects.toThrow(/evidence changed/);
    save(header, input, output, { ...input, id: "duplicate" });
    expect(await piHarness.receipt(job, binding, "marker\n\ntask")).toBeNull();
    await expect(piHarness.deliveryReply(job, operation)).rejects.toThrow(/evidence changed/);
    save({ ...header, id: "different" }, input, output);
    await expect(piHarness.receipt(job, binding, "marker\n\ntask")).rejects.toThrow(/differs/);
    save(header, input, output);
    const herdr: SavedJob = {
      ...job,
      runtime: {
        backend: "herdr",
        enabled: true,
        configRoot: herdrConfigRoot(),
        session: "test",
        provider: "test",
        model: "model",
        tools: ["read"],
        startTimeoutMs: 1000,
      },
    };
    const original = process.env.HERDR_SOCKET_PATH;
    try {
      process.env.HERDR_SOCKET_PATH = "/fixture/herdr";
      await expect(legacyReceipt(herdr, binding, "marker\n\ntask")).rejects.toThrow(
        /outside a Herdr pane/,
      );
      await expect(herdrRuntime.receipt(herdr, binding, "marker\n\ntask")).rejects.toThrow(
        /outside a Herdr pane/,
      );
      await expect(herdrRuntime.delivery.readReply(herdr, operation)).rejects.toThrow(
        /outside a Herdr pane/,
      );
      expect(await piHarness.receipt(herdr, binding, "marker\n\ntask")).toEqual({
        input: "in",
        output: "out",
      });
    } finally {
      if (original === undefined) delete process.env.HERDR_SOCKET_PATH;
      else process.env.HERDR_SOCKET_PATH = original;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
