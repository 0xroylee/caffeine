import { existsSync } from "node:fs";

// Resolve only the bundled plugin beside this CLI, never a path from the caller.
export async function larkViews(): Promise<typeof import("../lark/views.ts")> {
  const path = import.meta.url.endsWith(".ts") ? "../lark/views.ts" : "../lark/views.mjs";
  const entry = new URL(path, import.meta.url);
  if (!existsSync(entry))
    throw new Error(
      "The optional Lark plugin is unavailable. Install the full runtime to read a group scope.",
    );
  return import(entry.href);
}
