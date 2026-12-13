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
| Worker body, `skills`, stages, automations, runners, webhooks, and other execution fields such as secrets and network policy | Stop intake because Coffee Bean does not act on them. |

Other `x-*` namespaces are ignored. Unknown fields outside them stop intake. See [routes](routes.md) for precedence and route pins.

Save task-specific settings using the [task settings schema](task-settings.schema.json). Supply `requiredChecks: []` when the brief adds none. Repo and task check IDs are combined once, with repo IDs first. Map each required check ID to a project check from scripts, CI, or the confirmed test plan. Record an evidence gap when no check is known. Show the effective checks and role overrides when confirming the brief. Pin under a path unique to the scope revision and store the pin with the handoff.

```sh
node "$intake_skill/scripts/repo-config.mjs" --repo "$product_repo" --base "$baseline_sha" \
  --task "$task_settings" --out "$run_dir/required-checks.json"
```

Bun works in place of Node; omit `--out` to preview. The helper reads Git objects at the confirmed baseline. A configured pin records `settings_tree`, the Git tree ID for `.coffee-bean`. Without settings it keeps the v1 bytes with `config_blob: null`. Reusing identical bytes is allowed; different bytes at the same pin path stop. Resume with saved pins. If a pin is lost, recover it from the confirmed baseline and original brief. A Git revert applies to runs based on the revert. Before dispatch, if no route pin or claim exists, resume builds the route snapshot from the baseline. An existing `config.json` stops intake and names `factory.yaml`; there is no fallback or migration command.

Compatibility with Warp's product is untested. Warp's published examples use `schemaVersion: v1alpha1` and extra fields and do not validate against the 0.1 schemas. `harness.type` is passed through as the Coffee Bean provider ID, such as `claude`; availability is checked later. `claude-code` is not an alias for `claude`. The spec repository was created on 2026-12-09 and may change.

## Scorers and benchmarks

Keep scorer rubrics in `.coffee-bean/scorers/<slug>/scorer.md` and benchmark suites in `.coffee-bean/benchmarks/<suite>/suite.yaml` with tasks in `tasks/<task>.yaml`. Run `bean bench init` to add starter scorers and `bean bench check` to check the files. Both accept `--repo DIR`. `bean bench check` lists every problem with its path and then the valid scorers and suites; a scorer or suite with a reported problem is not listed. Grades are report only and never block a run or PR. Intake accepts these folders without reading them. The settings pin covers the whole `.coffee-bean/` tree, so editing a scorer changes the pin on a new baseline. Scoring (`bean score`), harvesting and replay are not built yet.

A valid file passes the published schemas at pinned Open Factory Spec commit `a2e08ab586c0c962b19a74cec89781c8bd6f88fa`; compatibility with Warp's own product is untested. Suite harnesses take `type` and `model` only. The published schema accepts `auth`, but Coffee Bean refuses it. Keys starting with `x-`, including `x-coffee-bean`, are ignored in these files. Scorer folder, suite folder and task file slugs use lowercase letters, digits and hyphens.

```markdown scorer
---
name: Task compliance
scopeMode: task
labels:
  - {value: pass, score: 1}
  - {value: fail, score: 0}
passingScore: 1
samplingRate: 25
---
Compare the result with the confirmed brief.
```

```yaml suite
name: Delivery replay
scopeMode: task
configurations:
  - name: opus-build
    workers:
      - worker: build
        harness: {type: claude-code, model: claude-opus-5-5}
tasks: [fix-readme-link]
```

```yaml task
title: Fix the install link in the README
prompt: The install link in README.md returns 404. Point it at docs/install.md.
successCriteria: The link resolves from the README and its label is unchanged.
startingRepoRefs: [github.com:acme/storefront@4b825dc642cb6eb9a060e54bf8d69288fbee4904]
```
