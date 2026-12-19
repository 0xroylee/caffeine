import { filePublicationManifest, filePublisher } from "@caffeine/publication/file-publication";
import { githubPublisher } from "@caffeine/publication/github-publication";
import { expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { githubPublicationManifest } from "@caffeine/publication/open-reviewed-pr";
import { createLarkPlugin } from "@caffeine/lark/bridge";
import { failure } from "@caffeine/publication/types";
import { createGithubPlugin, githubFailure } from "@caffeine/messaging/github";
import { createLinearPlugin } from "@caffeine/messaging/linear";
import { createSlackPlugin } from "@caffeine/slack/slack";
import { readProgress } from "@caffeine/reporting/board-view";
import { reportingPlugin } from "@caffeine/reporting/plugin";
import { readReportSamples } from "@caffeine/reporting/report";
import { herdrPlugin, herdrRuntime } from "@caffeine/runtimes/herdr-runtime";
import { orcaPlugin, orcaRuntime } from "@caffeine/runtimes/orca-runtime";
import { paseoPlugin, paseoRuntime } from "@caffeine/runtimes/paseo-runtime";

test("first-party plugin declarations match their production bindings", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const larkSend = async () => ({ state: "sent" });
    const lark = createLarkPlugin(larkSend);
    const slack = createSlackPlugin(db, async () => ({ id: "sent", timestamp: 5 }));
    const github = createGithubPlugin("acme/app");
    const linear = createLinearPlugin({ teamId: "team", apiKey: "fixture-token" });
    const plugins = [paseoPlugin, herdrPlugin, orcaPlugin, lark, slack, github, linear, reportingPlugin];
    const manifests = [...plugins.map((plugin) => plugin.manifest), githubPublicationManifest, filePublicationManifest];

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


test("both publication plugins implement publish and verify", () => {
  const state = { stateDir: "/unused", reviewStateDir: "/unused" };
  const content = { title: "Fixture", body: "Fixture body" };
  for (const adapter of [githubPublisher(state, content), filePublisher(state, content)]) {
    expect(typeof adapter.implementations.publication.publish).toBe("function");
    expect(typeof adapter.implementations.publication.verify).toBe("function");
  }
});

for (const convert of [githubFailure, failure]) {
  test(`${convert.name} preserves unknown causes without throwing a secondary error`, () => {
    for (const cause of [null, undefined, new Error("known"), { message: "known" }, "known"]) {
      const error = convert(cause);
      expect(error._tag).toBe(convert === githubFailure ? "GithubError" : "PublicationError");
      expect(error.cause).toBe(cause);
      expect(error.message).toBe(cause == null ? "Unknown error" : "known");
    }
  });
}
