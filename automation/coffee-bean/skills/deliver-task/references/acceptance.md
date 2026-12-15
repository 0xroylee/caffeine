# Generate acceptance tests before implementation

Keep planning read-only. For direct work and coordinator-dispatched Paseo builds, prepare the check after accepting the plan and before assigning the first product edit for each checkpoint. For a correction, start from the failed candidate.

For [local Herdr delivery](runtime.md#local-herdr-delivery), prepare cases for all known goals **before launch**. Herdr advances automatically between checkpoints. Run safe baseline checks from the coordinator on the starting checkout or an isolated copy. Include the cases and observations in the brief and the relevant goals. If a later goal depends on an earlier edit, mark its baseline unobserved and verify the behavior on its first applicable candidate. Never claim a pre-edit observation on an intermediate tree you did not test. Keep the checkout clean and the command allowlist intact.

## Choose the smallest useful check

Start with the confirmed outcome and the project's existing checks. Reuse a check that already distinguishes the promised behavior from a plausible mistake. A straightforward link change can use a direct link check. A design-only request ends with scenarios.

Generate an executable test when a supported edge case could pass the current checks while violating a requirement. Prioritize side effects, recovery after interruption and bugs that escaped an earlier check. Work within the existing authorization and budget. If a real operation is unsafe or unavailable, use a disposable fixture or a narrower observation. Record what it cannot establish. Keep unrelated work moving.

## Generate cases from the rule

Start from the [accepted boundary](plan.md#define-the-acceptance-boundary). For each invariant, write one assertion that works across the supported cases. Identify the dimensions that could break it, such as input order, underlying resource identity or an interruption between two effects. Generate a small set of representative variations. Combine dimensions where their interaction could hide a failure. Reuse fixtures and omit equivalent cases. Keep enough information to replay a generated failure, including the seed when randomness matters.

For a rejected import, move the invalid row through a valid batch and compare the complete persisted state with the same initial snapshot each time. For a read-only preview, test both a directory link and a file link. Compare the counts with an actual import on an equivalent disposable snapshot. Include state outside the immediate target when the promise protects it. Keep one variation for independent verification when practical. A reviewer may find a valid counterexample outside the prepared examples.

## Test recovery before review

When a change affects retries, saved state or ownership, choose one transition where work could be lost or repeated. Start with a successful retry. Interrupt immediately before and after the effect, reopen the saved state and check both the next action and what must stay unchanged. A refusal alone is insufficient if the caller must still be able to finish.

- With mixed work, complete A and interrupt B. Recover B, then swap the roles. Compare the original completed result and the pending request identity. Check the exact request bytes when the system promises identical retries.
- For grouped work, try partial overlap. If A covered X and B covered X and Y, verify that recovering X keeps the first valid evidence for Y.
- For compatibility changes, use a supported older save as well as a new one. Verify that settled history replays and that a new invalid submission leaves it intact.

Use only applicable variations. Reuse tests that already prove the rule. Before the first review, compare the actual diff with the cases and exercise the smallest missing case through the affected entry point. Share results with the required checks. A matching result from the same candidate can serve both purposes.

## Test filesystem effects

When the behavior depends on files, identify what the operation reads, creates, updates or removes, including temporary and indirectly referenced state. Generate a normal case and the smallest relevant failures from those effects. Reuse coverage and combine cases that exercise the same decision.

- **Permissions.** Distinguish creating a missing file in an existing directory from updating a file. Test a denied operation as the actual caller. Confirm the denial through the real operation in a disposable fixture. Mode bits alone cannot prove it. If the account bypasses the denial, record the gap and use a suitable fixture.
- **Identity.** Exercise the path the operation actually opens. Vary a link followed by a parent component, a missing target or an alias when supported. Include other protected directories and configured paths when scratch work could reach them.
- **Failure.** Pick a supported error at the first effect and, for multi-step work, a later one. Check the reported failure and what persists after reopening. Verify recovery or retry only when promised. Prefer a controlled fault to exhausting real resources.

For a preview, compare the prediction with the real operation on equivalent disposable state. Check both counts and refusals. Take the after-snapshot **before** running the real operation. Include a valid control so rejecting every request cannot pass. Preserve the failing fixture and expected outcome for the next run that shares the rule. Keep independent review free to test a different variation.

## Write the test

1. Name the user action, the invariant and a believable incorrect outcome. Derive expectations from the brief and existing behavior. Ask the requester only if an unresolved product choice changes the required outcome.
2. Use the project's test tools and supported entry point. Set up a known initial state in isolation. Exercise a normal case and vary the single condition that could hide the defect. Check the result and any state that must change or remain untouched. Keep the test independent of the proposed implementation.
3. Where the entry point is available, run the test on the recorded starting revision, including relevant staged changes. Confirm the failure reaches the intended assertion. A missing dependency, bad fixture or unrelated crash proves nothing. If the baseline passes, check a plausible wrong implementation in a disposable copy or document the behavior already covered. If the entry point does not exist yet, record that gap and keep the expected result for its first working version.

For example, a read-only import preview must leave saved data untouched. Run an ordinary preview and verify the counts. Then move the suite directory to a temporary location, link it back and use that location for scratch files. Compare directory entries, identities, timestamps and file contents before and after. A scratch file created and deleted inside the suite can change the directory even when the final file list matches. Use only the timestamp fields the project promises to preserve.

## Carry the test through delivery

Keep the command, working directory, fixtures, expected result, baseline identity and observation with the checkpoint. Give the implementer the test and its baseline result. Keep an independent copy or digest of the inputs outside the implementation diff. Put durable regression tests in the target project when authorized.

Run the same check on the candidate alongside the required project checks. Share the result with all reviewers. On resume, reuse the saved inputs and results only while their identity and the candidate still match. If a test was wrong, record why, correct it against the requirement and rerun the comparison. A changed assertion cannot silently turn an earlier failure into a pass.

A confirmed violation of a required outcome follows the [verdict rules](review.md#decide-and-act). An optional scenario stays advisory. Do not add a reviewer, an approval step or a full-suite rerun just to prepare an example.
