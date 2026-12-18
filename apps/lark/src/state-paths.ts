import { createHash } from "node:crypto";
import { join } from "node:path";

export function groupDirectory(state: string, app: string, chat: string) {
  const group = createHash("sha256")
    .update(JSON.stringify([app, chat]))
    .digest("hex");
  return join(state, group);
}
