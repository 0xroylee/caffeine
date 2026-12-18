import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Fiber } from "effect";
import { larkRequest } from "../../../plugins/lark/src/http.ts";

test("Lark requests preserve request data and reject redirects", async () => {
  let captured: Request | undefined;
  const fake = async (input: Request) => {
    captured = input;
    return new Response("{}", { status: 200 });
  };
  await Effect.runPromise(larkRequest(fake, "https://example.invalid/", {
    method: "POST",
    body: "body",
  }, 10000));
  assert.ok(captured);
  assert.equal(captured.redirect, "error");
  assert.equal(captured.method, "POST");
  assert.equal(await captured.text(), "body");
});

test("interrupting a Lark request aborts its signal", async () => {
  let requestSignal: AbortSignal | undefined;
  const fake = async (input: Request) => {
    requestSignal = input.signal;
    return new Promise<Response>((_resolve, reject) => {
      requestSignal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  };
  const fiber = Effect.runFork(larkRequest(fake, "https://example.invalid/", {}, 15000));
  await Effect.runPromise(Fiber.interrupt(fiber));
  assert.equal(requestSignal?.aborted, true);
});
