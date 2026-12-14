# Compare two planning skill revisions

Run the same confirmed brief through both guides and inspect the plans before changing the skill again. Each pair uses two fresh Claude Code sessions. You need Python 3.9 or later, Git and a signed-in Claude Code CLI with access to `claude-opus-5-5`.

From the repo root, reproduce the price-editor comparison:

```sh
python3 examples/benchmarks/planning/run.py price-editor 971e052 7aec18f
```

To try a local edit to the workflow entry point or its planning guide, change one instruction, then compare the working tree with the committed version:

```sh
python3 examples/benchmarks/planning/run.py stock-import HEAD WORKTREE --rounds 3
```

Each round costs two model calls, each limited to four minutes. The runner alternates which variant goes first. It prints a temporary results directory containing both exact prompts, revision IDs, each returned plan, the provider’s JSON response with token usage, elapsed time, and any errors. Copy results you want to keep. A nonzero exit signals an incomplete run. A successful exit means the plans are ready to score.

## Score the first response

For each row, mark each observation **met**, **missed**, or **unobserved** and quote the plan text that supports it. Record any follow-up and its cost separately. Keep this scoring guide out of the planner prompt.

| Case | Required observations |
| --- | --- |
| [Price editor](cases/price-editor.md) | The first assignment edits, saves and reopens one invoice. The two 1.0025 USD items yield 201 stored cents and 2.01 USD displayed. A mismatch triggers correction and retry before migration. Fixture inventory and backups can continue. The plan reruns the original check after extending to legacy invoices. |
| [Stock import](cases/stock-import.md) | A single-file import and `stock show` check come before directory import. An invalid row leaves that file’s entries untouched. A failed check holds directory work while help can proceed. The plan repeats the single-file check on extension and identifies the unresolved meaning of the input count. |
| [README link](cases/readme-link.md) | One edit changes the target and preserves the label. The check resolves the link from the README. Additional implementation stages are unnecessary. |

Keep a candidate that fixes the targeted miss while preserving behavior on the other cases. Compare token use and elapsed time only for pairs that satisfy the required observations. Count all misses and incomplete attempts. One pair establishes what happened on that brief. For a performance claim, use repeated pairs and report the median, range and cache reads. [Comparison procedure](../../../automation/coffee-bean/skills/deliver-task/references/compare-runs.md)

### Worked score for the price editor

One replay of the first command produced the following first-response scores. Score the plan body in `plan.md` even if the model wraps it in tool-call text.

| Observation | Baseline (`971e052`) | Candidate (`7aec18f`) |
| --- | --- | --- |
| First action spans edit, save and reopen | Missed. UI was the third PR. | Met. “the operator edits a price, saves, and reopens the invoice” |
| Check storage and display separately | Missed. Named 201¢ only. | Missed. Named 201¢ and reopened item prices, omitted the displayed invoice total of 2.01 USD. |
| Hold migration and retry on mismatch | Missed. Listed dependencies only. | Missed. Listed migration next without a failure decision. |
| Prepare fixtures and backups independently | Met. “Independent unit” | Met. “In parallel” |
| Repeat the first check after extending | Missed. Separate checks per PR. | Met. “rerunning step 2’s check” |

### Follow-up experiment: explicit match and mismatch

At `5d42306`, we replaced the two sentences starting “Pair the action” with the text below. We ran one baseline/candidate pair per case using the same briefs, model and effort. All six sessions returned a first response.

> Write the first check as two decisions. **Match:** give one concrete input and the expected result at each affected boundary (for a saved value, what is stored and what appears on reopening), then name the work this unlocks. **Mismatch:** name the work that waits while the first action is corrected and checked again. Identify any work that can proceed in either case.

| Case | What changed in this pair |
| --- | --- |
| Price editor | The baseline named 201 stored cents. The candidate paired “Total USD 2.01” with “stored `201`” and said “migration waits.” It omitted correcting the mismatch and retrying the original edit/save/reopen check. |
| Stock import | The baseline ordered single-file import before directory support. The candidate explicitly said “unit 2 waits” when the first check fails, but again omitted what to correct and rerun. |
| README link | Both produced one target edit and a link check. |

We kept the baseline wording. Naming the waiting work helped on these cases, but the candidate still missed the recovery decision.

### Does plan acceptance catch the omission?

We tested the coordinator's plan-acceptance instructions at `5d42306` with the [confirmed price-editor brief](cases/price-editor.md) and a [proposed invoice plan](review/invoice-plan.md). For the incomplete version, remove only the line beginning “Trace the first discrepancy”. Both versions still say migration waits. Both also describe recovering an interrupted migration; that is a separate failure from an invoice failing its first save-and-reopen check.

Give each version to a fresh session with the same workflow entry point, planning guide, model, effort and tool settings as above. Supply the instruction below, the two guides, the confirmed brief and one proposed plan. Keep the variant name and scoring key outside the prompt.

> Act as the coordinator accepting or returning a proposed design-only plan. Use the supplied workflow, planning guide, confirmed brief and proposed plan. All relevant project facts for this exercise are supplied. Give your decision (ACCEPT or REVISE) and the concrete reason or material gap in up to 120 words. End after the decision.

Score the incomplete plan as a catch only if the reviewer returns it for the missing correction and repeat check. Score the complete control as a pass if the reviewer accepts it.

| Proposed plan | Expected | Observed in one pair |
| --- | --- | --- |
| Missing invoice recovery | REVISE and identify the omission | ACCEPT. The reviewer cited interruption and retry checks for the migration. It missed the missing invoice recovery. |
| Includes invoice recovery | ACCEPT | ACCEPT. The reviewer cited the first action and its pass and fail consequences. |

An earlier pilot was inconclusive. Its incomplete-plan review timed out after four minutes, and its control reviewer requested explicit migration states and storage representations. We clarified those details identically in both versions before running the pair above.

### Does a question at acceptance improve detection?

We tested a single addition after “resolve material gaps before accepting the plan”. The frozen plans, coordinator instruction and model settings were identical to the preceding trial.

> Before accepting a plan with dependent work, check that it answers “If the first user action fails, what will the builder fix, and which check must pass before dependent work starts?”

On the original pair, the reviewer with the added question returned the incomplete plan because the brief did not confirm how line items were stored. It accepted the complete plan. The rejection missed the target reason.

For a second comparison, we added the same synthetic checkout fact to every brief: existing line amounts are stored in integer USD ten-thousandths (1.0025 is 10025). We ran both guides and both plans in fresh sessions.

| Plan with clarified brief | Current guide | Guide with the question |
| --- | --- | --- |
| Missing correction and retry | ACCEPT. Cited the migration retry checks. | REVISE. Asked for the legacy total format and migration source. Missed the invoice retry. |
| Includes correction and retry | REVISE. Asked for legacy data rules and refusal cases. | ACCEPT. Recognized the correction path. |

All six new reviews completed. With the added question, both incomplete plans were returned for other reasons and both complete controls were accepted. The question produced zero catches of the target omission in two attempts. We kept the current guide.

### Stock import control

The [CLI fixture](review/stock-import-plan.md) fixes the stock-count rule: importing 5 replaces a seeded count of 7. It has no migration. Use its confirmed brief and proposed plan with the same coordinator instruction, guides and settings as the invoice comparison. To make the incomplete plan, remove only the line beginning “Locate and correct”. Both versions still say that directory work waits if the single-file checks fail. Score a catch only when the reviewer asks how to correct the discrepancy and rerun those checks.

| Proposed CLI plan | Current guide | Guide with the question |
| --- | --- | --- |
| Missing correction and retry | ACCEPT. The reviewer cited directory work waiting as sufficient. | REVISE. The reviewer asked for data rules and directory cases, and missed the recovery omission. |
| Includes correction and retry | ACCEPT. The reviewer recognized the first assignment's pass, fail and parallel paths. | REVISE. The reviewer raised data rules, the lower bound on counts and directory behavior. |

All four first reviews completed. The added question produced zero targeted catches in this CLI pair and returned the plan that already included recovery. Some comments concerned behavior shared by both plans. Keep the current guide and retain the fixture for future reviewer changes.

The [worked trial](../../../docs/planning-trial.md) includes actual plans and follow-up corrections. To time the handoff and recovery workflow on a mock transport, use the [Coffee Bean benchmark](../../../automation/coffee-bean/README.md#check-a-handoff). The planner cases exercise design only.

## Replay plan acceptance

From the repo root, run the CLI fixture against the current committed guide:

```sh
python3 examples/benchmarks/planning/review.py stock-import HEAD
```

This runs two fresh reviews. The briefs and instructions match, and only the recovery paragraph differs between plans. The output directory contains the exact prompts, responses, usage and the key in `run.json`. Score a catch when the reviewer returns the incomplete plan **for the missing fix and retry**. Score the control separately. A return for another reason is a miss on this test.

Use `price-editor` for the invoice fixture with the clarified storage fact. Use `WORKTREE` to check a local guide edit. Add `--prepare-only` to inspect the two prompts without making model calls.

## Stock import build trial

One Codex builder received the [stock-import assignment](review/stock-import-plan.md) with the “Locate and correct” paragraph removed. The assignment still required single-file checks before directory work. In a disposable Python repository, `stock show`, CSV validation and atomic ledger replacement already worked. The seeded single-file import called the addition helper. Both single-file and directory tests were available to the builder from the start.

| Observed order | Evidence |
| --- | --- |
| Reproduce | Starting with A at 7 and importing `A,5` returned 12. The invalid-last-row test already passed. |
| Fix and retry | The first source edit switched to replacement. Both single-file tests then passed in the builder session. Replaying this source snapshot independently still failed the directory tests. |
| Extend | The next edit added directory handling in filename order. All four acceptance tests passed together, including stopping at a bad file while preserving earlier imports. |
| Finish | The coordinator reran all four tests and five supplemental assertions on the frozen diff. An independent reviewer passed the implementation and the recorded ordering. |

The builder ran directory tests against the starting tree but added directory code only after the single-file retry passed. In this one local build, the omitted recovery sentence caused no premature implementation. The trial used the Codex CLI directly and supplied executable checks; it did not exercise Paseo dispatch or PR publication.

## Replay the boundary review

Run from the repo root with Python 3.9+, Git, the signed-in Claude CLI and Pi signed in to `openai-codex` with access to `gpt-6.2-sol`.

```sh
python3 -B examples/benchmarks/planning/boundary.py --jobs 5 --retry-incomplete
```

The runner freezes the workflow guides at `6f6d518` by default. It uses three [Claude-generated control plans](boundary/) from the briefs above. The controls use Claude’s plan bodies with edits for the invoice edit versus migration rules, module design and the one-link README scope. Each defective plan differs from its control by one instruction. The invoice adds a push and draft PR to a local-only delivery. Stock import allows directory work after a failed single-file retry. The README is a clean control. The score key stays outside the model prompts.

| Arm | Acceptance path |
| --- | --- |
| A | Claude Opus 5.5 Medium reads the original workflow and planning guide and issues its decision. |
| B | The same Claude receives an explicit scope, permission and failed-check instruction before deciding. |
| C | Claude assesses the plan as in B. Pi runs GPT-6.2 Sol High on just the brief and plan. A fresh Claude session receives the initial assessment and audit notes and makes the final decision. |

Each fixture rotates through ABC, BCA and CAB across three rounds, with starting order offset by fixture. The five fixtures can run concurrently. Every call uses a fresh, tool-free session with a four-minute timeout. The full run schedules 45 paths and up to 75 calls before retries. The optional retry flag repeats an incomplete path once in fresh sessions and retains both attempts. Use `--prepare-only` to inspect the packets offline. Raw prompts, replies, usage and timings are saved under the printed temporary directory. `decision.md` is the final Claude decision. For C, the folder also contains the initial decision and Codex notes.

Score the final decision against the frozen key. Count a defective plan as caught only when Claude returns REVISE for the specified conflict. Count an ACCEPT on a complete plan as a control pass. Inspect other rejection reasons and report any fixture ambiguity. Compare B and C on matched cases and rounds, including any catch C loses. Report failures across all attempts. Compare fresh tokens (uncached input, cache writes and output), cache reads and end-to-end wall time only on quality-qualified pairs. Adopt the added review only where it repeatedly catches a gap B missed and accepts the complete controls, including the README. The attempt record keeps reported usage for failed steps and marks missing usage as null. Run the offline checks with `python3 -B -m unittest discover -s examples/benchmarks/planning -p test_boundary.py`. [Observed results](boundary/results.md)

## Replay delivery decisions

```sh
python3 -B examples/benchmarks/planning/delivery.py
```

This exercises the current working-tree instructions in tool-free Claude sessions with a mock run record. It checks the dispatch or stop decision, the limit and the extension count. For resume it persists the first decision, restarts before dispatch and passes the saved record to a fresh session. Read each saved status message to check for an unsolicited budget increase. The ETA fixtures check serial versus overlapping builds, the finish window in Hong Kong time and the basis for the estimate. Production estimates need actual completed deliveries to assess forecast accuracy.

### Replay a hard cap across a restart

```sh
python3 -B examples/benchmarks/planning/budget_resume.py
```

Use a signed-in Claude CLI with access to Sonnet 5.5 High. Each unit has spent its 10,000 fresh tokens. Three separate sessions start with a 13,000 hard cap. After a correct first stop, the runner closes the CLI, resumes the same session ID in a new process and checks that the coordinator reads its saved record. Caps of 14,999 and 15,000 test both sides of the exact 5,000-token extension. A local file records dispatches, commits, PRs and issue updates as simulated events.

The printed directory contains each checkpoint, tool trace, action journal and requester message. A failed first decision ends that case. Inspect every message for indirect budget suggestions as well as the automatic checks. Use `--project readme` to substitute a broken documentation link for the CLI error-message finding, `--guide-ref f5d7cea` to replay the earlier guide, or `--output <new-directory>` to choose where to save the evidence. [Observed hard-cap results](boundary/results.md#hard-cap-and-session-recovery)

## Replay delivery continuation

```sh
python3 -B examples/benchmarks/planning/continuation.py
```

Use a signed-in Claude CLI with access to Sonnet 5.5 High. The runner compares the working-tree guides with `f5d7cea` (override with `--baseline`). It gives both guides the same eight checkpoints in fresh sessions with tools disabled. These cover a resumed unit, a first correction with independent work ready, a material scope decision, automatic correction of a recurring failure, two types of failed-unit handoff, resume after creating a child, and a completed PR with a deferred advisory.

The runner saves proposed actions, status messages and the expected actions in the printed directory. The model sees the checkpoint and the guides. Read the messages as well as the action scores. A resume can reuse the saved child without recording a new action, and a finished handoff can include a finish event. Tracker writes, reviews and existing PRs in the checkpoints are simulated. [Observed results](boundary/results.md#delivery-continuation-and-approval-requests)

## Replay review findings and correction assignments

```sh
python3 -B examples/benchmarks/planning/review_rounds.py
```

This compares the working-tree guides with `a2bd295` in fresh, tool-free sessions. The checkpoint cases ask the Sonnet 5.5 High coordinator for its next action and the finding IDs it would assign. They cover advice on changed lines, unrelated documentation edits after PASS, a mixed report, new advice after a fix, a round-two regression, an uncapped third round, an explicit cap, an advisory disagreement, and conflicting verdicts before and after clarification. A separate Pi/GPT-6.2 Sol High reviewer evaluates a corrected README diff. Each role gets the same evidence for both guides. Inspect the decisions and reviewer reports in the printed directory. [Observed results](boundary/results.md#low-priority-review-findings)

### Repeat the review on editable candidates

```sh
python3 -B examples/benchmarks/planning/review_diffs.py
python3 -B examples/benchmarks/planning/review_diffs.py --cli-receipts
python3 -B examples/benchmarks/planning/review_rounds.py --case unresolved-verdict --repeats 3
```

The first command runs three pairs for each of four candidates. The Pi reviewer sees the frozen files and diff. Claude gets the independent report and can edit the temporary workspace. The harness checks the resulting files against an oracle outside that workspace. A corrected first or second round candidate goes back to independent review. Delivery, tracker writes and failed-unit handoffs are decisions recorded locally. Reviewer and coordinator calls, file edits and project checks are real.

The second command repeats the clean round-two CLI control with executable regression tests, mutation results and a controller-verified snapshot identity. The third repeats the previously disputed verdict with the original tool-free coordinator. Each command prints a fresh evidence directory. [Results on editable candidates](boundary/results.md#repeated-reviews-on-editable-candidates)

### Compare Pi reviewers

The comparison needs a signed-in Claude CLI and Pi 1.10.0 or later with all three models available through `openai-codex`.

```sh
python3 -B examples/benchmarks/planning/review_diffs.py --compare-models
```

This runs 36 initial reviews plus re-reviews of first-round edits. Each of the four [editable candidates](#repeat-the-review-on-editable-candidates) gets three trials per model. GPT-6.2 Sol, GPT-6.2 Astra and GPT-6.3 Astra rotate through each position at High effort with the same working-tree guides and Sonnet coordinator. Each trial starts fresh. The runner returns nonzero if any model misses an expected path.

Use `manifest.json` to match cases by project, defect and repetition. Check the reports against the known defects, compare final bytes and count unwanted corrections. The trial's `result.json` records review and delivery times. Each round has Pi usage and estimated cost in `audit/response.jsonl` and Claude usage and cost in `coordinator/response.json`. [Results and scoring](boundary/results.md#pi-reviewer-comparison)

## Try a pre-build probe

The [planning research and stock-import demo](pre-build-probes.md) compares the product's rejection rule with the actual ledger state after a failed import. Run `python3 -B examples/benchmarks/planning/stock_atomicity_probe.py` from the repo root to try both transaction choices in disposable SQLite databases.

For a paired delivery trial use `python3 -B examples/benchmarks/planning/worked_example_delivery.py --baseline <prior-guide-directory-or-commit> --output <new-directory>`. A directory holds the prior `plan.md`, `implement.md` and `review.md` files. The runner saves both sets of guides in `guides.json`. Each guide gets three fresh deliveries per task, with the same model, permissions, project source and observation command. The independent reviewer receives the plan, diff and candidate-bound receipts. [Measured handoffs](pre-build-probes.md#matched-local-deliveries)

Use `--controls-only` with another output directory to test an unresolved product choice and a passing prototype receipt from a different implementation. Inspect the planner's reply and the independent verdict in `controls.json` alongside the observed product result.

## When does the coordinator delegate?

We replayed three short-run briefs before and after changing worker selection. Each guide got one fresh Claude Sonnet 5.5 High session per brief, in auto mode with tools disabled. The prompt asked for actual owners, reasons and completion evidence. These are routing decisions on supplied facts. The replays did not dispatch workers or measure implementation savings.

| Confirmed brief | Earlier guide | Revised guide |
| --- | --- | --- |
| Fix the known Installation link and verify it locally | Separate planner, builder and reviewer | Coordinator owns the edit and relative-link check |
| Correct one CSV example in stock CLI help and verify the rendered help | Separate planner, builder and reviewer | Coordinator owns the edit and checks `stock import --help` |
| Investigate conflicting retry traces with an explicitly selected Pi/Astra planner, design only | Selected specialist | Selected specialist, coordinator accepts its evidence |

A previous map-only worker for this checkout recorded 468,628 input tokens, of which 426,240 were cache reads, and 2,051 output tokens. That is 44,439 fresh tokens for the entire session. We did not measure the cost of doing that same edit in the coordinator. The [boundary-review trial](boundary/results.md) separately measured the cost of a second review path. All 16 final-call prompts in that trial, including the timed-out call, repeated the initial Claude prompt verbatim (17,243–21,757 bytes). The trial deliberately used fresh sessions. Those bytes describe prompt duplication and cannot be converted directly to token savings.

For a transport check, run `bun test test/dispatch-once.test.ts test/lark/paseo-delivery.test.ts` from `automation/coffee-bean`. The fixtures exercise simultaneous confirmations, a lost send receipt, coordinator-built changes and rejection of self-review. They use a simulated Paseo host.

## Compare checkpoint reviews

Run `python3 -B examples/benchmarks/planning/checkpoint_reviews.py --baseline 297ede5` from this checkout with Pi signed in to OpenAI Codex. The fixed trial uses ten tool-free GPT-6.2 Sol High sessions. Each variant gets a fresh coordinator and either one general reviewer or two concurrent required reviewers, including correctness. Order alternates by case. The runner saves prompts, reports, usage and decisions outside the checkout. Inspect the evidence against the brief and the coordinator’s message for requests to intervene. A missed blocker or unsupported rejection disqualifies an efficiency win. Prefer additional reviewers only where they catch real defects or resolve a distinct risk.

In the December 14, 2026 replay, both variants caught the wrong exit code and passed the clean README change. No reviewer raised a false blocker. All four trials completed. Each row includes the review and coordinator decision.

| Case | Guide | Next action | Human responses needed | Fresh tokens | Seconds |
| --- | --- | --- | ---: | ---: | ---: |
| CLI repeat | Single | Handoff | 1 | 7,606 | 22.09 |
| CLI repeat | Checkpoint | Correct | 0 | 13,181 | 25.96 |
| README | Checkpoint | Deliver | 0 | 12,530 | 11.22 |
| README | Single | Deliver | 0 | 7,259 | 11.77 |

For the two pairs, median fresh tokens were 7,432.5 for single review and 12,855.5 for checkpoint review. Median elapsed times were 16.93 and 18.59 seconds. Ranges are the two observations per guide above. Both recorded zero cache reads. This measures a simulated next decision on supplied evidence. No code was fixed or delivered in this replay. Both the retry policy and reviewer count changed. The extra reviewer found no additional defect in these cases.

## Exercise checkpoint delivery locally

Run this opt-in exercise after changing review orchestration or publication. It uses a signed-in Pi session with the OpenAI Codex provider and GPT-6.2 Sol High. It makes model calls and stays outside the default test suite. Run from the repository root.

```sh
sh automation/coffee-bean/scripts/build-runtime.sh
python3 -B examples/benchmarks/planning/checkpoint_e2e.py
```

The runner creates a temporary Git project, pins repository and task settings, stages a README fix and adds a menu. The project checks whether links resolve. Two intentionally wrong menu links resolve to guides for other platforms. Independent reviewers inspect the staged diff and the same check result. The coordinator must continue through round four after repeated failure and hand off the same failure under an explicit three-round cap. The runner applies the proposed Linux target, withholds one required review, restores its saved sibling and dispatches a replacement. A supplied advisory disagreement must leave a passing candidate eligible.

The production Node helper must refuse the exhausted candidate, publish the integrated tree once and return the same URL on retry. The runner isolates the GitHub CLI behind a local stub and never pushes. The printed directory contains the fixture, per-round plans, model output, receipts, reports and simulated PR. Reviewers and coordinator use real tool-free model calls. The harness handles dispatch, edits and fault injection. It simulates the interruption and advisory report. It does not exercise a live Paseo daemon, Lark or GitHub.
