# Route settings

Routes layer defaults, host, repository and task, in that order. Each field records its source. Host and task routes set provider and model together. Factory workers may set a model alone to inherit the earlier provider; a provider requires a model. Effort accepts `low`, `medium`, `high`, `xhigh`, `max`, or `none`. A provider change clears inherited mode and fast. The coordinator remains on Claude and does not support a fast setting (#74).

The optional host file is `$XDG_CONFIG_HOME/caffeine/routes.json`, or `~/.config/caffeine/routes.json` when unset. For example:

```json
{"schemaVersion":1,"roles":{"review":{"effort":"xhigh"}}}
```

The host, repository and task layers do not set `grill`. The Lark grill uses its configured model, or the default grill route when no model is configured.

## Select an alternative before pinning

For a new task, copy the selected `route` from the [role alternatives](routes.default.json) into [task settings](repo-config.md) under `routes.<role>`. Alternatives are choices for the brief. Only `fallback` entries participate in automatic recovery.

Use Pi Astra for a selected Pi specialist planner or a review of consequential trade-offs. Use `high` normally and `xhigh` for unusually complex work. Check that Paseo lists `openai-codex/gpt-6.3-astra` (Pi 1.10.0 added support). Routine review stays on Sol.

Use the Codex Astra build alternative only when the requester explicitly selects it for difficult debugging. Copy `fast: false` too, since changing the model within Codex inherits the usual builder's Fast setting. Keep the independent reviewer separate.

Run `caffeine route ls --json` to inspect effective routes, or add `--check` to query local Paseo. Supply `--repo`, `--base`, and `--task` as needed. Pin the confirmed table with `routes.mjs pin --repo "$product_repo" --base "$baseline_sha" --task "$task_settings" --out "$run_dir/routes.json"`. Resume with `caffeine route ls --pin "$run_dir/routes.json" --check --json`. A different pin at the same path fails.

## Recover an ineffective correction

For a managed Paseo fix, read `caffeine workflow current` first. Only `replan-and-escalate` with `routePinned` permits this command. Use the failed tree from the current checkpoint.

```sh
caffeine workflow escalate --run "$run" --settings "$required_checks" --tree "$tree" --reason "$cause"
```

A retry of the same request reuses its journal entry. A provider or billing change returns `needs-approval`. Honor the existing route approval procedure, then check the current selection before launch. If an approval lapses, use a fresh pick to reconcile the available candidates. When no usable alternative remains or the last provider change is declined, keep the current route and verify a new implementer. Never report an ineffective correction as a provider outage. Verify the fresh worker before assigning work.

## Verify a launched route

After READY, run `caffeine route verify --agent <id> --token <token> --pin <routes.json> --role <role> --json`. For an unpinned route, use `--provider`, `--model`, `--effort` and optional `--mode` and `--fast` instead. Exit 0 means match, 4 mismatch, 2 evidence unavailable, and 1 invalid options or configuration. Verification does not read host routes. Before launching each checkpoint reviewer, run `caffeine route pick --pin <routes.json> --role review --attempt <launch-token>` and record that token for `--failed-attempt` during recovery. For a job-backed worker, use `caffeine route verify --token "$job_id"` with the bound agent ID and the other verification flags. Verify a job-backed reviewer before changing the selected review route. For a direct reviewer launch, use the launch attempt token for initial verification, even after another reviewer switches models. After compaction request and verify a new READY token from the same agent. Its prior verification identifies the original route. Pinned verification records the launched agent ID with the selected route and result. Serialize writes to a shared route journal. Lark uses each reviewer’s own verification when a replacement switches to a fallback.

## Fallback and selection

Worker roles can set `fallback` to an ordered list of complete provider/model routes, with optional effort, mode and fast. A later layer replaces the list. Set `effortDowngrade: true` to allow the highest supported lower effort. Coordinators and grill cannot use fallback.

The built-in map treats Claude, Codex, Pi `openai-codex/*`, OpenCode `github-copilot/*` and Antigravity `gemini-4-neon` as subscription routes. Other routes use API billing. Configuration cannot override billing. A move to a different billing type requires the requester’s exact approval words. For Antigravity, disable AI credit overages in the signed-in account to stop at the subscription limit.

Run `caffeine route pick --pin <routes.json> --role <role>` or `--all` at kickoff. Use `--attempt <key>` for safe retries. After a provider failure, use `--failed --failed-kind unavailable|provider-error --reason "<reason>"`. For a failed checkpoint reviewer also pass `--failed-attempt <launch-token>` to identify the failed selection and `--attempt <new-recovery-key>` for retries. If another reviewer has moved the role, the new selection or pending decision stays intact. A candidate with a different billing type needs `--approve <index> --approval "<words>"` or `--decline`. Each verification, and each pick that records an event or uses an attempt key, appends one JSON line to `route-events.jsonl` beside the pin, containing its sequence, time, operation, optional attempt, normalized request and output, and ordered events. A pick without an attempt key that leaves every selection unchanged appends nothing. An attempt key is bound to its request: an exact retry replays, while a different request with that key fails. Approval applies only to the named candidate. If it becomes unusable, approval exits 6 and records `approval-lapsed`; the next pick checks later candidates and may ask again. A repeated attempt returns a historical receipt without another append, not a current launch decision. Before launch, pick again without `--attempt` or run `ls --pin --check`. The listing checks catalog availability only, not launch clearance: a recorded mismatch still stops the run (verify exit 4 / pick exit 1). An incomplete final line is discarded as a whole; `caffeine route ls --pin <routes.json>` shows the current route and history.
