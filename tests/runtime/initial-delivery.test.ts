import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialDelivery } from "../../packages/core/src/intake-task/initial-delivery.ts";

test("legacy async delivery adapter accepts synchronous injected dependencies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-delivery-adapter-"));
  try {
    const assignment = join(dir, "brief");
    const prefix = join(dir, "handoff");
    writeFileSync(assignment, "fixture assignment");
    let saved: { runId: string; sha256: string; messageId: string } | undefined;
    const calls: string[] = [];
    const result = await initialDelivery({
      mode: "send", runId: "run", token: "token", title: "title", prefix,
      hostArgs: [], waitMs: 0, assignment,
      read: () => saved,
      createOnce: (_file, receipt) => { saved = receipt; },
      createTextOnce: (file, text) => { writeFileSync(file, text); return true; },
      paseo: args => {
        calls.push(args[0]!);
        return { agentId: "run", items: [{ type: "user_message", messageId: "message",
          text: readFileSync(prefix + ".assignment.txt", "utf8") }] };
      },
    });
    expect("delivery" in result && result.delivery).toBe("received");
    expect("messageId" in result && result.messageId).toBe("message");
    expect(calls).toEqual(["send", "logs"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
