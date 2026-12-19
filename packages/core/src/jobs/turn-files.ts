import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Refused } from "./runtime.ts";

export function turnId(prompt: string) {
  return createHash("sha256").update(prompt).digest("hex");
}

export function turnFiles(job: { id: string; sessionFile: string | null }, id: string) {
  if (!job.sessionFile || !/^[a-z0-9-]+$/.test(id)) throw new Refused("Missing native turn identity.");
  const dir = join(dirname(job.sessionFile), job.id + "-turns", id);
  return { dir, intent: join(dir, "intent.json"), started: join(dir, "started"),
    aborted: join(dir, "aborted-before-spawn"), output: join(dir, "output"),
    errors: join(dir, "stderr"), exit: join(dir, "exit") };
}

export const abortedBeforeSpawn = "aborted-before-spawn\n";

export function turnAborted(files: ReturnType<typeof turnFiles>) {
  if (!existsSync(files.intent) || existsSync(files.started) || existsSync(files.exit)) return false;
  try { return readFileSync(files.aborted, "utf8") === abortedBeforeSpawn; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
