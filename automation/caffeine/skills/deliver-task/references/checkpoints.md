# Report checkpoint progress

For reviewed implementation work, the coordinator maintains one local view of all units in the existing run directory. Give the requester `caffeine board --run "$run"` with the actual path when reporting is installed. On a minimal build, give them `caffeine checkpoint show --run "$run"` instead. A snapshot describes the last recorded state. Only the [review evidence](review.md#assign-checkpoint-reviews) and [acceptance procedure](finish.md#accept-and-publish) determine whether the work can advance.

Save the initial plan after acceptance, with each checkpoint pending. Save again when work starts, a review is dispatched or returns, a correction begins, work pauses or resumes, a checkpoint passes or the requester’s next action changes. Save final progress before `run-end.json`. Keep one writer across parallel units. Use short, shareable titles and reasons. Keep private logs and review evidence out of the board.

```sh
caffeine checkpoint save --run "$run" --file "$run/progress-input.json"
caffeine checkpoint show --run "$run"
caffeine board --run "$run" --snapshot  # Optional reporting plugin
```

Pass a complete JSON object by file or use `--file -` for stdin. This example shows a first snapshot for a run that already reached review.

```json
{
  "schemaVersion": 1, "revision": 1, "coordinatorId": "lead-1",
  "title": "Apply discount coupons", "action": null,
  "units": [{
    "id": "checkout", "freshTokens": {"used": 4200, "limit": 10000},
    "checkpoints": [
      {"id": "CP1", "title": "Validate a coupon", "state": "reviewing", "round": 1,
       "reviews": [
         {"scope": "correctness", "mode": "required", "status": "IN_PROGRESS"},
         {"scope": "ux", "mode": "advisory", "status": "PASS"}
       ]},
      {"id": "CP2", "title": "Apply the discount at checkout", "state": "pending"}
    ]
  }]
}
```

- Use the recorded coordinator agent or session ID. For Lark use the assigned run directory, the coordinator’s managed agent ID and a top-level `issue` with the exact confirmed GitHub issue URL. Set `action` to the decision owed by the requester or `null`.
- Keep stable unit and checkpoint IDs through recovery. Use letters, numbers, dots, underscores, colons or hyphens starting with a letter or number. Include cumulative `freshTokens` only when usage and the current allowance are known.
- Use `pending`, `building`, `reviewing`, `correcting`, `blocked` or `passed`. Give a blocked checkpoint a `reason`. Once review starts, retain the round count and list each assigned scope with its mode, including required correctness. Use `IN_PROGRESS`, `INTERRUPTED` or the [reported verdict](review.md#decide-and-act). Update the whole list for the current freeze. Follow the shared review rules for retries and advancement.

Start at revision 1 and increment by one. Each save creates a private `checkpoints/<revision>.json`. Repeating the latest identical save is safe. On resume or a conflicting save, use `show` and reconcile with the run record, current assignments, evidence and budget before writing the next revision. Preserve earlier files. If the command or latest record is unavailable, keep recording progress in the run record, flag the board as unavailable and continue authorized work.

For an unreadable latest revision, preserve the damaged file and recover that revision from a verified copy if available. Confirm the revision and run identity with `show` before resuming saves. Without a verified copy, leave the damaged history intact and use the run record. Never present an earlier pass as current.
