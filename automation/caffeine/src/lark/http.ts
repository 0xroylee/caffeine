import { Data, Effect } from "effect";

export class LarkHttpError extends Data.TaggedError("LarkHttpError")<{
  cause: unknown;
}> {}

export function larkRequest(
  request: (request: Request) => Promise<Response>,
  url: string,
  options: RequestInit,
  timeout: number,
) {
  return Effect.tryPromise({
    try: (signal) => request(new Request(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    })),
    catch: (cause) => new LarkHttpError({ cause }),
  });
}
