import { setting } from "@caffeine/core/shared/environment";
import { isAbsolute } from "node:path";
import { createSpoolChannelFactory, SpoolUsageError } from "./spool-channel.ts";
import { Cause, Data, Effect, Exit } from "effect";
import { productClient } from "./product-action.ts";
import { openBridge } from "./bridge.ts";
import { githubTracker } from "@caffeine/messaging/github";
import { createGrill } from "./grill-model.ts";
import { selectTicketTracker } from "@caffeine/messaging/config";

class CliError extends Data.TaggedError("CliError")<{ message: string; usage: boolean }> {}

const failure = (error: unknown) => new CliError({
  message: error instanceof Error ? error.message : String(error),
  usage: error instanceof SpoolUsageError,
});
const [command, ...args] = process.argv.slice(2);
const arities: Record<string, number> = {
  listen: 0,
  list: 0,
  reply: 3,
  status: 1,
  deliver: 1,
  reconcile: 0,
};
const source = setting("LARK_SOURCE");
const spoolDir = source?.startsWith("spool:") ? source.slice(6) : undefined;
const invalidSource = source !== undefined && source !== "websocket" && !(spoolDir && isAbsolute(spoolDir));
const spool = command === "listen" && spoolDir && !invalidSource ? createSpoolChannelFactory({ dir: spoolDir }) : undefined;
const trackerKind = setting("LARK_TRACKER") ?? "github";
const sharedPlugin = trackerKind === "linear" || setting("LARK_READY_APPROVED") === "1";
const usage = 'Usage: node cli.mjs listen | list | reply ROOT_MESSAGE_ID EVENT_KEY "status text"' +
  ' | status ROOT_MESSAGE_ID | deliver ROOT_MESSAGE_ID | reconcile';

if (invalidSource || (trackerKind !== "github" && trackerKind !== "linear") || !command || !(command in arities) || args.length !== arities[command]) {
  console.error(usage);
  process.exit(2);
} else {
  const program = Effect.gen(function* () {
    const bridge = yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const repo = setting("GITHUB_REPO");
          const products = setting("LARK_PRODUCTS");
          const grillConfig = setting("LARK_GRILL_CONFIG");
          const github = repo ? githubTracker(repo) : undefined;
          if (sharedPlugin && !github) throw new Error("A GitHub delivery tracker is required.");
          return openBridge({
            products: !sharedPlugin && command === "listen" && setting("LARK_INTAKE_CARDS") === "1" && products
              ? productClient(products, process.env.LARK_APP_ID!, setting("LARK_CHAT_ID")!) : undefined,
            appId: process.env.LARK_APP_ID,
            appSecret: process.env.LARK_APP_SECRET,
            chatId: setting("LARK_CHAT_ID"),
            stateDir: setting("LARK_STATE"),
            channelFactory: spool,
            onDisposition: spool?.ack,
            tracker: github,
            githubRequester: setting("GITHUB_REQUESTER"),
            plugin: sharedPlugin && github ? {
              settings: {
                requester: setting("GITHUB_REQUESTER") ?? "",
                namespace: `lark:${process.env.LARK_APP_ID}:${setting("LARK_CHAT_ID")}`,
                githubRepo: github.repo,
                autoStartReady: setting("LARK_READY_APPROVED") === "1",
                readyStates: (setting("LARK_READY_STATES") ?? "").split(",").map(s => s.trim()).filter(Boolean),
                readyLabels: (setting("LARK_READY_LABELS") ?? "").split(",").map(s => s.trim()).filter(Boolean),
              },
              tracker: selectTicketTracker(
                trackerKind,
                github.repo,
                setting("LINEAR_TEAM_ID"),
                trackerKind === "linear" ? process.env.LINEAR_API_KEY : undefined,
                github,
              ),
            } : undefined,
            deliveryStateDir: setting("DELIVERY_STATE"),
            deliveryBase: setting("GITHUB_BASE"),
            reportsEnabled: setting("LARK_REPORTS") === "1",
            cards: !sharedPlugin && command === "listen" && setting("LARK_INTAKE_CARDS") === "1",
            grill: !sharedPlugin && command === "listen" && grillConfig
              ? createGrill(grillConfig, undefined, {
                  cards: setting("LARK_INTAKE_CARDS") === "1",
                  products: Boolean(products),
                  githubRepo: setting("GITHUB_REPO"),
                })
              : undefined,
          });
        },
        catch: failure,
      }),
      (value) => Effect.promise(() => value.close()),
    );
    if (spool) spool.bind({ click: bridge.clickCard, lookup: bridge.lookup, readsWithoutRoot: bridge.readsWithoutRoot, discardClaim: bridge.discardClaim, claim: bridge.claimDisposition, wait: bridge.waitDisposition, read: bridge.readDisposition, record: bridge.recordDisposition });
    if (command === "listen") {
      yield* Effect.acquireRelease(
        Effect.tryPromise({ try: () => bridge.chat.initialize(), catch: failure }),
        () => Effect.promise(() => bridge.chat.shutdown()),
      );
      bridge.startReconciliation();
      console.log(spool ? `Listening for mentions (spool: ${spoolDir})…` : "Listening for mentions in the configured Lark group.");
      yield* Effect.callback<void>((resume) => {
        const stop = () => resume(Effect.interrupt);
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
        return Effect.sync(() => {
          process.off("SIGTERM", stop);
          process.off("SIGINT", stop);
        });
      });
    } else if (command === "status") {
      console.log(JSON.stringify({
        url: bridge.issueUrl(args[0]!),
        delivery: bridge.deliveryStatus(args[0]!),
      }));
    } else if (command === "deliver") {
      yield* Effect.try({ try: () => bridge.startDelivery(args[0]!), catch: failure });
      yield* Effect.tryPromise({ try: () => bridge.reconcile(), catch: failure });
      console.log(JSON.stringify(bridge.deliveryStatus(args[0]!)));
    } else if (command === "reconcile") {
      yield* Effect.tryPromise({ try: () => bridge.reconcile(), catch: failure });
    } else if (command === "reply") {
      const result = yield* Effect.tryPromise({
        try: () => bridge.status(args[0]!, args[1]!, args[2]!),
        catch: failure,
      });
      console.log(JSON.stringify(result));
      if (result.state === "pending") process.exitCode = 2;
    } else {
      console.log(JSON.stringify(bridge.list(), null, 2));
    }
  });
  const exit = await Effect.runPromiseExit(Effect.scoped(program).pipe(
    Effect.match({
      onFailure: (error) => ({ ok: false as const, error }),
      onSuccess: () => ({ ok: true as const }),
    }),
  ));
  if (Exit.isFailure(exit)) {
    if (!Cause.hasInterruptsOnly(exit.cause)) {
      await Effect.runPromise(Effect.failCause(exit.cause));
    }
  } else if (!exit.value.ok) {
    if (exit.value.error.usage) { console.error(exit.value.error.message); process.exitCode = 2; }
    else throw new Error(exit.value.error.message);
  }
}
