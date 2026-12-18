# Contributing a bundled skill

Work from the Caffeine checkout. Each installable skill appears at `skills/<name>/SKILL.md`. For a Caffeine skill, edit the canonical directory under `automation/caffeine/skills/` and expose it through the matching link under `skills/`.

Use YAML front matter with `name` matching the directory and a `description` that can select the skill on its own. Check the host metadata when the invocation changes. Make the examples use the published name.

Register the canonical file in `automation/caffeine/skills/intake-task/references/skill-policy.json`. Give an on-demand skill the roles that need it and a specific selection condition. A default adds its body to every assignment for that role. Document the user-facing entry point and evidence in `docs/feature-map.md`.

From `automation/caffeine`, run `bun test test/skill-scope.test.ts`. For an on-demand addition, also exercise the selector through the role that needs it. For example, a builder editing a skill should receive the authoring instructions from the checkout root:

```sh
node skills/intake-task/scripts/skill-scope.mjs builder --need author-skill --from skills
```

Check the same role without the need and follow the changed reference links from the installed skill. Choose focused checks for any changed script or workflow.
