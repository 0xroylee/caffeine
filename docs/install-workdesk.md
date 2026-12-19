# Set up Caffeine from chat

Open Codex or Claude Code in your project folder or an empty folder. Paste this prompt.

```text
Set up Caffeine for this assistant using this guide.
https://github.com/0xroylee/caffeine/raw/main/docs/install-workdesk.md
Ask before changing my project. Then suggest a first task in chat.
```

1. **Let your assistant check the folder.** It sets up Caffeine only for the assistant you're using. For a new project, you could say, "I'm building a shared grocery list for my household. First, we need to add items."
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
2. **Set up Caffeine.** Set `caffeine_target` to `codex` or `claude`. Use `CODEX_HOME` or `CLAUDE_CONFIG_DIR` for custom assistant homes. Check `command -v caffeine`, `~/.local/bin/caffeine`, skill links, and `${CAFFEINE_HOME:-$HOME/.caffeine}`. Verify the source before executing it. Check for an earlier `bean` installation in `~/.coffee-bean` too. Accept an older URL only if it resolves to `0xroylee/caffeine`. Verify official release archives too. Set `caffeine_checkout` to the verified path and reuse its current version. Use the launcher's full path if needed. If the install predates Caffeine, offer the [upgrade steps](cli-reference.md#upgrade-an-existing-installation) before installing a second copy.

   For a fresh install, check for `sh`, `curl`, Git, Node.js 24 or later, and npm. Choose an unused permanent `caffeine_checkout` outside the project. The bootstrap updates existing checkouts.

   ```sh
   caffeine_installer=$(mktemp) &&
     curl -fsSL https://raw.githubusercontent.com/0xroylee/caffeine/main/install.sh -o "$caffeine_installer" &&
     CAFFEINE_HOME="$caffeine_checkout" CAFFEINE_REPO=https://github.com/0xroylee/caffeine.git \
       sh "$caffeine_installer" "$caffeine_target"
   ```

   Remove the temporary script and keep the checkout. After fixing the cause of a partial install, retry `"$caffeine_checkout/install" "$caffeine_target"` if local changes are safe. Preserve conflicts. Updates and `--backup-existing` require a separate request. [Troubleshooting](cli-reference.md#troubleshooting)

   Verify `caffeine where`, `caffeine --version`, and `caffeine --help`. Check the active assistant's `intake-task`, `deliver-task`, and `feature-map-sync` links or equivalent copies. Report partial success.
   After installation, follow the [runtime selection instructions](../skills/intake-task/SKILL.md#intake-a-task) to offer the detected tools and Set up later. Save the choice on the host. Preserve unreadable settings for repair. The user can review detected tools with `caffeine runtime list` and change the default later with `caffeine runtime link`. Install third-party runtime tools separately.
3. **Ask before writing project files.** Number the suggestions. Say what each change does and name its path. Recheck local changes and apply only approved items. Skip edits already in place.

   - Create or sync a map when real features have entry points and evidence. Keep the map's location and IDs. Default to `docs/feature-map.md`. [Feature map skill](../skills/create-product-feature-map/SKILL.md)
   - Use `init-agents` for `AGENTS.md` and the `@AGENTS.md` import in `CLAUDE.md`. Preserve existing instructions. For new projects, record the requester's answers and document commands only when supported. [Instruction files skill](../skills/init-agents/SKILL.md)
   - Suggest `.caffeine/factory.yaml` for verified checks or explicit preferences. Include `.caffeine/workers/coordinator-long/worker.md` with `workerRole: foreman`. Keep an existing `.coffee-bean` settings directory in place. Delivery reads committed settings at its baseline. [Settings reference](../skills/intake-task/references/repo-config.md)
   - Offer `git init` when it helps a standalone unversioned project.

   Follow approved skills' `SKILL.md` files directly from the verified install. Check the diff, links and settings schema. Report the install path, version, changes, checks and gaps.
4. **Try a task in chat.** Use `intake-task` in `intake-only` mode even if the requester skips setup changes. Draft a brief with a goal, who it helps, and an observable check. If installation is incomplete, explain the gap and use a readable verified skill source if available. Give a copyable follow-up with `$intake-task` for Codex or `/intake-task` for Claude Code. Leave application files, third-party tool installation, commits, issues and PRs for a separate request.

</details>
