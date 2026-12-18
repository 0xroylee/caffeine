import { expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { githubPublicationManifest } from "../../packages/publication/src/open-reviewed-pr.ts";
import { createLarkPlugin } from "../../plugins/lark/src/bridge.ts";
import { createGithubPlugin } from "../../packages/messaging/src/github.ts";
import { createLinearPlugin } from "../../packages/messaging/src/linear.ts";
import { createSlackPlugin } from "../../plugins/slack/src/slack.ts";
import { readProgress } from "../../packages/reporting/src/board-view.ts";
import { reportingPlugin } from "../../packages/reporting/src/plugin.ts";
import { readReportSamples } from "../../packages/reporting/src/report.ts";
import { herdrPlugin, herdrRuntime } from "../../packages/runtimes/src/herdr-runtime.ts";
import { orcaPlugin, orcaRuntime } from "../../packages/runtimes/src/orca-runtime.ts";
import { paseoPlugin, paseoRuntime } from "../../packages/runtimes/src/paseo-runtime.ts";

test("first-party plugin declarations match their production bindings", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const larkSend = async () => ({ state: "sent" });
    const lark = createLarkPlugin(larkSend);
    const slack = createSlackPlugin(db, async () => ({ id: "sent", timestamp: 5 }));
    const github = createGithubPlugin("acme/app");
    const linear = createLinearPlugin({ teamId: "team", apiKey: "fixture-token" });
    const plugins = [paseoPlugin, herdrPlugin, orcaPlugin, lark, slack, github, linear, reportingPlugin];
    const manifests = [...plugins.map((plugin) => plugin.manifest), githubPublicationManifest];

    expect(new Set(manifests.map(({ id }) => id)).size).toBe(manifests.length);
    for (const manifest of manifests) expect(manifest.apiVersion).toBe(1);
    for (const plugin of plugins)
      expect(Object.keys(plugin.implementations)).toEqual([...plugin.manifest.capabilities]);
    // The guarded publication binding is exercised through open-reviewed-pr.test.ts.
    expect(githubPublicationManifest.capabilities).toEqual(["publication"]);

    expect(paseoPlugin.implementations.runtime).toBe(paseoRuntime);
    expect(herdrPlugin.implementations.runtime).toBe(herdrRuntime);
    expect(orcaPlugin.implementations.runtime).toBe(orcaRuntime);
    expect(reportingPlugin.implementations.reporting.readProgress).toBe(readProgress);
    expect(reportingPlugin.implementations.reporting.readSamples).toBe(readReportSamples);
    expect(lark.implementations.messaging.send).toBe(larkSend);
    const transport = slack.implementations.messaging;
    expect((await transport.send("thread", "event", "reply")).state).toBe("sent");
    expect(transport.receipt("thread", "event")).toBe("sent");
  } finally {
    db.close();
  }
});
