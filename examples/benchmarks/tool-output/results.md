# Searching verification logs reduced estimated cost

On December 13, 2026, local context-mode search cut median estimated model cost by **66.9%** against an eager RTK read and **45.5%** against a 2,000-token preview. All 45 live Pi sessions reached the correct verdict on their synthetic task. Search beat the 20% cost target. Its latency advantage was inconclusive.

Keep search available as an experiment for large logs with known identifiers. Keep Coffee Bean defaults unchanged until the comparison transfers to a different project type. The baseline here reads the supplied artifact eagerly. A verifier that already runs a targeted grep may spend considerably less.

## Matched comparisons

The [replay](README.md) used Coffee Bean revision `379a692` plus this benchmark. Each table cell shows the median and range across **12 matched triples** with no errors or retries. The same five tasks ran three times in rotating order. Three triples were excluded as detailed below.

| Per verification | A · RTK read | B · Bounded | C · Search |
| --- | ---: | ---: | ---: |
| Estimated USD | 0.0174524 (0.015424–0.032082) | 0.010603 (0.007200–0.014092) | 0.005777 (0.003578–0.0143852) |
| Wall seconds | 9.83 (7.34–11.39) | 10.48 (8.36–12.92) | 9.57 (7.01–15.34) |
| Fresh input tokens | 7,785 (7,127–15,321) | 4,521 (2,917–6,143) | 2,333.5 (1,249–6,378) |
| Cache reads | 3,456 (0–7,424) | 2,560 (0–5,120) | 0 (0–3,840) |
| Output tokens | 115 (92–144) | 126.5 (106–155) | 118 (90–146) |
| Total tokens | 15,056 (7,244–15,465) | 7,003 (5,565–8,858) | 2,444.5 (1,366–8,480) |
| Retrieval calls | 1 (0–2) | 2 (1–2) | 2 (1–4) |

Search cost less than A in all 12 comparisons and less than B in nine. It finished faster than A in six. With three matched debugging cases, search consistently retrieved the needed evidence and finished faster. On the two matched clean reviews it took a median 14.59 seconds versus 10.05 for A and 9.88 for B. These small samples cannot establish a general speedup.

The search view took 157 ms to prepare (151–168 ms), including 11 ms for indexing (10–12 ms). Each search session used its own SQLite FTS5 database. The first browser retrieval omitted the banner result. The verifier consulted the original trace and found both the HTTP conflict and the stale banner. B's largest measured view was 1,985 tokens.

## All attempts and exceptions

All [45 session records](results.jsonl) include the final answers. Across 90 scored checks, there were **zero missed blockers, unsupported blockers, unverified findings or incorrect verdicts**. The brief supplied exact identifiers and two explicit checks per task. These results cover verification of 300-line artifacts. They do not measure whole deliveries, discovery of unspecified defects or automatic query selection.

| Arm | Sessions | Fresh input | Cached input | Output | Searches + original reads | Seconds | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 15 | 151,245 | 58,624 | 1,790 | 0 + 15 | 148.383 | 0.3262524 |
| B | 15 | 66,775 | 33,280 | 1,915 | 0 + 23 | 156.039 | 0.1560280 |
| C | 15 | 40,316 | 14,080 | 1,891 | 15 + 22 | 156.587 | 0.1009500 |
| Total | 45 | 258,336 | 105,984 | 5,596 | 15 + 60 | 461.009 | 0.5832304 |

Pi reported subscription usage. Dollar figures apply its API rates of $2 per million fresh input tokens, $0.10 per million cached tokens and $10 per million output tokens. Actual subscription charges cannot be inferred from these figures. Time includes the measured work of failed attempts and excludes gaps between runs.

- In slot 27, Pi recovered from a WebSocket error during the baseline build case. Its recorded usage and full elapsed time remain in the totals.
- In slots 28 and 31, an npm rollback removed the temporary context-mode installation before the review and test sessions started. Restoring the same pinned packages allowed both sessions to run after the scheduled sequence. The original setup attempts took 38 and 33 ms. No model requests were issued by those attempts.

Including these three recovered sessions changes the median estimated saving for C against A to **64.0%**. The primary comparison excludes all three affected triples to preserve ordering and match tasks.
