import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function packageRoot(url: string): string {
  let dir = dirname(fileURLToPath(url));
  for (;;) {
    try {
      if (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name === "caffeine")
        return dir;
    } catch {
      /* Continue upwards. */
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`caffeine package root not found from ${url}`);
    dir = parent;
  }
}

// Keep existing stores in place. A new install writes only Caffeine paths.
function present(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    // Let the caller report a blocked parent when it opens the requested file.
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}

export function hostPath(parent: string, entry: string) {
  const current = join(parent, "caffeine", entry);
  const previous = join(parent, "coffee-bean", entry);
  return !present(current) && present(previous) ? previous : current;
}

export const settingsRoots = [".caffeine", ".coffee-bean"] as const;

export function projectSettingsRoot(repo: string) {
  const roots = settingsRoots.filter(name => present(join(repo, name)));
  if (roots.length > 1) throw new Error("Keep project settings in one directory, .caffeine or .coffee-bean.");
  return roots[0] ?? settingsRoots[0];
}
