import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Data, Effect } from "effect";

type Receipt = { runId: string; sha256: string; messageId: string };
type ActivityItem = {
  type?: string;
  text?: string;
  messageId?: string;
  name?: string;
  status?: string;
  error?: unknown;
  callId?: string;
  agentMessage?: { event?: string; text?: string };
};
export type Activity = {
  agentId?: string;
  items?: ActivityItem[];
};

// Paseo records sends from another agent as completed calls on the receiving agent.
export function assignmentMessage(item: ActivityItem) {
  if (item?.type === "user_message") return item;
  if (
    item?.type === "tool_call" &&
    item.name === "agent_message" &&
    item.status === "completed" &&
    item.error === null &&
    item.agentMessage?.event === "message"
  ) {
    return { text: item.agentMessage.text, messageId: item.callId };
  }
}

export interface InitialDeliveryOptions {
  mode: "send" | "resume" | "check";
  runId: string;
  token: string;
  title: string;
  prefix: string;
  hostArgs: string[];
  waitMs: number;
  assignment?: string | undefined;
  read: (file: string) => Receipt | undefined;
  createOnce: (file: string, receipt: Receipt) => unknown;
  createTextOnce: (file: string, text: string) => boolean;
  paseo: (args: string[]) => Activity | Promise<Activity>;
  signal?: AbortSignal | undefined;
}
export class DeliveryError extends Data.TaggedError("DeliveryError")<{
  message: string;
  cause: unknown;
}> {}
export class DeliveryPending extends Data.TaggedError("DeliveryPending")<{ reason: string }> {}
export const deliveryError = (cause: unknown) =>
  new DeliveryError({ message: (cause as Error).message, cause });
type DeliveryOps = {
  read: (file: string) => Effect.Effect<Receipt | undefined, DeliveryError>;
  createOnce: (file: string, receipt: Receipt) => Effect.Effect<unknown, DeliveryError>;
  createTextOnce: (file: string, text: string) => Effect.Effect<boolean, DeliveryError>;
  send: (runId: string, packet: string) => Effect.Effect<unknown, DeliveryError>;
  activity: (runId: string) => Effect.Effect<Activity, DeliveryError>;
};
type DeliveryConfig = Pick<
  InitialDeliveryOptions,
  "mode" | "runId" | "token" | "title" | "prefix" | "waitMs" | "assignment"
>;

// The packet is the send claim. Its creator alone can send the assignment.
export function initialDeliveryProgram(config: DeliveryConfig, ops: DeliveryOps) {
  const { mode, runId, token, title, prefix, waitMs, assignment } = config;
  const base = { runId, title, token, action: "resume" };
  const body = Effect.gen(function* () {
    const packetFile = prefix + ".assignment.txt";
    const receiptFile = prefix + ".delivered.json";
    let header = "Caffeine initial assignment " + token;
    let footer = "End of Caffeine assignment " + token;
    let proposed: string | undefined;
    let owner = false;
    if (mode === "send") {
      const brief = yield* Effect.try({
        try: () => readFileSync(assignment!, "utf8"),
        catch: deliveryError,
      });
      if (!brief.trim())
        return yield* Effect.fail(deliveryError(new Error("Assignment is empty.")));
      proposed = header + "\n\n" + brief + "\n\n" + footer;
      owner = yield* ops.createTextOnce(packetFile, proposed);
    }
    const packetResult = yield* Effect.try({
      try: () => readFileSync(packetFile, "utf8"),
      catch: deliveryError,
    }).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );
    if (!packetResult.ok) {
      if ((packetResult.error.cause as NodeJS.ErrnoException).code !== "ENOENT")
        return yield* Effect.fail(packetResult.error);
      if (mode === "resume") return base;
      return yield* Effect.fail(new DeliveryPending({ reason: "no-recorded-assignment" }));
    }
    const packet = packetResult.value;
    if (!owner && packet.startsWith("Coffee Bean initial assignment ")) {
      const oldHeader = "Coffee Bean initial assignment " + token;
      const oldFooter = "End of Coffee Bean assignment " + token;
      if (proposed !== undefined) proposed = oldHeader + proposed.slice(header.length, -footer.length) + oldFooter;
      header = oldHeader;
      footer = oldFooter;
    }
    if (
      (proposed !== undefined && packet !== proposed) ||
      !packet.startsWith(header + "\n\n") ||
      !packet.endsWith("\n\n" + footer)
    ) {
      return yield* Effect.fail(
        deliveryError(new Error("Assignment differs from the pinned packet.")),
      );
    }
    const sha256 = createHash("sha256").update(packet).digest("hex");
    const confirmed = (receipt: Receipt) => {
      if (
        receipt.runId !== runId ||
        receipt.sha256 !== sha256 ||
        typeof receipt.messageId !== "string" ||
        !receipt.messageId.trim()
      ) {
        throw new Error("Saved delivery evidence does not match this run and packet.");
      }
      return { ...base, delivery: "received", messageId: receipt.messageId, sha256 };
    };
    const saved = yield* ops.read(receiptFile);
    if (saved !== undefined)
      return yield* Effect.try({ try: () => confirmed(saved), catch: deliveryError });
    if (owner) {
      // An uncertain enqueue is reconciled from activity below.
      yield* ops
        .send(runId, packetFile)
        .pipe(Effect.catch(() => Effect.void));
    }
    const deadline = Date.now() + waitMs;
    do {
      const log = yield* ops
        .activity(runId)
        .pipe(
          Effect.catch(() => Effect.fail(new DeliveryPending({ reason: "activity-unavailable" }))),
        );
      if (log?.agentId !== runId || !Array.isArray(log.items))
        return yield* Effect.fail(new DeliveryPending({ reason: "unverified-activity" }));
      const matches = log.items.map(assignmentMessage).filter(
        (message) => typeof message?.text === "string" && message.text.startsWith(header + "\n"),
      );
      if (matches.length > 1)
        return yield* Effect.fail(new DeliveryPending({ reason: "ambiguous-activity" }));
      if (matches.length === 1) {
        const { text, messageId } = matches[0]!;
        if (text !== packet || typeof messageId !== "string" || !messageId.trim())
          return yield* Effect.fail(new DeliveryPending({ reason: "unverified-message" }));
        const receipt = { runId, sha256, messageId };
        yield* ops.createOnce(receiptFile, receipt);
        const stored = yield* ops.read(receiptFile);
        const result = yield* Effect.try({ try: () => confirmed(stored!), catch: deliveryError });
        if (result.messageId !== messageId)
          return yield* Effect.fail(deliveryError(new Error("Conflicting delivery message IDs.")));
        return result;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      yield* Effect.sleep(Math.min(500, remaining));
    } while (true);
    return yield* Effect.fail(new DeliveryPending({ reason: "message-not-observed" }));
  });
  return body.pipe(
    Effect.catchTag("DeliveryPending", (error) =>
      Effect.succeed({ ...base, delivery: "pending", reason: error.reason }),
    ),
  );
}

export async function initialDelivery(options: InitialDeliveryOptions) {
  const attempt = <A>(f: () => A) => Effect.try({ try: f, catch: deliveryError });
  const paseo = (args: string[]) =>
    Effect.tryPromise({ try: async () => options.paseo(args), catch: deliveryError });
  const program = initialDeliveryProgram(options, {
    read: (file) => attempt(() => options.read(file)),
    createOnce: (file, receipt) => attempt(() => options.createOnce(file, receipt)),
    createTextOnce: (file, text) => attempt(() => options.createTextOnce(file, text)),
    send: (runId, packet) => paseo([
      "send", runId, "--behavior", "queue", "--prompt-file", packet, "--no-wait", "--json", ...options.hostArgs,
    ]),
    activity: (runId) => paseo(["logs", runId, "--tail", "100", "--json", ...options.hostArgs]),
  });
  const result = await Effect.runPromise(
    program.pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    ),
    { signal: options.signal },
  );
  if (!result.ok) throw result.error.cause;
  return result.value;
}
