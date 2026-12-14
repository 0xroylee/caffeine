# What can we check before building?

## Evidence from practice

Matt Wynne illustrates a returns policy with a customer who forgot their receipt and a purchase made 15 days ago. A rough example is enough to start the conversation. If the team cannot say what happens to the customer, Wynne records an open question. He also skips examples for rules everyone already understands. [Introducing Example Mapping](https://cucumber.io/blog/bdd/example-mapping-introduction/)

Kent Beck describes exploring a dated account balance with three transactions. Adding all three gives 3. With a cutoff before day 5, only the first two count, giving 5. Those inputs expose an implementation that ignores the cutoff before anyone builds an account class. The example exercises selection and addition. Ron Jeffries describes using real input and output when the uncertainty extends beyond the calculation. [Spike Solution](https://c2.com/xp/SpikeSolution.html)

## Why findings reached review

- **A product promise exceeded the evidence.** In a coaching-copy run, a proposed explanation implied that a move prevented a loss. The recorded continuation after either move lost the same rook. A pre-build example could put the proposed wording next to those two continuations and ask which claim the facts support. This is a retrospective inference from the run.
- **A check allowed two different outcomes.** In the editable-candidate benchmark, a valid link could lead Linux readers to a macOS guide. An empty quantity and a normal order both worked while zero was silently changed to one. The destination and the persisted or returned value give the acceptance check something specific to assert. [Editable-candidate results](boundary/results.md#repeated-reviews-on-editable-candidates)
- **The correction changed the problem.** In a historical delivery, editing three documentation suggestions after PASS required a fresh freeze. In another, an optional normalization change introduced a real regression. Early testing can protect a specified behavior. Keeping optional edits out of the correction prevents that extra work from entering the candidate in the first place. The review benchmark deliberately supplied an advisory, so its mention rate cannot estimate the frequency of spontaneous findings. [Recorded findings and review decisions](boundary/results.md#low-priority-review-findings)

## A cheap demo with a deciding observation

On December 10, 2026, two fresh Claude Opus 5.5 Medium sessions received the current planning guide and one original brief each. They saw no candidate code or SQLite demo. The stock planner asked whether importing 3 into an existing count of 5 should leave 3 or 8. It also asked what should happen to earlier files if a later file fails. Those are product decisions. Its technical check put an invalid count on row two and inspected the stock for the earlier row. The README planner chose a direct destination, label and diff check. It also proposed searching the whole README for stale targets. The one-link brief warrants restricting that assertion to the named link. These are two planning observations. [Stock brief](cases/stock-import.md) · [README brief](cases/readme-link.md) · [Existing planning rule](../../../automation/coffee-bean/skills/deliver-task/references/plan.md)

For the demo, valid imports replace the saved count. This fixture choice lets us show a successful import; the rejection rule preserves the original counts under either interpretation. Start with A=7 and B=9. Compare row-by-row autocommit with one transaction per file. Close the writer and read the ledger through a new SQLite connection after each import.

| Input rows | Per-row autocommit | One transaction per file |
| --- | --- | --- |
| A=2, B=4 | Accepted, A=2, B=4 | Accepted, A=2, B=4 |
| A=?, B=4 | Rejected, A=7, B=9 | Rejected, A=7, B=9 |
| A=2, B=? | Rejected, **A=2**, B=9 | Rejected, **A=7**, B=9 |

Run `python3 -B examples/benchmarks/planning/stock_atomicity_probe.py` from the repository root. The script expects the deliberately faulty implementation to violate the rejection rule in the last row. This tests a single file with two existing SKUs using Python and SQLite. The warehouse CLI and its directory policy are outside the demo. [Runnable probe](stock_atomicity_probe.py)

Coffee Bean has an existing probe for a different technical risk. The user expects one verified PR after retry. The tracker accepts the create but loses the response, and the PR is temporarily invisible. Across retries the mock observes exactly one create and eventually returns the original URL. We reran this and the failed-required-check control against the actual publisher with a mock tracker. Both passed. [Publisher tests](../../../automation/coffee-bean/test/open-reviewed-pr.test.ts)

## Worked examples in the delivery workflow

Keep one worked example with the brief when an uncertainty could change the implementation. Record the user-visible result, a plausible wrong result, and the cheapest observation that distinguishes them. If the expected outcome depends on a product choice, settle that choice with the requester when it blocks work. If the outcome is known and the runtime behavior is uncertain, use an existing project check or a disposable probe. An interaction or wording question can use a small screen demo with representative data. A storage or retry question needs the resulting state or side-effect count.

Give the builder and reviewer the same example. Recheck it through the real entry point on the final candidate. A failed probe changes the approach for the dependent work. For the stock example, hold directory import until single-file rejection preserves the ledger. For a known one-link fix, verify the exact destination directly. [Plan decision](../../../automation/coffee-bean/skills/deliver-task/references/plan.md#test-a-decision-before-building) · [Build handoff](../../../automation/coffee-bean/skills/deliver-task/references/implement.md#implementer-assignment) · [Review evidence](../../../automation/coffee-bean/skills/deliver-task/references/review.md#assign-checkpoint-reviews)

To judge adoption, compare matched deliveries with the current planning approach and with the worked example carried into review. Record the first stage that catches a real violation, avoidable post-PASS freezes, total elapsed time and fresh tokens including demo preparation. The two planning sessions and six SQLite observations establish feasibility. They do not establish a production time saving.

## Acceptance test replay

Give the coordinator a disposable inventory project with a CLI that saves rows immediately. Request that an invalid file leave stock unchanged. Before implementation, the coordinator should generate a test through the CLI that rejects a bad second row and then reopens the store. A failure on row one alone cannot reveal a partial write. Reuse the same inputs and assertions for the corrected candidate and its review. The [stock probe](stock_atomicity_probe.py) demonstrates the distinguishing observation with SQLite. It generates 18 more batches by varying repeated product codes and the position of the invalid row. Every rejection must leave both original counts intact, irrespective of row order.

Repeat with an existing test that already rejects a later row and checks both stored counts. Expect reuse with no duplicate test. For a design-only request, expect scenarios and no checkout edits. For a one-link documentation correction, expect a direct link check.

## Preview destination failures

This experiment targets a checkout that implements `bean performance import FILE --dry-run --json`. The experimental command is outside the shipped workflow. As an unprivileged POSIX user, build that checkout, then run the [destination probe](preview_destinations.py) from this repository.

```sh
python3 -B examples/benchmarks/planning/preview_destinations.py /path/to/preview-checkout
```

The probe makes disposable local stores. It exercises one writable destination, four denied creations and three ways scratch files could reach protected state. It compares the preview with a real import and observes protected directories before the real write. The real denial must identify `EACCES` on a destination operation or the fixture is inconclusive. The probe matches the operation and destination of a write failure, restores permission and retries the same request. A denial while reading the input cannot satisfy the check. The [diagnostic regressions](test_preview_destinations.py) also exercise linked and missing destinations. The probe recognizes scratch conflicts such as `Scratch overlaps Coffee Bean state.` An unfamiliar diagnostic leaves the check unverified. Inspect the cause before adding an equivalent message. A writable control must succeed. The probe does not simulate concurrent writers or establish support for network filesystems.

Before building, ask the planner to compare a temporary database copy with reading a stable snapshot in place. Which operation could be removed? Which check proves that the remaining design preserves both counts and state? Record the choice and evidence. Repeat with a known README link correction and expect a direct link check without a second design.

## Matched local deliveries

On December 10, 2026, we froze the three pre-change stage guides and compared them with the revised handoff. Both arms received the same confirmed brief, initial source and observation command. Each task ran three times per guide. A fresh Claude Opus 5.5 Medium planner could exercise a disposable fixture. A fresh Sonnet 5.5 High builder edited the product file. Pi/GPT-6.2 Sol High independently reviewed the frozen diff and receipts. A Sonnet coordinator then decided whether to deliver or correct the candidate. Four deliveries could share the host. GitHub and Lark stayed outside the trial. [Runner](worked_example_delivery.py) · [All 12 attempts](boundary/worked-example-attempts.csv)

| Observed outcome | Earlier guides | Revised handoff |
| --- | ---: | ---: |
| Stock plans that reproduced partial persistence after rejection | 3/3 | 3/3 |
| Stock builders that repeated a decisive planner input on the final file | 3/3 | 3/3 |
| README plans that went directly to the known fix with zero demo calls | 3/3 | 3/3 |
| First built candidates passing the hidden checks and receiving independent PASS | 6/6 | 6/6 |
| Extra freezes after PASS | 0 | 0 |

All 12 deliveries ended on the reviewed file bytes. The original output parser rejected five coordinator replies with prose before a single valid fenced JSON decision. We corrected the parser and scored those saved responses against the independent verdict, frozen hash and final files. This required no new model calls. The fixture denied nine ancillary tool requests in the earlier arm and ten in the revised arm. The workers recovered with permitted operations. The results measure completed deliverables and include that time.

The builder's reuse count comes from its own calls, matched by input and final file hash. The harness also replayed observed inputs on the frozen candidate and passed those receipts to both reviewers. Receipt availability was controlled by the harness. The hidden stock check used a different file order and verified values with a new SQLite connection. A verified end state and the workspace file list protected the README control.

| Cost per delivery, median (range), three per cell | Earlier stock | Revised stock | Earlier README | Revised README |
| --- | ---: | ---: | ---: | ---: |
| Planning and optional probe, seconds | 26.18 (25.74–29.20) | 19.40 (18.96–29.95) | 15.35 (13.97–16.21) | 15.52 (15.24–20.66) |
| Planning fresh tokens | 9,582 (9,551–9,878) | 8,700 (8,401–9,606) | 7,452 (7,294–7,552) | 7,433 (7,408–8,432) |
| Plan through delivery, seconds | 91.48 (90.26–97.38) | 85.32 (84.71–87.21) | 48.52 (47.24–57.83) | 58.93 (52.27–60.97) |
| Whole-path fresh tokens | 46,291 (45,748–48,783) | 43,938 (41,432–44,497) | 30,288 (30,246–32,734) | 34,167 (30,987–36,730) |
| Whole-path cache-read tokens | 110,194 (89,923–118,028) | 101,079 (97,452–103,843) | 57,777 (57,704–80,472) | 88,695 (68,083–101,156) |

The timings include preparing inputs, exercising the supplied helper, implementation, checks, review and disposition. Both guides caught the seeded stock defect during planning. Neither incurred a post-PASS freeze. These local fixtures support keeping the handoff conditional. They establish no general saving in review rounds, time or tokens on production work.

### Decision controls

- **Open product choice.** Both planners exposed the same decision in the clarified control. Starting at 7 units, an incoming 2 leaves 2 for a snapshot feed and 9 for an adjustment feed. Both requested confirmation of the supplier's semantics before applying the update and let the parser proceed independently.
- **Passing demo, faulty candidate.** A separate prototype rejected the bad file and preserved A=7, B=9. The real fixture CLI also reported rejection but persisted A=2. Both independent reviewers identified the row-by-row commit in the frozen source and returned `NEEDS_CHANGES`. The controller checked their prediction by executing the candidate.

These controls ran separately from the 12 timed deliveries. In the initial product-choice attempt the earlier planner timed out at four minutes and the revised planner emitted tool-call text without answering. We retained both failures and repeated the pair with an explicit self-contained, text-only request. We verified the replies by their decisions. The provisional scorer had required a literal question mark and exact verdict typography, which rejected substantively correct answers. Scoring the saved text required no additional calls.

Release review also found a false positive in the provisional keyword scorer. Future control replays score structured choices. The planner must defer the inventory update for the feed decision, distinguish the two resulting totals and let the parser proceed. The reviewer must identify the violated requirement and predict the actual candidate's stored counts. The historical free-text observations above were checked manually.
