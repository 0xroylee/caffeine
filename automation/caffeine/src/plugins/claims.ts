import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// One confirmed issue can own only one plugin delivery across all local chats.
export function openDeliveryClaims(stateDir: string) {
  const dir = join(stateDir, "plugin-claims");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.mode & 0o077 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  )
    throw new Error("Plugin delivery claims must be private and owned by the operator.");
  const path = join(dir, "claims.sqlite");
  let file;
  try {
    file = lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (
    file &&
    (!file.isFile() ||
      file.isSymbolicLink() ||
      file.mode & 0o077 ||
      (typeof process.getuid === "function" && file.uid !== process.getuid()))
  )
    throw new Error("Plugin delivery claims file must be private and owned by the operator.");
  const db = new DatabaseSync(path, { timeout: 5000 });
  chmodSync(path, 0o600);
  db.exec(
    "CREATE TABLE IF NOT EXISTS claims(issue TEXT PRIMARY KEY COLLATE NOCASE, owner TEXT NOT NULL)",
  );
  return {
    claim(issue: string, owner: string) {
      db.prepare("INSERT OR IGNORE INTO claims(issue,owner) VALUES(?,?)").run(issue, owner);
      const saved = db
        .prepare("SELECT owner FROM claims WHERE issue=? COLLATE NOCASE")
        .get(issue) as { owner: string } | undefined;
      return saved?.owner === owner;
    },
    close() {
      db.close();
    },
  };
}
