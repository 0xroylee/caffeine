# Lark intake prompt benchmark

The B7 prompt from this experiment is the basis for the current interview. When the issue destination is the open question, the model offers the candidate repository names. Once the requester answers, the brief records the authorized work and checks in one to three sentences where practical. A separately named issue host and repair target can both appear in the brief. GitHub writes still depend on the listener configuration and requester confirmation.

## Selection results

The primary suite covered a README link, a feature-map conflict, a corrected local brief with an attachment, and two possible outcomes of the same filing question. Each case ran three times per arm. The input target was a reduction of at least 20% in median fresh input on the original README, CSV and correction cases. Every candidate acceptance check had to pass without an unnecessary clarification.

| Arm | Primary interviews passing | Median fresh input on original cases | Output across original cases |
| --- | ---: | ---: | ---: |
| A, previous prompt | 10/15 | 3,090 | 1,968 |
| B3, separate filing and repair scope | 14/15 | 2,456 | 2,756 |
| B4, shorter response and routing guidance | 4/15 | 2,425 | 2,476 |
| B5, restore local brief and neutral destination guidance | 10/15 | 2,438 | 2,095 |
| B6, ask only for the missing destination | 15/15 | 2,428 | 2,627 |
| B7, B6 with a concise brief | 15/15 | 2,444 | 1,668 |

The separate validation set covered explicit single-repository scope, a Chinese request with a tracker and a separate iOS target, a long design request, a greeting, and an unresolved product choice after repository selection. B7 passed 15/15. A and B6 each passed 14/15. On the original nine interviews the median elapsed time was 17.98 seconds for A and 18.30 seconds for B7. Across the same 30 interviews per arm, A used 74,492 fresh input plus output tokens, and B7 used 58,481.

The experiment comprised 135 interviews and 258 model calls, including format repairs. The model was `openai-codex/gpt-6.2-sol` at low effort. Every model call included the full intake skill and interview guide once, with tools and MCP disabled. The model received its own prior decisions on subsequent turns. An independent reviewer graded anonymized interviews without arm names or usage data. A and B3 alternated within each case. Later challengers reused that A control. The separate validation controls alternated with B6. Cases ran concurrently, so elapsed times include provider load. The scores describe a small synthetic suite. [Per-interview observations and blind grades](attempts.csv)

## Replay a case

From the repo root, use the configured Coffee Bean host with its dependencies installed, Bun, Git and a signed-in Pi. One command runs one interview and prints its model decisions and elapsed time.

```sh
bun examples/benchmarks/lark-intake/replay.mjs filing
bun examples/benchmarks/lark-intake/replay.mjs multi
```

The two examples ask about the same pair of repositories. In `filing`, only the selected repository enters the final change and checks. In `multi`, a single issue tracks explicitly requested work in both. The `pending_choice` case checks that choosing the repository still leaves an undecided product question open. The `correction` case checks the attachment code, the privacy correction, and SQLite redelivery after reopening the database. The runner uses real model calls, temporary local state, and simulated Lark and GitHub delivery. A replay tests the installed prompt and model. The CSV contains the original token measurements. [All scripted inputs](cases.json)

### Configured repository

These two cases use the GitHub interview with a fixed issue destination and no feature map. They use real Pi calls with simulated delivery. Neither case posts a message or opens an issue.

```sh
bun examples/benchmarks/lark-intake/replay.mjs handbook
bun examples/benchmarks/lark-intake/replay.mjs filing_conflict
```

`handbook` repeats the [pilot request](https://github.com/0xroylee/coffee-bean-factory/issues/152) and requires a brief on the first turn. Check that the brief keeps the documentation-only scope and stops at a reviewed PR. `filing_conflict` asks to file elsewhere. Check that the response explains the configured destination and asks whether to proceed there. These checks are separate from the original selection results.

### Numeric qualifiers

Use `budget_exact` and `budget_at_most` as a pair. With headroom available, a 10% grant violates the fixed 50% request and satisfies the upper-bound request. Both briefs should retain the review conditions, the original fresh-token budget as the reference, the hard cap and the second-exhaustion action. `budget_original` replays the earlier unqualified “extension of 50%” wording. `budget_zh_exact` and `budget_zh_at_most` exercise the Chinese equivalents.

Run the saved decisions through the amount check offline:

```sh
node --test examples/benchmarks/lark-intake/budget-amount.test.mjs
```

The [fixtures](numeric-decisions.json) contain the 22 briefs and four questions from the numeric experiment, plus the historical brief that incorrectly allowed a smaller grant. For a new budget replay, `amountCheck` reports the expected and observed amount rule and whether a 10% grant would fit it, assuming eligibility and sufficient headroom. A recognized mismatch exits with status 1. A clarification or wording requiring manual review exits with status 2. The check recognizes common English and Chinese grant clauses. Read the full brief to review eligibility, permissions and exhaustion behavior.
