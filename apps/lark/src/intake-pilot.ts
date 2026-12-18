import type { DatabaseSync } from "node:sqlite";

export type TokenUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type StartAttempt = () => (usage: TokenUsage) => void;

// Called once by the operator after the listener is connected. Reopening the
// pilot retains its original cutoff, cohort and receipts.
export function activatePilot(db: DatabaseSync, now = Date.now()) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS intake_pilot (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), started_at INTEGER NOT NULL,
        thread_cutoff INTEGER NOT NULL, grill_cutoff INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS intake_pilot_threads (
        root TEXT PRIMARY KEY, confirmed_at INTEGER,
        scope_corrected INTEGER CHECK(scope_corrected IN (0,1)),
        unnecessary_question INTEGER CHECK(unnecessary_question IN (0,1))
      );
      CREATE TABLE IF NOT EXISTS intake_pilot_calls (
        id INTEGER PRIMARY KEY, root TEXT NOT NULL, turn_id TEXT NOT NULL,
        input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER
      );
      CREATE TRIGGER IF NOT EXISTS intake_pilot_board_confirm AFTER INSERT ON grill_board_confirmations
      WHEN NEW.turn_id IS NOT NULL BEGIN
        UPDATE intake_pilot_threads SET confirmed_at=unixepoch('subsec')*1000
          WHERE root=NEW.root AND confirmed_at IS NULL;
      END;
      CREATE TRIGGER IF NOT EXISTS intake_pilot_github_confirm AFTER UPDATE OF confirmed ON github_intake
      WHEN NEW.confirmed=1 AND OLD.confirmed=0 BEGIN
        UPDATE intake_pilot_threads SET confirmed_at=unixepoch('subsec')*1000
          WHERE root=NEW.root AND confirmed_at IS NULL;
      END;`);
    db.prepare(`INSERT OR IGNORE INTO intake_pilot SELECT 1, ?,
      coalesce((SELECT max(rowid) FROM threads),0), coalesce((SELECT max(rowid) FROM grill_threads),0)`).run(
      now,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function pilotAttempts(
  db: DatabaseSync,
  root: string,
  turnId: string,
): StartAttempt | undefined {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='intake_pilot_threads'")
      .get()
  )
    return;
  db.prepare(`INSERT OR IGNORE INTO intake_pilot_threads(root)
    SELECT g.root FROM grill_threads g JOIN threads t ON t.root=g.root
      JOIN grill_turns v ON v.root=g.root AND v.id=? CROSS JOIN intake_pilot p
    WHERE g.root=? AND v.stamp>=p.started_at
      AND t.rowid>p.thread_cutoff AND g.rowid>p.grill_cutoff
      AND (SELECT count(*) FROM intake_pilot_threads)<20
      AND NOT EXISTS (SELECT 1 FROM grill_turns older WHERE older.root=g.root AND older.rowid<v.rowid)`).run(
    turnId,
    root,
  );
  if (
    !db
      .prepare("SELECT 1 FROM intake_pilot_threads WHERE root=? AND confirmed_at IS NULL")
      .get(root)
  )
    return;
  return () => {
    // Record the launch first. An interruption or absent usage stays unknown.
    const { lastInsertRowid } = db
      .prepare("INSERT INTO intake_pilot_calls(root,turn_id) VALUES(?,?)")
      .run(root, turnId);
    return (usage) => {
      db.prepare(
        "UPDATE intake_pilot_calls SET input=?,output=?,cache_read=?,cache_write=? WHERE id=?",
      ).run(usage.input, usage.output, usage.cacheRead, usage.cacheWrite, lastInsertRowid);
    };
  };
}
