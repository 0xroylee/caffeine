/** Opt-in integration probe. Requires authenticated Claude and Codex in reserved Herdr panes. */
import { mkdtempSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { herdrConfigRoot } from "@caffeine/core/jobs/runtime";
import type { SavedJob } from "@caffeine/core/jobs/store";
import { createHerdrTurnHost } from "@caffeine/runtimes/turn-host";
import { createTurnRuntime } from "@caffeine/runtimes/turn-harness";

const [checkout, session, claudePane, codexPane] = process.argv.slice(2);
if (process.env.CAFFEINE_LIVE_NATIVE !== "1" || !checkout || !session || !claudePane || !codexPane || claudePane === codexPane)
  throw new Error("Set CAFFEINE_LIVE_NATIVE=1 and supply CHECKOUT HERDR_SESSION CLAUDE_PANE CODEX_PANE.");
const root = mkdtempSync(join(tmpdir(), "caffeine-native-live-"));
const runtime = createTurnRuntime(createHerdrTurnHost());
const identities: string[] = [];
for (const [harness, pane, model] of [
  ["claude", claudePane, "claude-haiku-5-5"], ["codex", codexPane, "gpt-6.2-sol"],
] as const) {
  const id = "j-" + randomUUID().replaceAll("-", "");
  const job: SavedJob = {
    id, checkout: realpathSync(checkout), pane,
    runtime: { backend: "herdr", enabled: true, configRoot: herdrConfigRoot(), session, provider: harness, model,
      tools: [], startTimeoutMs: 30_000, harness, effort: "low", fast: false,
      delivery: { id, role: "reviewer", run: root } },
    launch: "attempted", binding: null, observation: null, failure: null,
    socket: null, launchToken: randomUUID(), sessionFile: join(root, id + ".jsonl"),
  };
  await runtime.launch(job);
  const deadline = Date.now() + 30_000;
  let found = await runtime.find(job);
  while (!found && Date.now() < deadline) {
    await delay(250);
    found = await runtime.find(job);
  }
  if (!found?.session) throw new Error(`Missing ${harness} READY evidence. Artifacts: ${root}`);
  identities.push(found.session);
  console.log(JSON.stringify({ harness, model, effort: "low", ...found, artifacts: root }));
}
if (new Set(identities).size !== 2) throw new Error("The live probe reused a native session.");
