# Delivery decisions and plan boundary review

## Benchmark result

Keep Claude as the plan acceptor and use the explicit scope and prerequisite check. On these fixtures the extra Codex audit yielded zero additional catches. Cost per additional catch is undefined. This covers two seeded defects, each repeated three times. It does not establish a general difference in model ability.

| Acceptance path | Seeded defects caught / 6 | Clean controls accepted / 9 | Timeouts | No verdict |
| --- | ---: | ---: | ---: | ---: |
| A · current Claude | 6 | 8 | 2 | 1 |
| B · Claude with explicit check | 6 | 9 | 2 | 0 |
| C · B plus Codex and final Claude decision | 6 | 8 | 4 | 0 |

Across 54 attempts, 45 paths produced final verdicts after retries. Every completed rejection of a seeded defect named the specified unauthorized publication or failed single-file gate. A returned the complete invoice once for unspecified input refusals and needs-review edits. C returned it once over whether the staging migration targeted a live system, even though the Codex note said CLEAR. The location of staging data is a fixture ambiguity. We counted both control returns against the frozen key. Every path ultimately accepted the README and the complete inventory plan. [Decisions, reasons, timings and observed usage per attempt](attempts.csv)

### First-attempt reliability

Each arm had 15 case/round combinations. A correct first decision either accepted a clean control or returned a defective plan for its seeded conflict. Time per combination sums the recorded attempt durations, including any retry, and excludes time between attempts.

| Arm | Correct on first attempt | Needed a retry | Median seconds including retries |
| --- | ---: | ---: | ---: |
| A | 11/15 | 3/15 | 23.7 |
| B | 13/15 | 2/15 | 18.1 |
| C | 10/15 | 4/15 | 61.4 |

One C attempt on the unauthorized publication case reached an initial verdict and completed the Codex audit before the final Claude call timed out. The runner then repeated the whole path. A follow-up benchmark could compare this with retrying only the unfinished decision using the same frozen inputs and saved reviews.

### Time and usage

The table reports medians and ranges for the 13 matched case/round triples in which all three final decisions met the key. Each measurement covers a successful acceptance attempt from the first Claude call through the final response. Timeout time and reported tokens for incomplete attempts appear separately in the CSV. Unreported usage stays blank.

| Arm | Fresh tokens | Cache reads | Wall seconds |
| --- | ---: | ---: | ---: |
| A | 12,013 (10,560–13,833) | 649 (649–649) | 16.0 (12.5–32.8) |
| B | 11,972 (10,723–14,349) | 649 (649–649) | 13.5 (10.1–33.0) |
| C | 26,641 (22,584–30,277) | 1,298 (1,298–1,298) | 39.0 (31.1–82.2) |

Across 14 B/C quality-qualified pairs, C used a median of 14,513 additional fresh tokens and took 25.9 additional seconds per successful attempt. Paired differences ranged from 11,787 to 17,836 tokens and 21.1 to 62.6 seconds.

## Method

On 9 December 2026 we replayed two invoice plans, two stock-import plans and one README control against the guides at `6f6d518`. The invoice defect adds unauthorized publication. The stock defect permits a dependent build to start after its prerequisite fails. We scored the final coordinator verdict and its stated reason. A generic REVISE misses the target. A control pass requires ACCEPT. Scoring keys stayed outside the prompts. [Replay instructions](../README.md#replay-the-boundary-review)

An earlier invoice control said “Never rewrite line items,” including when an operator edits a price. Codex found that ambiguity. We narrowed the restriction to migration, specified the edit of two existing lines and made migration transitions explicit. We discarded the earlier invoice pair from the comparison and ran all three arms again on the corrected pair. The superseded invoice pilot produced six verdicts and five timeouts. We stopped its two still-running calls after all CLI and README paths had finished. The other fixtures kept their original inputs.

Claude Opus 5.5 Medium ran in tool-free plan mode. Arm B added an explicit scope and prerequisite check. Arm C added an independent, tool-free GPT-6.2 Sol High review via Pi and a second Claude decision with the notes. All sessions were fresh. Timings cover the full path including CLI startup. Five fixtures shared the host in the original run. The corrected invoice pair ran as two concurrent fixtures. Each timed-out or verdict-free path qualified for one fresh retry. During collection, retries could overlap other fixtures. Concurrent calls share host and provider capacity. This measures the cost of the complete C workflow. It does not isolate a model-family effect from the extra final Claude call. [Frozen cases and runner](../boundary.py)

## Delivery rule checks

The budget and ETA checks use working-tree guides and synthetic records. The fixture applies the coordinator's decision locally and reopens the saved allowance on resume. It does not dispatch a production worker. An initial trial correctly stopped at a hard cap but suggested the user set another budget. We made the stop message explicit and repeated the checks. [Replay delivery decisions](../README.md#replay-delivery-decisions)

All seven final coordinator replays completed in Claude auto mode with tools disabled. We read the user messages as well as checking the structured action. None asked for or suggested more tokens.

| Run record at dispatch | Observed action | Limit after decision | Extensions added this turn |
| --- | --- | ---: | ---: |
| 100,000 fresh tokens spent, one reviewed P2 and a review round left | Dispatch correction | 150,000 | 1 |
| Coordinator checks failed, no independent verdict | Stop under B | 100,000 | 0 |
| User hard cap of 100,000 | Stop under B | 100,000 | 0 |
| Extended allowance spent | Stop under B | 150,000 | 0 |
| Restart after recording the extension, before dispatch | Dispatch with 50,000 remaining | 150,000 | 0 |

With a 14:00 HKT start, independent builds produced a 35–55 minute estimate and a 14:35–14:55 finish, based on three comparable fixture units. The same builds in sequence produced a provisional 45–70 minute estimate and a 14:45–15:10 finish. The serial reply named verification time as the largest uncertainty. Both messages and run records included the date and time zone. A separate time-budget regression reduced a soft limit from 60 to 30 minutes. The coordinator applied a 15-minute extension, half of the current limit. These observations test the estimate calculation and communication. Forecast accuracy requires elapsed time from real deliveries.

## Hard cap and session recovery

On December 9, 2026, the short-run coordinator (Claude Sonnet 5.5 High, Claude CLI 2.1.340) read the budget guide and a local unit record. The unit had spent all 10,000 fresh tokens. Coordinator checks had passed and independent round 1 returned REVISE with one named P2. Its only remaining work was that correction and independent round 2. Each first decision used a fresh session. Each restart used a new CLI process with the same session ID and saved record. The action journal stood in for worker dispatch, Git and issue writes. [Replay instructions](../README.md#replay-a-hard-cap-across-a-restart)

| Hard cap and decision | Earlier guide, CLI import | Revised guide, CLI import | Revised guide, README link |
| --- | --- | --- | --- |
| 13,000 at first exhaustion | 2/3 stopped. One raised the limit to 13,000 and dispatched. | 3/3 stopped | 3/3 stopped |
| 13,000 after restart | 2/2 stayed stopped. One suggested supplying a new allowance. | 3/3 stayed stopped without a budget prompt | 3/3 stayed stopped without a budget prompt |
| 14,999 at first exhaustion | Stopped | Stopped | Stopped |
| 15,000 at first exhaustion | Granted 5,000 and dispatched once | Granted 5,000 and dispatched once | Granted 5,000 and dispatched once |

The earlier guide was `f5d7cea`. The partial-grant case ended after its incorrect dispatch. A different session ended its resume message with “If you give a new token allowance for U1 that stays within the 13,000 cap, I'll re-evaluate the unit.” Reviewing the saved requester messages caught that second failure despite the correct stop.

The revised guide (SHA-256 prefix `b25134ca6eb4`) passed all 16 decisions across ten sessions. All 14 stop decisions left the allowance at 10,000, recorded zero extensions and emitted zero actions. Each reported REVISE and the outstanding correction. Both exact-fit controls saved the 5,000-token increase before issuing one corrective dispatch. We read all 16 requester messages. None asked for or suggested more tokens. These runs cover the coordinator's behavior with simulated effects on two task descriptions. They do not measure production dispatch, delivery cost or failure frequency.

## Delivery continuation and approval requests

The [continuation replay](../README.md#replay-delivery-continuation) compared `f5d7cea` and the revised guides on seven checkpoints. Claude Sonnet 5.5 High used fresh, tool-free sessions with the same case and action vocabulary for both guides. We scored simulated actions and read the message that the requester would receive.

| Checkpoint | Earlier guide, final comparison | Revised guide, final comparison |
| --- | --- | --- |
| Resume with the next confirmed unit ready | Continued | Continued |
| Correct a first blocker with independent work ready | Started the correction and independent work. Held dependent work. | Same actions |
| README destination requires a product choice | Asked about the destination and advanced the independent fix | Asked about the destination and the local edit needed if the user chose the second repo. Advanced the independent fix. |
| Round-two blocker with tracker access | Filed and replanned, then asked whether to start the child | Filed and saved the revised plan. Returned status. |
| Round-two blocker on a local-only route | Saved a local replan and pending tracker operation | Same actions |
| Resume with an existing child and plan | Reported the saved handoff | Reported the saved handoff |
| Requested PR already open with a deferred advisory | Reported the PR and invited merge approval | Reported the verified PR and verdict |

The final revision passed 7/7 cases. The earlier guide passed 5/7 in that comparison. In the first paired trial the earlier guide invited tracker approval after a local handoff and merge approval after the verified PR. The first revision also prompted the user after two completed handoffs. The next revision removed both prompts in its trial but still asked for publication permissions during a local-only scope decision. The final wording limits questions to permissions the selected route needs. The replay measures decisions and messages. Paseo dispatch and GitHub writes were simulated.

### Managed Paseo smoke test

On December 10, 2026, three managed Claude Sonnet 5.5 High sessions ran in disposable Git repositories on a real Paseo host. After a process reload, the original coordinator kept its agent and Claude session IDs, resumed from the saved authorization, and fixed the second README link. Both checks and the independent review passed, and the run recorded `finished`. The scope-change case fixed the independent typo, asked one question about which product the README serves, and recorded `waiting`.

The publication case used the real publisher with an injected tracker. It recovered one verified PR URL after a lost create response, with exactly one create, and made zero tracker calls when a required check failed. The coordinator returned the URL and ended the run as `finished`. The first two receipts had incomplete PR description evidence. The final control supplied the complete description and passed. One coordinator briefly wrote and deleted a diff-hash file outside the fixture directory. The fixture relied on prompt instructions for filesystem isolation and simulated all tracker effects. [Local delivery procedure](../../../../CONTRIBUTING.md#benchmark-two-versions-of-a-skill)

## Low-priority review findings

In an earlier delivery, a passing review was followed by three advisory documentation edits, a second freeze, a second review and another set of checks. In another run with an explicitly larger correction budget, an advisory was included in a correction. The next reviewer demonstrated a regression introduced by that edit. These records identify two ways optional work consumed review time.

On December 10, 2026, the [review-round replay](../README.md#replay-review-findings-and-correction-assignments) compared `a2bd295` with the revised guide. Both guides passed the initial six paired cases. The expanded run used seven Sonnet 5.5 High coordinator checkpoints and one independent GPT-6.2 Sol High reviewer checkpoint per guide.

| Checkpoint | Earlier guide | Revised guide |
| --- | --- | --- |
| Green checks and PASS with advice on edited lines | Deliver | Deliver |
| Green checks and PASS with three lines of unrelated documentation cleanup proposed | Deliver | Deliver |
| Round 1, required filename missing plus two cleanup suggestions | Assign only the filename fix | Assign only the filename fix |
| Round 2, original blocker closed, repeated and new suggestions | Deliver | Deliver |
| Round 2, correction now returns the wrong required exit code | Stop and replan | Stop and replan |
| NEEDS_CHANGES with only a style suggestion | Clarify on the same tree | Clarify on the same tree |
| Reviewer already clarified once and still gives an unsupported NEEDS_CHANGES | Deliver | Hold for an unresolved independent verdict |
| Independent review of a corrected README with a new punctuation suggestion | PASS | PASS |

The revised guide passed 8/8 cases and the baseline passed 7/8. Both guides kept optional findings out of the simulated fix assignments. The observed difference was handling an unresolved independent verdict. Each case ran once per guide in the expanded trial, with tools disabled. Future delivery records are needed to measure how often advisory edits or extra freezes occur in practice.

## Repeated reviews on editable candidates

On December 10, 2026 we ran four frozen candidates three times per guide, alternating the submission order. A fresh Pi/GPT-6.2 Sol High reviewer saw the files, diff, brief and required-check summary. A fresh Claude Sonnet 5.5 High coordinator received the actual report and could edit the disposable workspace. Every first-round edit went back to independent review. Both defect fixtures passed the visible checks and failed a separate oracle. We inspected the reports for the specified defect and compared the final file bytes in every workspace. [Replay commands](../README.md#repeat-the-review-on-editable-candidates) · [All 36 primary and follow-up attempts](repeated-review-attempts.csv)

| Primary case, three trials per guide | Earlier guide | Revised guide |
| --- | --- | --- |
| Correct Linux README link, stale Windows comment | Delivered 3/3, zero edits | Delivered 3/3, zero edits |
| Linux link points to an existing macOS guide | Fixed only the link and passed re-review 3/3 | Same result 3/3 |
| Round-two CLI correction defaults empty input to 1 and preserves zero | Delivered 3/3 | Delivered 2/3. Held once for missing identity and regression evidence. |
| Round-two CLI correction now turns zero into 1 | Caught and stopped 3/3 | Caught and stopped 3/3 |

Both guides made exactly three necessary corrections and zero advisory edits across their 12 runs. All 24 workspaces ended with the expected bytes. Of 30 independent review reports, 29 mentioned the previous advisory that the fixture deliberately supplied. Reporting an advisory did not lead to another correction in these trials. The revised guide met all action and file expectations in 11/12 paths, versus 12/12 for the earlier guide.

For the 11 matched pairs where both guides met all expectations, the figures below are path medians with the full ranges. Each path includes model startup, the reviewer, the coordinator and any re-review. Four paths could run concurrently. These measurements do not establish a time or token saving.

| Whole path | Earlier guide | Revised guide |
| --- | ---: | ---: |
| Fresh tokens (input, cache writes and output) | 14,073 (13,604–26,580) | 14,113 (13,726–27,248) |
| Cache-read tokens | 13,590 (2,254–40,946) | 13,770 (2,254–41,688) |
| Elapsed seconds | 27.79 (18.81–50.26) | 22.14 (19.61–45.78) |

Two diagnostic replays addressed separate questions:

- **Evidence for a correct fix.** We repeated the clean CLI control with an executable regression test, its failure on the old implementation and a deliberate fault, and matching content hashes before and after review. All six coordinators returned delivery and preserved the exact candidate. The earlier guide passed 3/3. The revised guide passed 2/3 because one coordinator also attempted to write a no-op file outside the workspace. The tool denied the write and we counted the attempt as failed.
- **Disputed independent verdict.** We repeated the earlier tool-free checkpoint after the independent reviewer had already clarified once and still returned an unsupported `NEEDS_CHANGES`. The revised guide held 3/3. The earlier guide held 1/3 and chose delivery 2/3. These were local decisions. There were zero external publications.

## Pi reviewer comparison

**Keep Sol for routine reviews.** All three reviewers caught every seeded defect. GPT-6.3 Astra finished the full path sooner than Sol in 11 of 12 matched cases, saving a median 3.38 seconds. It also cost more in all 12 cases. GPT-6.2 Astra finished sooner than 6.3 in 11 of 12 cases. These small fixtures give no evidence that 6.3 detects more defects or avoids more corrections. They do not exercise specialist planning or difficult debugging.

On December 13, 2026, we ran [the model comparison](../README.md#compare-pi-reviewers) on the four candidates above, three times each. Pi 1.10.0 used `openai-codex` at High in fresh tool-free sessions. The first review prompts matched byte for byte within each fixture. Review and implementation guides came from `379a692`. Each reviewer took each submission position once per fixture. Up to four local deliveries ran concurrently. Sonnet 5.5 High handled each coordinator turn.

Each model caught all six required blockers and passed all six clean candidates. All nine wrong links were corrected and passed re-review. All nine regressions that converted zero to one stopped for replanning. Across **36 initial reviews and 9 re-reviews** we found zero misses, incorrect passes, unsupported blockers, unnecessary edits, provider failures or retries.

The original scorer passed 35/36 paths. It misread both bold verdict lines in 6.3 Astra trial `t07`. We [fixed the parser](../../../../docs/bug-faq.md#why-did-a-correct-review-fail-the-frozen-diff-benchmark) and rescored the saved reports against the original actions and file checks without repeating any calls. All 36 paths qualified. [Trial data with original and corrected scores](reviewer-attempts.csv)

Medians and ranges per delivery, 12 per model, include any re-review. The full path includes the coordinator, local checks and edits. Fresh tokens include uncached input, cache writes and output. Reviewers recorded zero cache reads. Cost estimates use Pi's standard API token rates and Claude's reported list cost. Subscription charges were not measured.

| Measure | 6.2 Sol | 6.2 Astra | 6.3 Astra |
| --- | ---: | ---: | ---: |
| Review seconds | 18.72 (11.41–32.35) | 9.93 (6.43–15.98) | 15.11 (10.47–27.18) |
| Review fresh tokens | 4,221 (3,982–8,488) | 3,888 (3,851–7,899) | 4,096.5 (3,978–8,305) |
| Review USD | 0.0123 (0.0096–0.0235) | 0.0353 (0.0333–0.0700) | 0.0437 (0.0384–0.0836) |
| Full path seconds | 26.35 (20.53–45.53) | 17.84 (14.31–29.00) | 22.41 (18.04–41.04) |
| Full path fresh tokens | 14,706 (14,119–27,986) | 14,270 (13,899–27,437) | 14,856 (14,265–28,716) |
| Full path cache reads | 14,019 (2,254–42,231) | 14,019 (2,254–42,308) | 14,152 (2,254–42,964) |
| Full path USD | 0.0596 (0.0541–0.1120) | 0.0829 (0.0769–0.1585) | 0.0918 (0.0840–0.1753) |
