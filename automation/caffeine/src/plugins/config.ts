import { isAbsolute } from "node:path";
import { createGithubPlugin, type Tracker } from "./github.ts";
import { createLinearPlugin } from "./linear.ts";
import type { PluginSettings, TicketTracker } from "./contracts.ts";

export function selectTicketTracker(
  kind: TicketTracker["kind"],
  repo: string,
  teamId: string | undefined,
  key: string | undefined,
  github: Tracker,
): TicketTracker {
  const plugin = kind === "linear"
    ? createLinearPlugin({ teamId: teamId ?? "", apiKey: key ?? "" })
    : createGithubPlugin(repo, github);
  return plugin.implementations.tracker;
}

export type ChatConfig = Omit<PluginSettings, "namespace"> & {
  channelId: string;
  tracker: TicketTracker["kind"];
  linearTeamId?: string;
  linearApiKeyEnv?: string;
};
export type SlackConfig = { stateDir: string; deliveryStateDir?: string; chats: ChatConfig[] };
const ids = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((x) => typeof x === "string" && !!x.trim()) &&
  new Set(value).size === value.length;
export function slackConfig(value: unknown): SlackConfig {
  const c = value as SlackConfig;
  if (
    !c ||
    typeof c !== "object" ||
    !isAbsolute(c.stateDir ?? "") ||
    (c.deliveryStateDir !== undefined && !isAbsolute(c.deliveryStateDir)) ||
    !Array.isArray(c.chats) ||
    !c.chats.length ||
    Object.keys(c).some((k) => !["stateDir", "deliveryStateDir", "chats"].includes(k))
  )
    throw new Error("Invalid Slack plugin configuration.");
  const channels = new Set<string>();
  for (const chat of c.chats) {
    if (
      !chat ||
      typeof chat !== "object" ||
      Object.keys(chat).some(
        (k) =>
          ![
            "channelId",
            "requester",
            "githubRepo",
            "tracker",
            "linearTeamId",
            "linearApiKeyEnv",
            "autoStartReady",
            "readyStates",
            "readyLabels",
          ].includes(k),
      ) ||
      !/^[A-Z0-9]+$/.test(chat.channelId) ||
      !/^[A-Z0-9]+$/.test(chat.requester) ||
      !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(chat.githubRepo) ||
      !["github", "linear"].includes(chat.tracker) ||
      (chat.autoStartReady !== undefined && typeof chat.autoStartReady !== "boolean") ||
      (chat.readyStates !== undefined && !ids(chat.readyStates)) ||
      (chat.readyLabels !== undefined && !ids(chat.readyLabels)) ||
      (chat.autoStartReady && !(chat.readyStates?.length || chat.readyLabels?.length)) ||
      (chat.tracker === "linear" &&
        (!chat.linearTeamId || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(chat.linearApiKeyEnv ?? ""))) ||
      channels.has(chat.channelId)
    )
      throw new Error("Invalid or duplicate Slack chat settings.");
    channels.add(chat.channelId);
  }
  return c;
}
