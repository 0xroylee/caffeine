import { existsSync, readFileSync } from "node:fs";

export interface LarkViews {
  managedJobs(scope: string): {
    id: string;
    owner: string;
    target: string | null;
    status: string;
    actions: string[];
    issue: string | null;
  }[];
}

// Resolve only the bundled plugin beside this CLI, never a path from the caller.
export async function larkViews(): Promise<LarkViews> {
  const path = import.meta.url.endsWith(".ts") ? "../../../../plugins/lark/src/views.ts" : "../lark/views.mjs";
  const entry = new URL(path, import.meta.url);
  const manifest = new URL("../../.node-runtime", import.meta.url);
  if (
    !existsSync(entry) ||
    (path.endsWith(".mjs") &&
      (!existsSync(manifest) ||
        !readFileSync(manifest, "utf8").split("\n").includes("runtime/lark/views.mjs")))
  )
    throw new Error(
      "The optional Lark plugin is unavailable. Install the full runtime to read a group scope.",
    );
  return import(entry.href);
}
