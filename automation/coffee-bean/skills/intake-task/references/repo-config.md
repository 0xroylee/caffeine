# Per-repo settings

Commit these files at the product repo root using the [Open Factory Spec at the pinned commit](https://github.com/warpdotdev/open-factory-spec/tree/a2e08ab586c0c962b19a74cec89781c8bd6f88fa), `schemaVersion: "0.1"`:

`.coffee-bean/factory.yaml`:

```yaml factory
schemaVersion: "0.1"
name: storefront
repositories: [{owner: acme, name: storefront}]
workerDefaults: {model: auto}
x-coffee-bean: {requiredChecks: [unit-tests]}
```

`.coffee-bean/workers/coordinator-long/worker.md`:

```markdown worker
---
workerRole: foreman
---
```

`.coffee-bean/workers/build/worker.md`:

```markdown worker
---
harness: {type: opencode, model: opencode-go/deepseek-v4-pro, reasoningLevel: high}
---
```

The worker body must be empty. The required lead is `coordinator-long` with `workerRole: foreman`; no other worker may set `foreman`. Other worker folders are `coordinator-short`, `plan`, `plan-specialist`, `build`, `build-mechanical`, and `review`. `grill` has no folder; it stays a host setting.

YAML anchors, aliases, tags, directives and non-printable source characters are not accepted in factory settings or worker files.
Double-quoted `\u` and `\U` escapes must decode to well-formed Unicode: a lone surrogate half is refused, while a pair such as `"\uD83D\uDE00"` reads as one character. Escaped line breaks in double-quoted scalars are refused.

`harness.type`, `model`, and `reasoningLevel` map to provider, model, and effort. A model may be set alone to inherit the earlier provider; a type requires a model. Worker `x-coffee-bean` accepts `mode`, `fast`, `fallback`, and `effortDowngrade`. Factory `x-coffee-bean.requiredChecks` lists check IDs. `workerDefaults: {model: auto}` keeps each role's built-in or host default.

| Spec fields | Coffee Bean behavior |
| --- | --- |
| `harness`, worker `x-coffee-bean`, factory `x-coffee-bean.requiredChecks` | Applied to routes or checks. |
| `schemaVersion`, `name`, `description`, `repositories`, `codeForges`, `workerRole` | Validated, but repository and forge descriptions are not checked against the product. |
| `workerDefaults: {model: auto}` | Keeps role defaults. |
| Worker body, `skills`, stages, automations, runners, webhooks, scorers, benchmarks, and other execution fields such as secrets and network policy | Stop intake because Coffee Bean does not act on them. |

Other `x-*` namespaces are ignored. Unknown fields outside them stop intake. See [routes](routes.md) for precedence and route pins.

Save task-specific settings using the [task settings schema](task-settings.schema.json). Supply `requiredChecks: []` when the brief adds none. Repo and task check IDs are combined once, with repo IDs first. Map each required check ID to a project check from scripts, CI, or the confirmed test plan. Record an evidence gap when no check is known. Show the effective checks and role overrides when confirming the brief. Pin under a path unique to the scope revision and store the pin with the handoff.

```sh
node "$intake_skill/scripts/repo-config.mjs" --repo "$product_repo" --base "$baseline_sha" \
  --task "$task_settings" --out "$run_dir/required-checks.json"
```

Bun works in place of Node; omit `--out` to preview. The helper reads Git objects at the confirmed baseline. A configured pin records `settings_tree`, the Git tree ID for `.coffee-bean`. Without settings it keeps the v1 bytes with `config_blob: null`. Reusing identical bytes is allowed; different bytes at the same pin path stop. Resume with saved pins. If a pin is lost, recover it from the confirmed baseline and original brief. A Git revert applies to runs based on the revert. Before dispatch, if no route pin or claim exists, resume builds the route snapshot from the baseline. An existing `config.json` stops intake and names `factory.yaml`; there is no fallback or migration command.

Compatibility with Warp's product is untested. Warp's published examples use `schemaVersion: v1alpha1` and extra fields and do not validate against the 0.1 schemas. `harness.type` is passed through as the Coffee Bean provider ID, such as `claude`; availability is checked later. `claude-code` is not an alias for `claude`. The spec repository was created on 2026-12-09 and may change.
