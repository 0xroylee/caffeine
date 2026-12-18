# Scope a worker's context

Use the [Caffeine skill policy](../../intake-task/references/skill-policy.json) for every new assignment. `defaults` lists the skill bodies to read when entering each role. For a matching `onDemand` condition, add that skill only to its named role. Use the stage brief and required repo instructions in every case.

[Configured worker skills](../../intake-task/references/repo-config.md#worker-skills) are delivered by the managed workflow. Supply only the active worker's metadata. Choose a skill when its description matches the assignment or the user selects it. Read that version's `SKILL.md` and open companion files only when needed. If the same skill version is already in the current context, reuse the loaded guidance. A fresh context reads the selected skill again. Use its pinned path for this run.

The packet should let the recipient act on the confirmed outcome without reconstructing the whole run. Supply the reason for the handoff, the acceptance evidence needed, ownership and permissions. Link the relevant decision or exact section on the worker’s host. If the worker cannot read it, include the necessary excerpt once. Keep pinned routes, the candidate identity and the attempt token with the assignment.

Select skills by role and need. `--loaded` applies only to the same worker's current context. A continuing worker needs changed facts and new evidence. A replacement needs enough context to start from the checkpoint. Keep the full history available for a specific unresolved question. Preserve stricter task allowlists and report a missing required skill. If optional `grilling` is unavailable, intake uses its bundled interview. An unavailable optional pstack method falls back to the local stage procedure.

Use `--catalog` on its own for the full inventory, roles, conditions, installed paths and pinned upstream links. With a role alone, the selector lists the chosen names. In loading mode it resolves each selected item in this order:

1. An explicit `--checkout SOURCE=DIR` supplies the Markdown blob at the pinned revision. The directory is the Git repository root. A missing object is an error.
2. `--from SKILL_ROOT` searches approved installed names in the supplied order. For Matt Pocock’s skills, put the shared agents root first to prefer its local variant. A host copy can differ from upstream. pstack IDs resolve only against the pinned source.
3. `--remote` permits a coordinator with network access to fetch the remaining selected upstream files from their pinned GitHub URLs. Run it only for needed files. Bundled skills come from the supplied installation roots. Preserve a missing-skill fallback or report the gap. A failed load emits no partial packet.

```sh
node "$intake_skill/scripts/skill-scope.mjs" --catalog
node "$intake_skill/scripts/skill-scope.mjs" intake --need grilling --from "$shared_skills" --from "$worker_skills"
node "$intake_skill/scripts/skill-scope.mjs" planner --need pstack-prototype --checkout pstack="$cursor_plugins_checkout"
node "$intake_skill/scripts/skill-scope.mjs" reviewer --need pstack-blast-radius --remote
```

The returned `path` identifies the local file or immutable upstream URL. A checkout result also records the checkout directory. Send the selected instructions once. For a skill with companion scripts, run those only from the matching reviewed checkout within the assignment’s permissions.

Start with zero task-specific MCP servers. Keep runtime control with the coordinator. Add tracker or forge access for an authorized issue or PR operation, or a specific tool needed by a worker's check. Record the requested scope and carry it to recovery attempts.

## Apply the limit at launch

- **Claude workers in Paseo.** For a worker using file-based instructions and no inherited MCP integration, prefer `create_agent` with the usual workspace, model, effort, preflight token and the mode from [launch-gate.md](launch-gate.md) (`auto`, or `plan` for a planner). In `settings.features.extraArgs` include `{"disable-slash-commands":null,"strict-mcp-config":null}` by merging these keys with the worker’s existing arguments and settings. Give the worker readable paths to the assigned skills. Keep native invocation if the assignment depends on a skill’s hooks or commands. For a task that needs an external server, supply only the assigned servers in an authorized per-run MCP config where supported. Strict MCP configuration can still include servers explicitly supplied by Paseo or required by host policy. Keep the coordinator's orchestration access.
- **Codex.** On a dedicated worker launch that accepts Codex config, an override such as `-c 'skills.max_context_tokens=512'` caps the advertised skill list for that session. For configured MCP servers, use `enabled = false` to turn off an unneeded server or `enabled_tools` to restrict a needed one. Plugin-bundled servers have their own plugin-scoped settings. A shorter catalog changes context use, not authorization.
- **Pi.** Managed Herdr and Orca keep automatic skill loading disabled and supply the active worker's configured skill metadata with the assignment. For a separately controlled Pi launch, `--no-skills` plus repeatable `--skill <path>` limits the advertised catalog. `--no-mcp` disables built-in MCP. A replacement MCP extension needs its own restriction. Preserve extensions required by the host.

Paseo 0.18.2's `run` CLI does not forward arbitrary native flags. Its Codex and Pi `create_agent` feature schemas do not expose these catalog switches. On a managed worker without a suitable per-run control, keep the assignment narrow and record inherited exposure as unverified. If the requester requires a hard allowlist, use a verified scoped launch or report the missing control before sending the substantive assignment.

For a hard limit, compare the worker's effective inventory (including deferred tools) with the requested list. Keep only the counts and unexpected names in the run record. An unused tool or a worker's promise proves only behavior. For a token comparison, reuse the same brief and model and measure startup input separately from later skill reads.
