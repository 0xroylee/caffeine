import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Chat, type Message, type Thread } from "chat";
import { createMemoryState } from "@chat-adapter/state-memory";
import { createSlackAdapter, type SlackAdapterConfig } from "@chat-adapter/slack";
import { githubTracker, type Tracker } from "@caffeine/messaging/github";
import { createDeliveryBackend } from "@caffeine/messaging/host-delivery";
import { createPluginFlow } from "@caffeine/messaging/flow";
import { durableTransport } from "@caffeine/messaging/outbound";
import { selectTicketTracker, slackConfig, type SlackConfig } from "@caffeine/messaging/config";
import type { DeliveryBackend, TicketTracker } from "@caffeine/messaging/contracts";

export function openSlack(
  input: SlackConfig,
  tokens: { appToken: string; botToken: string; botUserId?: string },
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: {
    github?: (repo: string) => Tracker;
    ticket?: (...args: Parameters<typeof selectTicketTracker>) => TicketTracker | undefined;
    backend?: (repo: string, stateDir: string) => DeliveryBackend;
    post?: (root: string, text: string) => Promise<{ id: string; timestamp: number }>;
    edit?: (root: string, messageId: string, text: string) => Promise<string | null>;
    webClientAdapter?: NonNullable<SlackAdapterConfig["webClientOptions"]>["adapter"];
    now?: () => number;
  } = {},
) {
  const config = slackConfig(input);
  if (!tokens.appToken || !tokens.botToken)
    throw new Error("Slack Socket Mode requires app and bot tokens.");
  const adapter = createSlackAdapter({
    mode: "socket",
    appToken: tokens.appToken,
    botToken: tokens.botToken,
    webClientOptions: {
      retryConfig: { retries: 0 },
      rejectRateLimitedCalls: true,
      ...(dependencies.webClientAdapter ? { adapter: dependencies.webClientAdapter } : {}),
    },
    ...(tokens.botUserId ? { botUserId: tokens.botUserId } : {}),
  });
  const chat = new Chat({
    userName: "Caffeine",
    adapters: { slack: adapter },
    state: createMemoryState(),
    concurrency: "concurrent",
    logger: "error",
  });
  const flows = new Map<
    string,
    {
      flow: ReturnType<typeof createPluginFlow>;
      transport: ReturnType<typeof durableTransport>;
      db: DatabaseSync;
      requester: string;
    }
  >();
  try {
    for (const channel of config.chats) {
      const dir = join(
        config.stateDir,
        createHash("sha256")
          .update("slack:" + channel.channelId)
          .digest("hex"),
      );
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = lstatSync(dir),
        path = join(dir, "plugin.sqlite");
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        stat.mode & 0o077 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid())
      )
        throw new Error("Slack chat state must be private and owned by the operator.");
      let file;
      try {
        file = lstatSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (
        file &&
        (!file.isFile() ||
          file.isSymbolicLink() ||
          file.mode & 0o077 ||
          (typeof process.getuid === "function" && file.uid !== process.getuid()))
      )
        throw new Error("Slack state file must be private and owned by the operator.");
      const db = new DatabaseSync(path);
      chmodSync(path, 0o600);
      db.exec("PRAGMA busy_timeout=5000");
      try {
        const github =
          dependencies.github?.(channel.githubRepo) ?? githubTracker(channel.githubRepo);
        const ticketArgs: Parameters<typeof selectTicketTracker> = [
          channel.tracker,
          channel.githubRepo,
          channel.linearTeamId,
          channel.tracker === "linear" && channel.linearApiKeyEnv
            ? environment[channel.linearApiKeyEnv]
            : undefined,
          github,
        ];
        const tracker = dependencies.ticket?.(...ticketArgs) ?? selectTicketTracker(...ticketArgs);
        const plugin = createSlackPlugin(
          db,
          dependencies.post ??
            (async (root, text) => {
              const result = await chat.thread(root).post(text);
              return { id: result.id, timestamp: result.metadata.dateSent.getTime() };
            }),
          dependencies.now,
          dependencies.edit ??
            (dependencies.post
              ? undefined
              : async (root, id, text) => {
                  try {
                    const result = await adapter.editMessage(root, id, text);
                    return result.id;
                  } catch (error) {
                    const code = (error as { data?: { error?: string } })?.data?.error;
                    if (
                      code &&
                      [
                        "cant_update_message",
                        "message_not_found",
                        "edit_window_closed",
                        "missing_scope",
                      ].includes(code)
                    )
                      return null;
                    throw error;
                  }
                }),
        );
        const transport = plugin.implementations.messaging;
        const backend = config.deliveryStateDir
          ? (dependencies.backend?.(channel.githubRepo, config.deliveryStateDir) ??
              createDeliveryBackend({
                repo: channel.githubRepo,
                stateDir: config.deliveryStateDir,
              }))
          : undefined;
        const flow = createPluginFlow({
          db,
          settings: {
            requester: channel.requester,
            namespace: "slack:" + channel.channelId,
            githubRepo: channel.githubRepo,
            ...(channel.autoStartReady === undefined
              ? {}
              : { autoStartReady: channel.autoStartReady }),
            ...(channel.readyStates ? { readyStates: channel.readyStates } : {}),
            ...(channel.readyLabels ? { readyLabels: channel.readyLabels } : {}),
          },
          tracker,
          github,
          transport,
          receipt: transport.receipt,
          ...(config.deliveryStateDir && backend
            ? { stateDir: config.deliveryStateDir, backend }
            : {}),
        });
        flows.set(channel.channelId, { flow, transport, db, requester: channel.requester });
      } catch (error) {
        db.close();
        throw error;
      }
    }
  } catch (error) {
    for (const item of flows.values()) item.db.close();
    throw error;
  }
  const handle = async (thread: Thread, message: Message) => {
    const decoded = adapter.decodeThreadId(thread.id),
      item = flows.get(decoded.channel);
    if (
      !item ||
      message.author.isMe ||
      message.author.isBot !== false ||
      message.author.isSystem ||
      message.author.userId !== item.requester ||
      message.metadata.edited ||
      !message.text.trim()
    )
      return;
    const timestamp = message.metadata.dateSent.getTime();
    const parent = message.replyTo?.id === decoded.threadTs ? thread.id : message.replyTo?.id;
    const raw = message.raw as { text?: unknown };
    const text = typeof raw?.text === "string" ? raw.text : message.text;
    if (message.isMention && !adapter.botUserId) return;
    const content = adapter.botUserId
      ? text.split(`<@${adapter.botUserId}>`).join("").trim()
      : text.trim();
    await item.flow.handle({
      root: thread.id,
      id: message.id,
      user: message.author.userId,
      text: content,
      timestamp,
      mention: message.isMention === true,
      ...(parent ? { parent } : {}),
    });
  };
  chat.onNewMention(handle);
  chat.onSubscribedMessage(handle);
  chat.onNewMessage(handle);
  let tick: ReturnType<typeof setInterval> | undefined, running: Promise<void> | undefined;
  const reconcile = () =>
    (running ??= (async () => {
      for (const item of flows.values()) {
        try {
          await item.transport.retryDue(item.flow.retryOutbound);
          await item.flow.reconcile();
        } catch (error) {
          console.error("Slack chat reconciliation failed:", (error as Error).message);
        }
      }
    })().finally(() => {
      running = undefined;
    }));
  return {
    chat,
    handle,
    reconcile,
    async listen() {
      await chat.initialize();
      await reconcile();
      tick = setInterval(() => {
        void reconcile().catch((error) =>
          console.error("Slack reconciliation failed:", error.message),
        );
      }, 5000);
      tick.unref();
    },
    async close() {
      if (tick) clearInterval(tick);
      try {
        await running;
        await chat.shutdown();
      } finally {
        for (const item of flows.values()) {
          await item.flow.close();
          item.db.close();
        }
      }
    },
  };
}

export const slackManifest = {
  id: "slack",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["messaging"],
} as const satisfies PluginManifest;

export function createSlackPlugin(...args: Parameters<typeof durableTransport>) {
  return {
    manifest: slackManifest,
    implementations: { messaging: durableTransport(...args) },
  } satisfies Plugin<typeof slackManifest>;
}
