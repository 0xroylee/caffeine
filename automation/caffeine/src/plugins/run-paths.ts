import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const runsRoot = () => join(homedir(), ".local", "state", "paseo-plan-build-review");
export function runDirName(repo: string, issue: string, attempt: string) {
  const suffix = [...repo.toLowerCase().split("/"), issue, attempt.slice(0, 8)].join("-");
  const legacy = "coffee-bean-" + suffix;
  return existsSync(join(runsRoot(), legacy)) ? legacy : "caffeine-" + suffix;
}
