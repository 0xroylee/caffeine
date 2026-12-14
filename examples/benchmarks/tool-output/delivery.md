# Bounded output on two real Coffee Bean fixes

On December 13, 2026, all eight implementations passed independent checks. Median estimated model cost fell **19.3%** with the skill guidance. That falls just short of the 20% target. Keep bounded output opt-in. Four matched pairs in one package cannot establish a general saving.

## What the builders did

We [replayed](README.md#replay-real-code-changes) two changes from Coffee Bean issue #96 at `52e9ef5`, the parent of `fd36c14`. The verification fix had to collapse duplicate mismatch messages while preserving distinct evidence in order. The journal fix had to skip unchanged unkeyed writes, retain keyed receipts and reject saved non-worker roles.

Each task ran twice per variant. A used the implementation assignment from `379a692`. B added the [bounded-output instructions](../../../automation/coffee-bean/skills/deliver-task/SKILL.md#bounded-output) and the matching report guidance. Pi 1.10.0 ran GPT-6.2 Sol at low effort in fresh archives with read, edit, write and shell tools. There was no output filter, plugin, delegated work or programmatic token cap. Each wave ran one A and one B on different tasks. The order per task reversed for the second pair.

## Measured usage

Each value is the median (range) of four builder sessions. All [eight records](delivery-results.jsonl) include work on failed commands, follow-ups and corrections. Fresh input includes cache writes. Total tokens include cache reads and output. Pi estimated USD at $2 per million fresh input, $0.10 per million cache reads and $10 per million output. This subscription route has no per-run invoice.

| Per session | A · Original | B · Bounded |
| --- | ---: | ---: |
| Fresh input | 41,765.5 (28,469–43,627) | 28,148 (20,543–35,627) |
| Cache reads | 90,368 (67,584–143,872) | 68,736 (61,696–160,768) |
| Output | 1,992 (1,818–2,650) | 2,078 (1,893–2,217) |
| Total tokens | 134,148 (112,984–174,991) | 103,464.5 (84,335–189,404) |
| Estimated USD | 0.11063 (0.09783–0.11591) | 0.08927 (0.06822–0.09684) |
| Wall seconds | 120.68 (106.60–137.79) | 102.57 (96.15–109.74) |

Across four sessions per arm, total tokens fell from 556,271 to 480,668 (13.6%). Estimated cost fell from $0.4350 to $0.3436 (21.0% in aggregate). B cost less in all four pairs. In one journal pair it consumed 39.1% more total tokens because of additional cache reads.

## Correctness and limits

The historical tests failed on the original code and passed with the original fixes. For each independent check we copied only the two assigned files into a clean archive, rebuilt the CLI, checked TypeScript, ran all 11 route test files and replaced the builder’s test file with the upstream file for the withheld tests. Each patch passed 109–111 route tests and targeted lint. All 12 withheld test executions passed. Running the added tests against the unfixed code produced 21 failures across 22 added cases. The remaining test covered keyed receipt behavior that already worked. We inspected diffs for scope, verified that the existing tests were unchanged and checked each final report against the saved passing log.

Both groups already used log files and selective reads. Local temporary directories under the package caused some CommonJS test fixtures to load as ES modules. Builders recovered within their sessions. Pi recorded eight tool errors in A and five in B, including development-time failures. No session timed out or required a provider retry. Wall time includes debugging and test runs. It excludes setup and independent grading. Concurrent work and different recovery paths limit timing comparisons.

The trial measures the assignment received by a builder. It does not measure coordinator handoffs, full PR delivery, independent reviewer model usage or other project types. The earlier [log trial](results.md) controlled what the verifier saw directly, so its 39.2% preview saving measures a different intervention.
