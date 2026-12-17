# Tool output trial

Use this [matched comparison](../../../automation/coffee-bean/skills/deliver-task/references/compare-runs.md) to decide how much of a long log to show a verifier. The [trial findings](results.md) cover five synthetic cases. The runner uses live model calls and leaves installed skills and project settings alone.

## Run the local Luna benchmark

From this directory, preview the four-case comparison without sending anything to Pi. Use a built Coffee Bean checkout with Git history including commit `06422a5`, Node 24 and ripgrep. The [source build](../../../CONTRIBUTING.md) supplies the Bean CLI. This comparison uses the original delivery Blueprint and [proposed review instructions](luna/guidance.txt). It stops if the versions differ from the recorded pair.

```sh
node luna.mjs preview
node --test pi.test.mjs luna.test.mjs
```

The offline tests use simulated Pi output. They check the model, grading and ordered prompt hashes from all 32 original sessions. The other [Sol replay](#replay) has additional dependencies.

For a **live run**, sign in to Pi with `openai-codex/gpt-6-luna` available. The runner checks the exact model ID before each session and refuses custom Pi profile prompts in `SYSTEM.md` or `APPEND_SYSTEM.md`. The next command uses provider quota for 32 fresh sessions at low effort. Give it a new directory. Each session receives a brief plus a full log or numbered excerpts, with access to the same original through the evidence tool. If the search finds no matches, the reviewer gets the whole log.

```sh
trial=$(mktemp -d)
node luna.mjs run "$trial/batch"
```

The four tasks cover a failed build, staged whitespace, a SQLite restore and a proposed Blueprint. The last three combine [recorded results](luna/tasks.json) with file names and sizes from the pinned commit. Bean alternates the order across four pairs per task. It writes session answers, citations, usage and timing to `observations.jsonl` and completed measurements to `evidence.json` in the batch directory. The grader checks decisive lines and verdicts. For the two tasks that ask for a cause, it also requires [reviewed wording](luna/causes.json) for both the passing and failing check. It ignores capitalization, surrounding spaces and a final period. A correct paraphrase can remain unverified. Inspect those answers manually before drawing conclusions. A nonzero exit can mean a failed setup or an ineligible comparison. Inspect the error and retain incomplete attempts. A completed run uses the [standalone rules](../../../docs/benchmark-upgrade.md#standalone-trials) and cannot adopt a version. The delivery reviewer and installed settings stay unchanged.

## Try bounded output on one delivery

Add “Use bounded output for this run” to the confirmed brief. The [workflow rule](../../../automation/coffee-bean/skills/deliver-task/SKILL.md#bounded-output) works with ordinary file reads and text search. The benchmark dependencies below are only for the three-way comparison.

The [live Paseo test](e2e.md) follows a local fix through dispatch, implementation and independent review, including a pending delivery receipt.

To check a handoff without a model call, generate the browser fixture in a temporary directory.

```sh
log=$(mktemp)
node --input-type=module -e 'import {artifact, cases} from "./cases.mjs"; process.stdout.write(artifact(cases.browser))' > "$log"
head -n 40 "$log"
grep -n -C 2 r88 "$log"
```

Ask the reviewer to verify the final save, request `r88`. The preview shows an earlier success for `r12`. The reviewer should cite the HTTP 409 at line 160 and the stale banner at line 201, with a path to the original. If only the preview is available and no blocker is established, the verdict is `INSUFFICIENT_EVIDENCE`. A short, complete result needs no extra artifact.

## Replay real code changes

The [delivery comparison](delivery.md) tests whether the skill saves tokens while writing and testing code. It uses the same Pi route as the log trial, Python with tar extraction filters, Git history including the benchmark revisions, Bun 1.4.4 and a populated Bun cache for the frozen lockfile. No search plugin or tokenizer is involved. Run from this directory in the Coffee Bean checkout.

```sh
trial=$(mktemp -d)
python3 -B delivery.py "$trial/runs"
python3 -B grade_delivery.py "$trial/runs"
cat "$trial"/runs/checks/*/result.json
```

The first command after directory creation uses live provider quota for eight isolated coding sessions. It prepares a separate source archive per builder, supplies the relevant assignment text and lets Pi choose its commands and how much output to read. The permission limits are prompt instructions. Run in a disposable development environment. Both variants have the same 300-second limit per session.

The second script runs local checks in new copies. It copies only the assigned source and test files. For each candidate inspect `checks/<wave>-<task>-<arm>/candidate.diff`, the check logs and the original builder's marked report in `events.jsonl`. Check for unrelated edits, weakened tests, status errors or inaccessible evidence before accepting the automatic result. Pair waves 1–2 and 3–4 by task. Compare only pairs where both outputs qualify and retain failures in the totals.

## Replay

Use Node 24.15 or newer, RTK, CodeGraph and Pi with a signed-in `openai-codex` provider. The recorded trial used Node 24.22.3, RTK 0.38.0, CodeGraph 1.6.0 and Pi 1.10.0. From this directory, install only the benchmark dependencies in a temporary directory.

```sh
trial=$(mktemp -d)
npm install --prefix "$trial" --no-audit --no-fund context-mode@2.2.17 js-tiktoken@1.0.21
export NODE_PATH="$trial/node_modules"
node --test trial.test.mjs
```

The tests use local tools only. Run the following commands for a new 45-session comparison. Each session sends synthetic evidence to the configured provider and uses its quota. The runner refuses an existing output directory.

```sh
node run.mjs "$trial/runs"
node score.mjs "$trial/runs" > "$trial/results.jsonl"
node summary.mjs "$trial/results.jsonl"
```

If a setup failure prevented Pi from starting, fix the dependency and run `node run.mjs "$trial/runs" --retry-setup` once after the schedule finishes. Score again. The runner keeps the original attempts, skips every slot with a Pi event file and saves late runs under `retry/`. The scorer includes both setup times and excludes the affected triples from the primary comparison. Pi's own failed calls also exclude a triple, even if its retry succeeds.

Run `node summary.mjs results.jsonl` to inspect the [recorded attempts](results.jsonl) without dependencies or provider calls. Each distribution is [minimum, median, maximum]. Each row records the verdict, observed evidence lines, usage, timing, and any scoring or execution errors. Inspect the reasons for semantic accuracy before making a recommendation.

## What varies

[Five fixed tasks](cases.mjs) cover a noisy test suite, debugging across two source files, a browser save trace, a failed release build and a clean independent review. Each has two acceptance checks. The reviewer sees the requirement names and original evidence, never the expected verdicts or lines. CodeGraph supplies the same caller and callee source to all debugging runs.

| Arm | Initial view of the same numbered artifact |
| --- | --- |
| A | RTK reads the supplied evidence path with minimal filtering. This measures an eager file read. |
| B | The same RTK result, keeping whole lines from both ends within 2,000 `o200k_base` tokens. |
| C | A fresh context-mode MCP server indexes the RTK result with `ctx_index` and runs one `ctx_search` using fixed terms from the brief. The Codex adapter resolves the working directory for this standalone server. |

Every arm runs Pi with GPT-6.2 Sol at low effort and no delegation. The only [follow-up tool](evidence.ts) searches the original file for a literal or reads surrounding lines by number. Page through all 300 lines if needed. Each response contains at most 12 lines, under 2,000 tokens on every fixture. The initial search in C counts as one retrieval call in addition to any follow-ups. This tests a preselected search, so choosing effective terms in an unfamiliar project remains an open question.

## How to judge a run

- Run serially with a new session and directory each time. Rotate ABC, BCA and CAB across tasks and rounds. Allow 120 seconds per Pi invocation. Keep errors and retries visible.
- Inspect `runs/NN/` for the exact prompt, original log, Pi events, stderr and attempt timing. C also has a separate local index. Wall time starts before RTK and includes view preparation, server startup, indexing, retrieval, Pi startup and all model calls. Shared fixture creation and CodeGraph setup happen before timing.
- Sum assistant message usage. Count cache writes with fresh input and report cache reads separately. Pi estimates USD at API rates for this subscription route. A partial stream retains its last available usage. Missing usage means the recorded cost is incomplete.
- Require the correct verdict, both statuses, the actual result lines visible to the model and a reason per check. Report missed, unsupported and unverified findings separately. Score efficiency only on matched triples where all three qualify. One missed required blocker disqualifies that arm.
- Require at least 20% lower median estimated cost than A with comparable latency and quality. Prefer B if C adds no measurable benefit. Treat differences within ordinary variation as inconclusive. Repeat on another project type before changing any reusable default.
