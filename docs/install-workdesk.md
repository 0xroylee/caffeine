# Install Coffee Bean Factory in this project

Set up the current product repository for Codex and Claude Code. Use the installer from `https://github.com/0xroylee/coffee-bean.git`.

1. Set `PROJECT` to the absolute path from `git rev-parse --show-toplevel` in the product checkout. Record its current Git status so you can distinguish setup changes from existing work. Check that Node, Git and a signed-in Codex CLI are available.
2. Set `SKILLS_DIR` to a persistent checkout of the skills repo, normally `$HOME/.coffee-bean`. For a fresh install, clone the URL above with `--branch main`. To reuse a checkout, verify its origin and fast-forward its clean `main` to `origin/main` after fetching. If that path contains other work, clone into a new persistent directory and use that as `SKILLS_DIR`. The installed skills link back to this checkout.
3. Run the project installer from your shell.

   ```sh
   node "$SKILLS_DIR/scripts/setup-project.mjs" --backup-existing "$PROJECT"
   ```

4. Verify that both hosts can read the installed `intake-task` and `deliver-task` skills and the `feature-map-sync` worker. Open the feature map printed by the installer. Report the skills commit, map path, project files changed by setup, and any backup paths. Leave the project changes available for review. If setup stops partway, report the failing command and the steps that completed.
5. Ask the requester whether to create the project's `AGENTS.md` (when missing) or enhance the existing one. On yes, follow the init-agents skill from `$SKILLS_DIR/skills/init-agents/SKILL.md` in this session and report the instruction files written. On no, leave them untouched. From a terminal the script asks the same question, and `--init-agents` answers yes.

## Optional: projects set up by an earlier version

Coffee Bean Factory no longer uses CodeGraph. To remove it from such a project, run `codegraph uninit "$PROJECT"` (this deletes `.codegraph/`) and, from the project, `codegraph uninstall --location=local --keep-cli`. Keeping it is fine too.
