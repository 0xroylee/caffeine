import { homedir } from "node:os";
import { join } from "node:path";

export const runsRoot = () => join(homedir(), ".local", "state", "paseo-plan-build-review");
export function runDirName(repo: string, issue: string, attempt: string) {
  return ["coffee-bean", ...repo.toLowerCase().split("/"), issue, attempt.slice(0, 8)].join("-");
}
