import { readFileSync } from "node:fs";
import { openSlack } from "./slack.ts";
import { slackConfig } from "../plugins/config.ts";

async function main() {
  if (process.argv.slice(2).join(" ") !== "listen" || !process.env.COFFEE_SLACK_CONFIG)
    throw new Error("Usage: bean plugin slack listen (set COFFEE_SLACK_CONFIG)");
  const config = slackConfig(JSON.parse(readFileSync(process.env.COFFEE_SLACK_CONFIG, "utf8")));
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
