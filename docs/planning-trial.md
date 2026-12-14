# Planning trial: when to extend the first working slice

On 2026-12-06, two fresh planners received the same staging price-editor brief. The baseline planned three PRs: calculate the total, migrate its storage, then add editing. With the revised guide, the first assignment included editing, saving and reopening one invoice. The plan put migration after that first check. Fixture inventory and backup could start in either plan.

The revised CLI plan used a single-file import to decide when to add directory import. The README plan finished with one edit and a link check. These were design-only runs against supplied project facts. They exercised the planner; they did not run the editor, ledger, coordinator or publication workflow.

## What the trial caught

The first draft of the rule still produced a price plan organized by layer and a CLI plan that listed cases without a decision between them. The guide now asks for that decision in the first build assignment. An initial price brief also left the feature size implicit: even the baseline picked one PR. For the comparison below, both planners received the same explicit large-feature classification and line-item precision. The old rule applied to large features even below the line-count threshold.

Independent review found that the next draft specified one usable action but omitted how to choose the smallest one. The final guide restores that criterion. One intermediate run on the unclassified price brief timed out at four minutes and returned no plan. The explicitly classified baseline and final runs both completed.

The final price and CLI plans named the first action, the next case and independent work. Both left the response to a failed first check implicit. The price plan also omitted the displayed dollar amount on reopening. We used the planning guide’s acceptance step to return those gaps to fresh planners. Their amendments below specify the pass, retry and expansion decisions. The CLI brief leaves replacement versus addition of stock unspecified; that choice stays open before implementation.

## Reproduce the planning assignments

Use the [workflow entry point](../automation/coffee-bean/skills/deliver-task/SKILL.md) and the [planning guide](../automation/coffee-bean/skills/deliver-task/references/plan.md). The baseline used both files at `971e0524b2b7ddfe7d67fdd77d7850c3899c2810`. The candidate changed only the planning guide in the prompt. Use a fresh Claude Code print-mode session outside the product checkout for each assignment, with model `claude-opus-5-5`, medium effort, plan mode, no tools, no MCP servers and no session persistence.

Concatenate this instruction, the workflow entry point, the selected planning guide, and the corresponding brief under the label `Confirmed brief`:

> You are the read-only planner for the confirmed design-only assignment below. The supplied workflow and planning reference govern your answer. All project facts needed for this fixture are supplied. Return the actual plan for the requester in English Markdown, up to 220 words, proportionate to the task.

The blocks below preserve the returned plan bodies. Claude also emitted tool-call-shaped text around them with tools disabled. Only the plan bodies were scored.

## Staging price editor

> The confirmed brief classifies this as a large feature. Existing line items retain their exact four-decimal USD amounts when reopened. Plan a staging-only invoice price editor for the billing operator. The agreed scope covers editing and reopening invoices, migrating retained staging records, and handling unreadable old values. The release record confirms the old format has never shipped. All changes belong to one billing module, below 400 runtime lines. Existing files are billing/editor, billing/total, billing/store, and scripts/migrate-prices. Store the invoice total in integer USD cents. Round half up once at invoice total, including half-cent totals. Two line items of USD 1.0025 each are a valid invoice. An unreadable legacy total becomes “Needs review” with no retained raw value. The staging fixture inventory and backups can be prepared independently. A destructive reset is outside scope.

### Baseline plan

````markdown
# Staging invoice price editor — design

**Data rules**
- Line items keep their exact four-decimal USD amounts. No floats.
- Invoice total is stored as integer USD cents. Sum the exact line amounts, then round half up once at the total.
- An unreadable legacy total shows “Needs review”. Its raw value is discarded.
- The old format never shipped, so `scripts/migrate-prices` migrates retained staging records once. The reader accepts only the new format. No reset.

**PRs, in order**
1. Calculation (`billing/total`): `total(lineItems) → cents`. Check: rounding cases.
2. Persistence (`billing/store`, `scripts/migrate-prices`). Check: migrated records read back.
3. UI (`billing/editor`). Check: edit and reopen cases.

Staging fixture inventory and backups can be prepared independently.

## Module design
- `total`: takes exact line amounts and returns integer cents, rounding once. Deletion test: without it, every caller would re-implement rounding.
- `store` reader: returns cents or `NeedsReview`, never raw legacy text.
- No new seam. Rerunning the migration skips records already migrated.

**Acceptance**
| Case | Expected outcome → check |
| --- | --- |
| Two items of 1.0025 | Valid invoice, total 201 cents (fail if 200 or 202). |
| Items summing to 2.0049 | Total 200 cents. |
| Reopen an invoice | Items show exact four decimals; stored total is unchanged. |
| Readable legacy total | Migrated to cents; the editor shows it. |
| Unreadable legacy total | Editor shows “Needs review”; fail if the raw value persists. |
| Migration rerun | No records change. |

Feature map: none supplied; gap recorded.
````

### Revised plan

````markdown
# Staging invoice price editor: design

**Goal:** The billing operator edits and reopens staging invoices without losing four-decimal line-item amounts.

## Data rules
- Line item: integer USD ten-thousandths (1.0025 → `10025`), exact. No rounding.
- Total: integer USD cents. Sum the line items exactly, then round half up once.
- Unreadable legacy total: the invoice shows "Needs review", and the store keeps no raw value.
- The old format never shipped. `scripts/migrate-prices` migrates the retained staging records once. The reader accepts only the new format. No reset.

## Module design
- `billing/total`: `total(items) → cents`. It owns the rounding rule.
- `billing/store`: reads and writes the new format and maps unreadable totals to "Needs review".
- `billing/editor`: uses both modules.
- The migration is idempotent and can be rerun.

## Acceptance checks
| Case | Expected outcome |
| --- | --- |
| Reopen an invoice with 1.0025 + 1.0025 | Items reopen unchanged. Total is `201`. |
| Items sum to 2.0049 | Total is `200`. |
| Legacy total cannot be read | Invoice shows "Needs review". Store has no raw value. |
| Run the migration twice | Records are unchanged after the second run. |

## Order
1. First build: edit and reopen one invoice through the editor, with the checks in rows 1–2.
2. Next: the migration and "Needs review".
3. Fixture inventory and backups can start independently.

All work fits in one PR. The design-only run stops before building.
````

### Acceptance follow-up

The fresh planner received the same brief and guide, its predecessor’s plan and this finding:

> The first action and independent work are clear. Your plan lists the migration next, but leaves the failure decision implicit and does not distinguish the stored total from the amount the operator sees. Return a short amendment stating the observations, what passes, what happens on a mismatch, and which check to repeat after extension. Use the supplied invoice and the agreed USD display.

````markdown
# Amendment: first action, failure decision and repeat check

**First action:** The operator opens a staging invoice in `billing/editor`, enters two line items of USD 1.0025, saves and reopens it.

| Observation | Pass |
| --- | --- |
| Reopened line items | Both show USD 1.0025 and are stored as `10025`. |
| Stored total (`billing/store`) | `201` cents. |
| Total the operator sees | USD 2.01. |
| Below the cutoff: items sum to USD 2.0049 | Stored `200`; operator sees USD 2.00. |

**Pass:** All four observations match. The migration step can start.

**Mismatch:** Do not start the migration. Name the failing layer: a changed line item (`store`), a wrong stored total (`total`), or a correct store with a wrong display (`editor`). Correct that layer with the same build route, then rerun the full first-action check.

**Proceeds either way:** Staging fixture inventory and backups.

**Repeat after each extension:** After `scripts/migrate-prices` and after "Needs review" handling, rerun the first-action check on a new invoice and on a migrated record. Then add:

- A migrated record reopens with its exact four-decimal items and the stored total recomputed in cents. A second migration run changes nothing.
- An unreadable legacy total: the operator sees "Needs review" instead of a USD total. The store holds no total and no raw value.

Finish when all cases pass together on the reviewed candidate. The design-only run stops before building.
````

## Offline inventory CLI

> Plan an offline inventory CLI used by warehouse staff. The new command stock import FILE imports CSV stock updates into the local ledger. Support a single file and a directory of files. Each row has an SKU and an integer count. Reject an invalid file before changing its entries. Directory import processes files in filename order. The existing stock show SKU command reads the ledger. All changes fit in the cli/import module, below 300 runtime lines. The help maintainer can prepare the CSV format example independently. Local verification only.

### Single-file import before directory import

````markdown
# Plan: `stock import FILE|DIR`

**Goal:** Warehouse staff import CSV stock counts offline into the local ledger. `stock show SKU` reads the result.

## Data rules
- The ledger format is unchanged. The import writes through the existing ledger writer, so no migration is needed.
- Row: non-empty SKU, base-10 integer count.
- An unreadable row (missing field or non-integer) rejects the whole file. Validate every row first, then apply. A rejected file leaves zero ledger changes.
- **Open (intake):** does a count replace stock or add to it? Does a directory stop at the first invalid file or skip it and continue? Assumed: replace, and stop.

## Steps (one PR, `cli/import`, <300 lines)
1. **First action:** single-file import. Check it with `stock show`.
2. Directory import, sorted by filename. Rerun step 1's checks.
3. **Independent unit:** the help maintainer writes the CSV example.

| Start + action | Expected → check |
|---|---|
| Valid file | `stock show` gives the new counts |
| One bad row | Error names the row; `show` is unchanged |
| Dir `b.csv`, `a.csv` same SKU | Count from `b.csv` (applied last) |
| Dir with invalid 2nd file | 1st applied, rest not; error names the file |
| Empty dir | Message; no changes |

## Module design
- `cli/import` exposes `importPath(path) → result | error(file, row)`.
- The interface hides validation and ordering, which passes the deletion test.
- It reuses the ledger writer and `stock show`.
- There is no new seam and no lifecycle.

**Verification:** local CLI runs plus unit tests on temp ledgers.
````

### Acceptance follow-up

The fresh planner received the same brief and guide, its predecessor’s plan and this finding:

> The single-file action and independent help work are clear. Your plan lists directory import next, but leaves the failure decision implicit. State in a short amendment what a passing or failing first import allows and when to rerun it. Keep any unresolved product decisions visible.

````markdown
# Amendment: `stock import` first action and gating

**First action:** single-file import of one valid file and one file with a bad row, run through the normal `stock import FILE` entry point.

**Check:** `stock show SKU` returns the expected count for every imported SKU after the valid file. After the invalid file, the error names the row and `stock show` returns the previous values.

| Result | What follows |
|---|---|
| Pass | Directory import (step 2) can start. |
| Fail | Correct and retry single-file import. Directory import waits. |
| Either | The help maintainer's CSV example (step 3) proceeds. |

**Reruns:** rerun the single-file checks when directory import lands and after each added directory case. Finish only when all cases in the table pass together on the reviewed candidate.

## Open product decisions (intake, still unresolved)
- **Replace or add?** Blocks the step 1 check: the expected `show` value depends on it. Current assumption: replace.
- **Invalid file in a directory: stop or skip?** Blocks step 2 acceptance only. Current assumption: stop, with earlier files left applied. If earlier files must also roll back, the directory becomes all-or-nothing and step 2's design changes.

Unchanged: data rules, module design, single PR in `cli/import` under 300 lines, local verification only.
````

## README link repair

> The link labeled “Installation” in README.md points to docs/install-old.md. The verified destination is docs/install.md. Plan this link fix. The label is correct, and the target file exists.

### One edit and its check

````markdown
# Plan: Fix the README "Installation" link

## Context
In `README.md`, the link labeled "Installation" points to `docs/install-old.md`. The verified destination is `docs/install.md`. That file exists, and the label is correct. This is a design-only run, so the plan ends before any build.

## Change
- `README.md`: In the "Installation" link only, change the target from `docs/install-old.md` to `docs/install.md`. Keep the label text unchanged.
- One unit, one PR-sized edit. No other files change.

Module design: N/A — this is a documentation link fix that leaves module interfaces unchanged.

Feature map: none was supplied. No feature ID applies to a README link.

## Assumptions and risks
- Other references to `docs/install-old.md` are out of scope. If any exist, list them for a separate decision.

## Acceptance scenarios
| Starting condition and action | Expected outcome | Check |
| --- | --- | --- |
| A reader opens `README.md` and follows "Installation" | The reader lands on `docs/install.md` | The link target is `docs/install.md`, and that path resolves from the repo root |
| The same README after the edit | The "Installation" link no longer points to the old page | No link labeled "Installation" targets `install-old.md`. Fail if one remains |
| The rest of the README | Nothing else changes | The diff shows exactly one changed line, and the label text is identical |
````
