import { hostPath } from "../shared/paths.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveRoutes, roleIds, validateOverride } from "./resolve.ts";
import type { RouteLayer } from "./resolve.ts";
export class HostRoutesError extends Error {
  path: string;
  constructor(path: string, cause: unknown) {
    super(`Invalid host routes ${path}: ${(cause as Error).message}`);
    this.path = path;
  }
}
export function loadHostSnapshot(
  env: NodeJS.ProcessEnv = process.env,
): { path: string; sha256: string; roles: RouteLayer } | undefined {
  const path = hostPath(
    env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"),
    "routes.json",
  );
  try {
    const bytes = readFileSync(path);
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(contents);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Expected an object.");
    const v = value as Record<string, unknown>;
    if (
      v.schemaVersion !== 1 ||
      !v.roles ||
      typeof v.roles !== "object" ||
      Array.isArray(v.roles) ||
      Object.keys(v).some((k) => !["schemaVersion", "roles"].includes(k))
    )
      throw new Error("Expected schemaVersion 1 and roles.");
    for (const [id, route] of Object.entries(v.roles)) {
      if (id === "grill") throw new Error("grill is not a host setting.");
      if (!roleIds.includes(id as (typeof roleIds)[number])) throw new Error(`Unknown role ${id}.`);
      validateOverride(route, `roles.${id}`, true, true);
    }
    resolveRoutes({ host: v.roles as RouteLayer });
    return {
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      roles: v.roles as RouteLayer,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new HostRoutesError(path, error);
  }
}

export function loadHostRoutes(env: NodeJS.ProcessEnv = process.env): RouteLayer | undefined {
  return loadHostSnapshot(env)?.roles;
}
