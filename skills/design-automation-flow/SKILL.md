---
name: design-automation-flow
description: Design an automation’s triggers, effects, recovery and dry-run checks during intake or planning.
---

# Design an automation flow

Name the requested outcome and the system that owns it. Reuse the project's triggers, queues and records. Resolve open choices with the requester when they change the behavior.

- **Trigger.** Name the event or schedule, eligible inputs, source of truth and stable input ID. For schedules include timezone and missed runs.
- **Steps.** For each step give its ID, relevant parameters, observable result and next step for each outcome. Identify the owner, destination and authorization of each external effect. Include any human decision and resume event.
- **Recovery.** For retryable writes, use pstack’s [idempotency principle](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/principle-make-operations-idempotent/SKILL.md) when available. Specify the effect key, atomic claim or serialization, persisted receipt, retry limit and failure owner. Reconcile an uncertain receipt before replay. Filter self-generated events. Name the failure signal and how the operator can stop further dispatch and safely resume the run.
- **Inspection and rollback.** For configurable, resumable flows, pin the flow revision and effective parameters per run. Trace the step, outcome and evidence. Revert the selected revision for new runs. For an in-flight run, resume its checkpoint and reconcile external effects before any authorized compensation.
- **Checks.** Give expected states and effect counts for success, ineligible input, duplicates and partial failure. Verify what the dry run suppresses. If interleavings could violate a consequential invariant and examples leave it unresolved, use pstack’s [statechart](https://github.com/cursor/plugins/blob/eb55343ae3a4756eb49fee9367d1e870992414b4/pstack/skills/statechart/SKILL.md) with a bounded TLA+ model and an available, authorized toolchain. Record model limits and check counterexamples against the target behavior.

Design-only returns the specification, dry-run scenarios and remaining prerequisites. Implementation uses the confirmed scope. Activation requires authorization.
