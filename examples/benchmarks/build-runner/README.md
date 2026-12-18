# Build-only Benchmark runner

This example runs one Codex builder session per trial and scores its changes with tests from the merged commit. Target tests are the hidden tests that fail or are missing at the starting commit and pass at the merge. The score is the percentage of target tests passing; missing tests fail, so a builder that changes nothing scores 0. Regressions are tests that passed at the start but no longer pass; they count as defects and prevent a first pass. Builder failures, timeouts, token caps and changes to watched state score zero.

## Setup

On Apple silicon macOS, install Node 24, Bun 1.4.4 and Git, and sign in to Codex. Harvest a suite of merged Caffeine PRs, then run:

Setup and every trial use `bun install --offline --frozen-lockfile`. First warm Bun's cache by running `bun install --frozen-lockfile` at the workspace root (`automation/caffeine` for older revisions) at each case's starting commit (or once for each distinct starting lockfile). A `setup command failed` rejection can mean the offline cache is missing packages; warm it for that commit and rerun setup.

```sh
node examples/benchmarks/build-runner/setup.mjs --suite-repo /absolute/path/to/suite-repo --suite own-fixes --source /absolute/path/to/caffeine --out /absolute/path/to/runner
```

Setup prints accepted and rejected cases. Remove rejected cases from the suite before running it. Rerun setup if the runner reports missing or stale targets. Pass `/absolute/path/to/runner/run` to `caffeine bench preview` and `caffeine bench run` as `--runner`. Setup records absolute executable paths because Caffeine invokes the wrapper with an empty environment. `--spend-limit 2000000` optionally caps the total recorded spend before a new call starts.

Codex uses its workspace-write sandbox with network access disabled; it denies writes outside the copy and scratch. The runner checks its config, case file, source refs, and trial folder outside the copy and scratch for changes. Changes there score zero. The copy has no remote; do not push or open a PR. User skills in the Codex home remain visible. Each call stops after 150,000 observed fresh tokens or at its deadline; one request can cross the cap before its usage arrives. Logs and a `calls.jsonl` ledger are stored in the output directory. The deadline reserves time for scoring and remains under Caffeine's five-minute limit. Scoring runs in a separate sandbox; product code can still patch the test framework at runtime within that sandbox.

The ledger records a `builder` line immediately after each session and a separate `scored` line when scoring finishes. Sum `freshTokens` from `builder` lines to calculate spend; scored lines contain no token count.

Run local stand-in checks with `node --test examples/benchmarks/build-runner/`. This example targets the Caffeine repository and the macOS setup above. Other repositories, platforms and malicious operator configuration are outside its scope. Three cases and two samples cannot establish general quality.

## Real run

On 2026-12-17 we ran one standalone comparison in a disposable copy of this repository. The builder was Codex CLI 0.177.4 on `gpt-6.1-terra` at high effort, and the suite was three harvested PRs with two samples per version. That made 12 runner calls through `caffeine bench preview` and `caffeine bench run`. One earlier test call on #155, outside the evidence, scored 25. The evidence and logs are stored outside the checkout and are not committed.

### Cases

| Case | Change | Hidden tests | Target tests |
| --- | --- | ---: | ---: |
| #100 | Fix four route command follow-ups | 83 | 4 |
| #155 | Use the configured GitHub repository in Lark intake | 30 | 4 |
| #167 | Share tracker selection and delivery setup across Slack and Lark | 24 | 3 |

We rejected these recent PRs:

- #169: two hidden tests fail at the merged commit.
- #172: the fix is the test file itself.
- #178: its tests are outside `automation/caffeine`.
- #165: a 36-second hidden run shortens the builder's time.
- #160 and #175: large changes of 482 and 475 lines.

The stand-in checks confirm that a builder that changes nothing scores 0 on all three cases. A builder that applies the merged fix scores 100 with a first pass.

### Versions

The baseline is the repository's Blueprint. The candidate adds this guidance to the build stage:

> Before editing, find the existing test file closest to the behavior and run only that file to see the current result. Make the smallest change in the module that owns the behavior. Rerun that test file and the package build, and stop when they pass. Do not refactor unrelated code or rewrite tests.

### Results

Each cell lists sample 0, then sample 1. "Targets" counts target tests passing after the builder stopped. A builder that reaches its deadline scores 0 even when some targets pass. The deadline was about 222 seconds for #100 and #167 and about 251 seconds for #155.

| Case | Version | Score | Targets | Regressions | Fresh tokens | Builder time | Deadline hit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| #100 | baseline | 0, 0 | 3/4, 2/4 | 0, 0 | 80,537, 67,455 | 222.0 s, 221.9 s | both |
| #100 | candidate | 0, 50 | 3/4, 2/4 | 0, 0 | 77,375, 62,338 | 222.1 s, 165.3 s | sample 0 |
| #155 | baseline | 25, 0 | 1/4, 0/4 | 0, 0 | 82,328, 74,098 | 214.4 s, 222.5 s | none |
| #155 | candidate | 0, 25 | 0/4, 1/4 | 0, 0 | 49,617, 46,098 | 75.9 s, 69.8 s | none |
| #167 | baseline | 0, 0 | 0/3, 0/3 | 0, 1 | 73,948, 69,167 | 222.3 s, 222.3 s | both |
| #167 | candidate | 0, 0 | 0/3, 0/3 | 1, 1 | 45,198, 47,532 | 95.7 s, 144.2 s | none |

| Version | Mean score | First passes | Targets passing | Fresh tokens | Builder time | Process time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| baseline | 4.17 | 0 of 6 | 6 of 22 | 447,533 | 1,325.4 s | 1,412.7 s |
| candidate | 12.50 | 0 of 6 | 6 of 22 | 328,158 | 772.9 s | 858.3 s |

No call reached the 150,000-token cap; the largest used 82,328. The 12 calls used 775,691 fresh tokens and took 38 minutes.

`caffeine bench compare` accepted the evidence's runner and suite hashes and its 12 rows. It then rejected the comparison with `Quality or per-case efficiency regression: pr-100-fix-four-route-command-follow-ups sample 0.` because no trial passed first time. Caffeine would not promote this candidate.

### What the numbers show

- Neither version solved a case. Caffeine's comparison rejects both because promotion requires every trial to pass first time.
- The candidate used 27% fewer fresh tokens and 42% less builder time. It finished before the deadline in five of six trials; the baseline did so in two of six.
- Both versions got the same number of target tests passing: 6 of 22. The candidate's higher mean score comes from finishing in time, not from fixing more tests. The baseline reached 3 of 4 and 2 of 4 targets on #100 but hit the deadline both times, so it scored 0.
- The candidate broke a passing test on #167 in both samples. The baseline did so once, in a trial that hit the deadline.

### What they don't show

- Three cases with two samples each cannot establish general quality or a reliable difference between versions. Scores vary widely between samples of the same version.
- The deadline set the result: five of 12 trials hit it. Each call must finish within Caffeine's five-minute limit. A longer time budget could change both versions' scores.
- The hidden tests are the only measure. No model judged the changes, and a change that passes the tests may still be wrong in ways they don't check.
