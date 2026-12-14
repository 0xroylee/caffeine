---
name: author-skill
description: Create a reusable agent skill or revise an existing skill's triggers, instructions or resources.
---

# Author a skill

Start with a real request, the result the user should receive, and a similar request this skill should leave to another workflow. Check the neighboring skill descriptions. Extend the existing owner if it already serves the same request. For an edit, identify the behavior to improve and the contracts its callers rely on.

## Write the entry point

- Give the skill a stable name and a short description that distinguishes its trigger in the catalog. For example, “Document a confirmed incident in the bug FAQ” identifies a write action. “Help with bugs” would also match diagnosis and repair.
- Keep the common decisions in `SKILL.md`. If routes need different material, link each reference where that route begins and say when to open it. Put repeatable mechanical work in a script when it improves reliability.
- State who needs the outcome, why it matters, and what observation proves it is complete. Let the agent choose the method and whether a subagent would help. Specify an order only where changing it would break a dependency, such as retrying a write before reconciling its receipt.
- Write for the hosts and models that use the skill. Keep a host-specific command or a model-specific workaround with the step that needs it. Link the owner of a shared rule.

## Verify the change

Try the intended request and the nearby request against the catalog and the usual entry point. For an optimization, compare both versions on the same inputs. Check the changed decision, resulting artifact and stopping point. Distinguish a walkthrough from an observed agent run. Report what the check established and what remains unverified. For measured quality, token or timing claims, use the comparison procedure at `deliver-task/references/compare-runs.md` under the host’s skill root.

When contributing a skill to **Coffee Bean**, follow the [catalog and installation checks](references/skill-mono.md). For a findings-only assignment use [review-skill](../review-skill/SKILL.md).

These guidelines draw on [OpenAI’s article on skills and prompts for GPT-6 Astra](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra).
