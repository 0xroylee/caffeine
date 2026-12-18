import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "../shared/paths.ts";

export function intakeSkillDir(): string {
  const nearby = fileURLToPath(new URL("../", import.meta.url));
  if (existsSync(join(nearby, "references/skill-policy.json"))) {
    return nearby;
  }
  return join(packageRoot(import.meta.url), "skills/intake-task");
}
