# Plan

Read this when selecting, assigning or accepting a planner. Start with [Choose the planner](#choose-the-planner).

Use the confirmed brief as the goal and acceptance check. For automation work, pass `design-automation-flow` to the planner. For design-only, return the checked plan to the requester.

When the goal is faster product behavior or simpler implementation code, use the [module optimization plan](module-optimization.md). Give a delegated planner the reference on its host or its contents.

For changes to money or saved data, put the data rules before the implementation steps. Specify the invariant, the exact stored representation and what happens on an unreadable value. For money, give the unit, precision, rounding rule and when rounding occurs. For a calculation alone, identify the existing format or state that the result stays in memory. If there is no stored input, say so. Turn the intake decision into a check of both the visible status and the data retained after reading.

If the stored format changes, check release or deployment evidence for whether the old format reached production. Resolve an unknown deployment history before choosing the transition. For a pre-production format, use a one-time migration for data that must survive. Reset disposable staging data only with explicit authorization. Keep the application reader on the new format. For a shipped format, plan the production migration and how readers behave during the transition.

### Define the acceptance boundary

Before assigning implementation, state the supported environments and inputs, the outcomes that must always hold, and known exclusions. Use the confirmed brief, pinned project policy, existing behavior and mandatory checks. Give every role the same wording. Keep a simple case in the checkpoint goal. For a reusable boundary, use [workflow settings](../../intake-task/references/repo-config.md#acceptance-boundaries). Record the source of any exclusion. Silence about a particular input does not exclude it from a broader promise.

Resolve technical uncertainty from evidence. Ask only when a product decision or permission blocks the work. Preserve the original boundary through corrections. A newly discovered failure cannot justify narrowing a confirmed requirement. Record a genuine scope change separately with its authorization, then recheck affected evidence.

Include the boundary in the first plan or build assignment.

- Give the brief's input bounds and accepted limits.
- Give known test or fixture constraints.
- Give the bundle and archive size headroom from the actual build at the pinned base. Include the command and result. Use measurements from that base.

### Compare approaches

When the target project has a reuse policy, apply it to each new capability. Name the existing code and dependencies checked, what can be extended in place, and the first independently usable outcome. For Caffeine itself, follow the target checkout's `AGENTS.md` engineering principles. Record the requester's exception before building a missing non-core capability. Keep unrelated work moving.

Before accepting a plan, compare two viable approaches to each consequential decision. Include the simplest change that could meet the requirement. Judge both against the same supported cases, failure effects, existing interfaces and cost of verifying and maintaining them. Ask whether either design can remove an operation that might fail. Keep the choice, the deciding evidence and one observation that would change it with the checkpoint. Give the builder and reviewer that reasoning.

Use the existing plan and budget. A known fix with one credible path needs only the constraint that settles it and its direct check. Reuse a comparison while its assumptions hold. On correction revisit the choice if the failure invalidated an assumption. Resolve technical choices without another approval.

For a read-only preview, compare copying the store with reading a stable snapshot in place. A copy needs a safe scratch location. An in-place read needs evidence that it sees committed data without modifying the store. Both must handle a destination the real operation cannot write. Pass the [filesystem cases](acceptance.md#test-filesystem-effects) to the coordinator.

For changes to saved work, name the effect that must happen once and what survives a restart. Choose a valid retry and a [recovery case](acceptance.md#test-recovery-before-review) that could expose a lost result or duplicate action.

### Test a decision before building

When an uncertainty could change the implementation, keep one worked example with the accepted plan. Give the input or user action, the expected observable result, and a plausible wrong result the check must distinguish. If the brief and project evidence leave the product outcome open, take the example to the requester when that choice blocks work. A demo cannot decide the user's preference.

For a technical uncertainty, use the cheapest observation that settles it. Reuse an existing check or run a disposable [prototype](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/poteto-mode/playbooks/prototype.md) within the authorized scope. For a rejected write, for example, reopen the store and inspect the affected records. Record the observation or remaining uncertainty and which work can proceed. A known change with a direct acceptance check proceeds directly. Flag gaps where a plausible wrong result would pass. Hand those gaps to the coordinator for [acceptance tests](acceptance.md#write-the-test) after planning.

### Accept the plan

When a product map exists (usually `docs/feature-map.md`), name the affected feature IDs, their user outcomes and any shared flow at risk. Open the relevant rows and confirm their entry points against the candidate. For a new feature propose an ID. A missing or stale map does not block planning; record the gap and continue from source.

Planning is read-only. A delegated planner receives the objective, its reason, constraints, the [comparison rule](#compare-approaches) and a report destination. Check that the choice follows from the evidence before accepting it. Require a concrete plan with relevant files, assumptions, risks, acceptance criteria, any independent units with explicit ownership, and a `## Module design` section or the line `Module design: N/A — <reason>`. For each unit, name the implementation approach, its acceptance check and any open correctness question. Before accepting, compare the planned actions with the confirmed scope and permissions. Check which work can start after a failed acceptance check. Return a plan for revision if an action conflicts with a limit. Name both. Resolve material gaps before acceptance. Optional improvements do not block acceptance.

**Define success for the requested change before splitting it into tasks.** Name who it serves, what they should be able to do, and the rule or scope limit that matters. If the goal is a product outcome such as fewer abandoned bookings, record the agreed measure, target and time window. Use the agreed outcome to recommend a technical approach and explain how to verify it. If a technical constraint changes what the user gets, bring that product choice back to intake.

When the brief covers several behaviors, make the first build assignment the smallest useful action someone can complete through the normal entry point to inform the next decision. Include every layer needed for that action in the assignment. Pair the action with its observable check. Say what can start if it passes, what needs correction and a retry if it fails, and which work can proceed either way. Rerun that check as each dependent case is added. Finish when the agreed cases pass together on the reviewed candidate. A brief with one known change and check can finish in one step.

Choose PR boundaries after identifying that first action. Several cases can share a PR. Split work that needs independent review or delivery, exceeds about 800 changed runtime lines, or spans multiple business modules. Exclude generated files, lockfiles and tests from the count. Specify each PR’s interface, dependency order and independent acceptance check. Each unit keeps one time and token budget across all its checkpoints.

Group cases into independently testable **checkpoints**. Use one for a simple change. Give each a stable ID, behavior, acceptance checks, prerequisites and proposed [review scopes](review.md#assign-checkpoint-reviews). Several can share a PR. Distinguish these behavior boundaries from worker progress snapshots. Include integration in the last checkpoint so publication proves the combined result. Retain checkpoint IDs on resume and correction.

For each relevant case, write **starting condition and user action → expected outcome → how to check it**. Cover success and expected refusals. For a refusal, name what the user sees and which effect must be prevented. State what observation would fail the check. Where a rule has a cutoff, check both sides. When a rule must hold for every way into the same state, for example "a pinned run never rereads host settings," list each process, command and adapter that reads or writes that state. Give each one a case, and say whether it serves existing work. When a command acts on an earlier answer, such as asking for an approval and then applying it, add a case where the underlying state changes between the question and the answer. See pstack’s [behavior checks](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/principle-test-behavior-not-implementation/SKILL.md).

For example, suppose the requester chose a “sold out” message when the last seat is taken. The planner can propose making the seat claim and booking one atomic operation, then check the following outcomes.

| Case | Expected outcome and check |
| --- | --- |
| A customer books one of two available seats | The customer sees one confirmed booking in their account. The event shows one seat left. |
| A customer tries to book a sold-out event | The customer sees “sold out.” Check their account for zero new bookings. |
| Two customers try to book the last seat | Exactly one customer gets a confirmed booking. The other sees “sold out.” Check both accounts and that the event shows zero seats left. |

Use `--mode plan` for Claude. For Pi/Astra, send the same read-only assignment without Claude mode flags. If the planner cannot write the report path, request the report between `=====BEGIN <KIND> REPORT <token>=====` / `=====END <KIND> REPORT <token>=====` in the final message and save it from the session.

## Module design (every plan has the section or the N/A line)

For an interface change, give the planner the installed `codebase-design` skill on its host (Pi needs a readable path). Report a missing dependency. Use the N/A line only if the task leaves module interfaces unchanged. Check each applicable design for:

- **Modules** — each module the change creates or changes, with its interface: everything a caller must know (signature, invariants, ordering, error modes).
- **Depth** — the deletion test for each new module: the complexity that would reappear across callers if it were deleted.
- **Seams** — where each interface lives. A new seam names its two adapters (for example production and test); with one adapter, the plan places no seam.
- **Lifecycle** — for a unit with a failure model, the states, transitions and invariants it keeps, drawn as a state model (pstack `statechart` when installed), and the identity that proves ownership across a crash (for example a run token stored with the resource, not a bare PID). Every supported failure maps to a transition.
- **Reuse** — the existing modules and real toolchain the change builds on. A design that asks the real toolchain beats one that re-models it (a checker that asks the real resolvers beats one that models resolution; the latter never stops producing edge cases).

Accept a plan only with the section or N/A line present and checked against the same vocabulary: a shallow module, a pass-through that fails the deletion test, a one-adapter seam, an N/A that the planned files contradict, or a failure-model unit without its state model is a material gap. Name the material gap and resolve it through the selected planning route.

## Delivery ETA

When the coordinator accepts an implementation plan, it must give the requester a duration range and a dated completion window with a time zone. Measure from the expected build start through implementation, verification and any agreed review. Include corrections and waits that affect the finish. Sum sequential stages along the longest dependency chain and count overlapping work once. Use elapsed times from comparable completed units when available. Otherwise label the range provisional and name the largest source of uncertainty. Record the assumed start, initial estimate and basis in the run record before the build starts. For design-only work, return the accepted design.

## Choose the planner

The coordinator owns the plan and its acceptance. A known README link fix can be planned and checked in the current session. For a consequential uncertainty, the coordinator can send the specific decision, relevant evidence and acceptance check directly to a qualified specialist. An intermediate planner adds value only if it has a planning question of its own.

Keep long-run design decisions with the requester and the recorded coordinator. Honor pinned planning routes and billing constraints. Report an unavailable required route with its checkpoint. A delegated answer should resolve the open decision or identify the evidence still missing. On resume, reconcile the recorded assignment before sending another.
