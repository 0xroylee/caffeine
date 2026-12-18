import { resolveRoutes } from "../routes/resolve.ts";

export function coordinatorModel(runLength: string): string {
  if (runLength === "short") return resolveRoutes()["coordinator-short"].route.model;
  if (runLength === "long") return resolveRoutes()["coordinator-long"].route.model;
  throw new Error("--run-length must be short or long.");
}
