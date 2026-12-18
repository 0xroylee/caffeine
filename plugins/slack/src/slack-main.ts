import { setting } from "@caffeine/core/shared/environment";
import { readFileSync } from "node:fs";
import { openSlack } from "./slack.ts";
import { slackConfig } from "@caffeine/messaging/config";

async function main() {
  const configFile = setting("SLACK_CONFIG");
  if (process.argv.slice(2).join(" ") !== "listen" || !configFile)
    throw new Error("Usage: caffeine plugin slack listen (set CAFFEINE_SLACK_CONFIG)");
  const config = slackConfig(JSON.parse(readFileSync(configFile, "utf8")));
  const bridge = openSlack(config, {
    appToken: process.env.SLACK_APP_TOKEN ?? "",
    botToken: process.env.SLACK_BOT_TOKEN ?? "",
  });
  try {
    await bridge.listen();
    console.log("Listening for Slack messages.");
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } finally {
    await bridge.close();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
