---
name: intake-task
description: Turn a delivery request or GitHub issue into a confirmed brief for Paseo, local Herdr delivery or intake only.
---

# Intake a task

Answer informational questions in chat. For delivery requests from chat, forms or queues, use the target product repo’s GitHub issue as the task record.

When helping a requester install Caffeine from chat, run `caffeine runtime list --json` after installation. If no decision is recorded and the status is readable, show which tools were detected and ask once for Paseo, Herdr, Orca or Set up later. Record their answer with `caffeine runtime link NAME` (use `later` for Set up later). If the status is `needs-repair`, report its path and reason. Use [runtime compatibility](../deliver-task/references/runtime.md) before starting delivery.

## What the requester confirms

The brief explains the affected user's goal, why it matters, the scope, and how to tell it worked. Include the repo, delivery route, allowed actions and relevant evidence. For retry, lifecycle or concurrency work, define the failures the checks cover. For money or saved data, settle what happens to unreadable values. Use the [interview guide](references/interview.md) for decisions that change the outcome, scope or permission. Use the [skill policy](references/skill-policy.json) for optional grilling and automation design.

Use the supplied issue or match its source link or stable intake ID. Create one when asked. Reconcile an uncertain create before retrying. A chat-only draft can retain a pending filing step. Reuse existing decisions from the issue, map and code. Carry testable uncertainties into planning. Include the [labelled limits](references/handoff.md#set-the-limits) in the brief.

## Who owns delivery

For a confirmed local change on Paseo, Herdr or Orca, keep the current coordinator and follow [local delivery](../deliver-task/references/runtime.md#local-delivery). Resume the recorded run for repeated requests. For confirmed PR work, follow the [handoff procedure](references/handoff.md). The controller uses its confirmed host handoff for a fresh branch in the same repository on all three runtimes.

For managed work, [check runtime compatibility](../deliver-task/references/runtime.md) and [select the coordinator](references/handoff.md#choose-the-coordinator) before detailed design and show the requester the run length, reason, model and effort. Leave design choices that affect later work with that owner. Translate reviewer instructions into [task review scopes](references/repo-config.md#review-scopes). Pin [baseline repo settings](references/repo-config.md) and managed handoff routes before dispatch. Propose commit, task-branch push and PR creation for new GitHub implementations. Honor local-only delivery. If the requester authorizes a merge after review, record their words in the brief. Explain that the parent handles worker permission prompts within the confirmed scope.

The requester's explicit confirmation authorizes the agreed brief. A material scope change needs fresh confirmation. Intake-only ends at the brief. For a managed delivery, the [handoff procedure](references/handoff.md) gives one coordinator the confirmed brief per repo, issue, revision and route. Repeated confirmation resumes that owner.
