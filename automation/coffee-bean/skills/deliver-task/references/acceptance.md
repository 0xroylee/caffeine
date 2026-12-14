# Generate acceptance tests before implementation

Keep planning read-only. For direct work and coordinator-dispatched Paseo builds, prepare the check after accepting the plan and before assigning the first product edit for each checkpoint. For a correction, start from the failed candidate.

For [local Herdr delivery](runtime.md#local-herdr-delivery), prepare cases for all known goals **before launch**. Herdr advances automatically between checkpoints. Run safe baseline checks from the coordinator on the starting checkout or an isolated copy. Include the cases and observations in the brief and the relevant goals. If a later goal depends on an earlier edit, mark its baseline unobserved and verify the behavior on its first applicable candidate. Never claim a pre-edit observation on an intermediate tree you did not test. Keep the checkout clean and the command allowlist intact.

## Choose the smallest useful check

Start with the confirmed outcome and the project's existing checks. Reuse a check that already distinguishes the promised behavior from a plausible mistake. A straightforward link change can use a direct link check. A design-only request ends with scenarios.

Generate an executable test when a supported edge case could pass the current checks while violating a requirement. Prioritize side effects, recovery after interruption and bugs that escaped an earlier check. Work within the existing authorization and budget. If a real operation is unsafe or unavailable, use a disposable fixture or a narrower observation. Record what it cannot establish. Keep unrelated work moving.

## Write the test

1. Name the user action, the invariant and a believable incorrect outcome. Derive expectations from the brief and existing behavior. Ask the requester only if an unresolved product choice changes the required outcome.
2. Use the project's test tools and supported entry point. Set up a known initial state in isolation. Exercise a normal case and vary the single condition that could hide the defect. Check the result and any state that must change or remain untouched. Keep the test independent of the proposed implementation.
3. Where the entry point is available, run the test on the recorded starting revision, including relevant staged changes. Confirm the failure reaches the intended assertion. A missing dependency, bad fixture or unrelated crash proves nothing. If the baseline passes, check a plausible wrong implementation in a disposable copy or document the behavior already covered. If the entry point does not exist yet, record that gap and keep the expected result for its first working version.

For example, a read-only import preview must leave saved data untouched. Run an ordinary preview and verify the counts. Then move the suite directory to a temporary location, link it back and use that location for scratch files. Compare directory entries, identities, timestamps and file contents before and after. A scratch file created and deleted inside the suite can change the directory even when the final file list matches. Use only the timestamp fields the project promises to preserve.

## Carry the test through delivery

Keep the command, working directory, fixtures, expected result, baseline identity and observation with the checkpoint. Give the implementer the test and its baseline result. Keep an independent copy or digest of the inputs outside the implementation diff. Put durable regression tests in the target project when authorized.

Run the same check on the candidate alongside the required project checks. Share the result with all reviewers. On resume, reuse the saved inputs and results only while their identity and the candidate still match. If a test was wrong, record why, correct it against the requirement and rerun the comparison. A changed assertion cannot silently turn an earlier failure into a pass.

A confirmed violation of a required outcome follows the [verdict rules](review.md#decide-and-act). An optional scenario stays advisory. Do not add a reviewer, an approval step or a full-suite rerun just to prepare an example.
