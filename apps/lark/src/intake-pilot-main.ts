import { setting } from "@caffeine/core/shared/environment";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { activatePilot } from "./intake-pilot.ts";
import { groupDirectory } from "./state-paths.ts";

const [action = "status", ...args] = process.argv.slice(2);
const state = setting("LARK_STATE"), app = process.env.LARK_APP_ID, chat = setting("LARK_CHAT_ID");
if (!state || !app || !chat) throw new Error("Load the listener's group settings.");
const path = join(groupDirectory(state, app, chat), "receipts.sqlite");
if (!existsSync(path)) throw new Error("No listener database found for this group.");
const db = new DatabaseSync(path, { readOnly: action === "status" });
try {
  db.exec("PRAGMA busy_timeout=5000");
  if (action === "activate" && !args.length) activatePilot(db);
  else if (action === "review") {
    const [slot, corrected, unnecessary] = args;
    if (
      args.length !== 3 ||
      !/^(?:[1-9]|1\d|20)$/.test(slot ?? "") ||
      ![corrected, unnecessary].every((value) => value === "0" || value === "1")
    )
      throw new Error("Use review SLOT SCOPE_CORRECTED UNNECESSARY_QUESTION (0 or 1).");
    if (
      !db
        .prepare(
          "UPDATE intake_pilot_threads SET scope_corrected=?,unnecessary_question=? WHERE rowid=?",
        )
        .run(Number(corrected), Number(unnecessary), Number(slot)).changes
    )
      throw new Error("Unknown pilot slot.");
  } else if (action !== "status" || args.length) throw new Error("Use activate, status or review.");
  const cohort = db.prepare("SELECT started_at FROM intake_pilot").get();
  if (!cohort) throw new Error("The pilot has not been activated.");
  const rows = db
    .prepare(`SELECT t.rowid AS slot, t.confirmed_at, t.scope_corrected, t.unnecessary_question,
    count(c.id) AS calls, count(c.input) AS known, sum(c.input+c.cache_write) AS fresh_input,
    sum(c.output) AS output, sum(c.cache_read) AS cache_read
    FROM intake_pilot_threads t LEFT JOIN intake_pilot_calls c ON c.root=t.root GROUP BY t.rowid ORDER BY t.rowid`)
    .all();
  const confirmed = rows.filter((r) => r.confirmed_at !== null);
  const totals = confirmed
    .filter((r) => Number(r.calls) > 0 && r.calls === r.known)
    .map((r) => Number(r.fresh_input) + Number(r.output))
    .sort((a, b) => a - b);
  const mid = Math.floor(totals.length / 2);
  console.log(
    JSON.stringify(
      {
        startedAt: new Date(Number(cohort.started_at)).toISOString(),
        enrolled: rows.length,
        target: 20,
        confirmed: confirmed.length,
        confirmedWithCompleteUsage: totals.length,
        medianFreshTokensPerConfirmedBrief: totals.length
          ? (totals[mid]! + totals[Math.floor((totals.length - 1) / 2)]!) / 2
          : null,
        reviewed: rows.filter((r) => r.scope_corrected !== null && r.unnecessary_question !== null)
          .length,
        scopeCorrections: rows.filter((r) => r.scope_corrected === 1).length,
        unnecessaryQuestions: rows.filter((r) => r.unnecessary_question === 1).length,
        threads: rows,
      },
      null,
      2,
    ),
  );
} finally {
  db.close();
}
