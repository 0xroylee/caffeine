# Set up Coffee Bean Factory from chat

Open Codex or Claude Code in your project folder or an empty folder. Paste this prompt.

```text
Set up Coffee Bean Factory for this assistant using this guide.
https://github.com/0xroylee/coffee-bean-factory/raw/main/docs/install-workdesk.md
Ask before changing my project. Then suggest a first task in chat.
```

1. **Let your assistant check the folder.** It sets up Bean only for the assistant you're using. For a new project, you could say, "I'm building a shared grocery list for my household. First, we need to add items."
2. **Choose which project changes to make.** Your assistant explains each numbered suggestion. Reply `Apply all`, `Only 1 and 3`, or `Skip all`.
3. **Try your first task.** Your assistant suggests a small task and a way to check it. The trial stays in chat.

Use this follow-up to plan the task.

```text
Help me plan this task and show me how to check it. Keep the plan in chat.
```

<details>
<summary>Instructions for the assistant</summary>

Follow the setup instructions in this block directly in the current session. The prompt authorizes installation only for the active assistant. Use plain language and ask only for missing information.

1. **Check the folder.** Find the Git root with `git rev-parse --show-toplevel`. Confirm ambiguous or broader roots before widening inspection. Record Git status, including untracked files, within scope. Read relevant instructions, manifests, tests, CI, map and settings. Preserve local work and conventions. For a new project, ask what's being built, who needs it, and what should work first.
2. **Set up Bean.** Set `bean_target` to `codex` or `claude`. Use `CODEX_HOME` or `CLAUDE_CONFIG_DIR` for custom assistant homes. Check `command -v bean`, `~/.local/bin/bean`, skill links, and `${COFFEE_BEAN_HOME:-$HOME/.coffee-bean}`. Verify the source before executing it. Accept the earlier `0xroylee/coffee-bean` origin if it resolves to the official repository. Verify official release archives too. Set `bean_checkout` to the verified path and reuse its current version. Use the launcher's full path if needed.

   For a fresh install, check for `sh`, `curl`, Git, Node.js 24 or later, and npm. Choose an unused permanent `bean_checkout` outside the project. The bootstrap updates existing checkouts.

   ```sh
   bean_installer=$(mktemp) &&
     curl -fsSL https://raw.githubusercontent.com/0xroylee/coffee-bean-factory/main/install.sh -o "$bean_installer" &&
     COFFEE_BEAN_HOME="$bean_checkout" COFFEE_BEAN_REPO=https://github.com/0xroylee/coffee-bean-factory.git \
       sh "$bean_installer" "$bean_target"
   ```

   Remove the temporary script and keep the checkout. After fixing the cause of a partial install, retry `"$bean_checkout/install" "$bean_target"` if local changes are safe. Preserve conflicts. Updates and `--backup-existing` require a separate request. [Troubleshooting](cli-reference.md#troubleshooting)

   Verify `bean where`, `bean --version`, and `bean --help`. Check the active assistant's `intake-task`, `deliver-task`, and `feature-map-sync` links or equivalent copies. Report partial success.
3. **Ask before writing project files.** Number the suggestions. Say what each change does and name its path. Recheck local changes and apply only approved items. Skip edits already in place.

   - Create or sync a map when real features have entry points and evidence. Keep the map's location and IDs. Default to `docs/feature-map.md`. [Feature map skill](../skills/create-product-feature-map/SKILL.md)
   - Use `init-agents` for `AGENTS.md` and the `@AGENTS.md` import in `CLAUDE.md`. Preserve existing instructions. For new projects, record the requester's answers and document commands only when supported. [Instruction files skill](../skills/init-agents/SKILL.md)
   - Suggest `.coffee-bean/factory.yaml` for verified checks or explicit preferences. Include `.coffee-bean/workers/coordinator-long/worker.md` with `workerRole: foreman`. Delivery reads committed settings at its baseline. [Settings reference](../automation/coffee-bean/skills/intake-task/references/repo-config.md)
   - Offer `git init` when it helps a standalone unversioned project.

   Follow approved skills' `SKILL.md` files directly from the verified install. Check the diff, links and settings schema. Report the install path, version, changes, checks and gaps.
4. **Try a task in chat.** Use `intake-task` in `intake-only` mode even if the requester skips setup changes. Draft a brief with a goal, who it helps, and an observable check. If installation is incomplete, explain the gap and use a readable verified skill source if available. Give a copyable follow-up with `$intake-task` for Codex or `/intake-task` for Claude Code. Leave application files, runtime setup, commits, issues and PRs for a separate request.

</details>
