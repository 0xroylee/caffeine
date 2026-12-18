# Per-repo settings

Use `.caffeine/` for new projects. Keep existing `.coffee-bean/` settings in place until the project moves the whole directory. Caffeine accepts the previous `x-coffee-bean` spelling. Defining both names in a mapping or committing both settings directories stops intake.

Commit these files at the product repo root using the [Open Factory Spec at the pinned commit](https://github.com/warpdotdev/open-factory-spec/tree/a2e08ab586c0c962b19a74cec89781c8bd6f88fa), `schemaVersion: "0.1"`:

`.caffeine/factory.yaml`:

```yaml factory
schemaVersion: "0.1"
name: storefront
repositories: [{owner: acme, name: storefront}]
workerDefaults: {model: auto}
x-caffeine:
  requiredChecks: [unit-tests]
  reviewScopes:
    - id: data-integrity
      when: Changes saved orders
      focus: Retry and partial writes
      mode: required
    - id: architecture
      when: Changes module interfaces
      focus: Compatibility of callers
      mode: advisory
```

`.caffeine/workers/coordinator-long/worker.md`:

```markdown worker
---
workerRole: foreman
---
```

`.caffeine/workers/build/worker.md`:

```markdown worker
---
harness: {type: opencode, model: opencode-go/deepseek-v4-pro, reasoningLevel: high}
---
```

The worker body must be empty. The required lead is `coordinator-long` with `workerRole: foreman`; no other worker may set `foreman`. Other worker folders are `coordinator-short`, `plan`, `plan-specialist`, `build`, `build-mechanical`, and `review`. `grill` has no folder; it stays a host setting.

YAML anchors, aliases, tags, directives and non-printable source characters are not accepted in factory settings or worker files.
Double-quoted `\u` and `\U` escapes must decode to well-formed Unicode: a lone surrogate half is refused, while a pair such as `"\uD83D\uDE00"` reads as one character. Escaped line breaks in double-quoted scalars are refused.

`harness.type`, `model`, and `reasoningLevel` map to provider, model, and effort. A model may be set alone to inherit the earlier provider; a type requires a model. Worker `x-caffeine` accepts `mode`, `fast`, `fallback`, `effortDowngrade`, and `skills`. Factory `x-caffeine.requiredChecks` lists check IDs. `workerDefaults: {model: auto}` keeps each role's built-in or host default.

| Spec fields | Caffeine behavior |
| --- | --- |
| `harness`, worker `x-caffeine`, factory `x-caffeine.runtime`, `x-caffeine.requiredChecks` and `x-caffeine.reviewScopes` | Applied to [runtime selection](#runtime-selection), routes, checks or [review scopes](#review-scopes). |
| `schemaVersion`, `name`, `description`, `repositories`, `codeForges`, `workerRole` | Validated, but repository and forge descriptions are not checked against the product. |
| `workerDefaults: {model: auto}` | Keeps role defaults. |
| Shared and worker `skills/` folders and `x-caffeine.skills` | Select [worker skills](#worker-skills). |
| Worker body, unsupported stage types, automations, runners, webhooks, and other execution fields such as secrets and network policy | Stop intake because Caffeine does not act on them. |

Other `x-*` namespaces are ignored. Unknown fields outside them stop intake. See [routes](routes.md) for precedence and route pins.

Save task-specific settings using the [task settings schema](task-settings.schema.json). Supply `requiredChecks: []` when the brief adds none. Repo and task check IDs are combined once, with repo IDs first. Map each required check ID to a project check from scripts, CI, or the confirmed test plan. Record an evidence gap when no check is known. Show the effective checks and role overrides when confirming the brief. Pin under a path unique to the scope revision and store the pin with the handoff.

```sh
node "$intake_skill/scripts/repo-config.mjs" --repo "$product_repo" --base "$baseline_sha" \
  --task "$task_settings" --out "$run_dir/required-checks.json"
```

Bun works in place of Node; omit `--out` to preview. The helper reads Git objects at the confirmed baseline. A configured pin records `settings_tree`, the Git tree ID for `.caffeine`. Without settings it keeps the v1 bytes with `config_blob: null`. Reusing identical bytes is allowed; different bytes at the same pin path stop. Resume with saved pins. If a pin is lost, recover it from the confirmed baseline and original brief. A Git revert applies to runs based on the revert. Before dispatch, if no route pin or claim exists, resume builds the route snapshot from the baseline. An existing `config.json` stops intake and names `factory.yaml`; there is no fallback or migration command.

Compatibility with Warp's product is untested. Warp's published examples use `schemaVersion: v1alpha1` and extra fields and do not validate against the 0.1 schemas. `harness.type` is passed through as the Caffeine provider ID, such as `claude`; availability is checked later. `claude-code` is not an alias for `claude`. The spec repository was created on 2026-12-09 and may change.

## Executable blueprint

Use `caffeine blueprint preview --repo "$product_repo" --base "$baseline_sha" --task "$task_settings" --json` to validate the committed graph before launching workers. A root `blueprint` supports flat Open Factory stages with a declared worker, prompt, outgoing edges and `x-caffeine.action`. The supported sequence is optional plan, build, checks, optional QA stages, independent review and delivery. Send failures to fix and recheck. Use `x-caffeine.check` on a QA stage to name a trusted required check. Unknown actions and bypasses fail validation. Keep the display-only board YAML separate.

Put optional `workflowPolicy` under factory `x-caffeine` or at task top level. Task fields override individual repository fields. Supported sections are `checkpoints.strategy` (adaptive or explicit), `review.parallel`, `review.maxReviewers` (1–3), `recovery.maxAttempts`, `recovery.maxReviewRounds` (1–1000), `recovery.reviewRoundsBeforeInvestigation`, `recovery.repeatedFailure` (replan), and `delivery.target` (local or pr). The saved graph and policy govern execution under the confirmed permissions. Follow [runtime operations](../../deliver-task/references/runtime.md) for the selected route.

## Worker skills

Commit skills under `.caffeine/skills/<name>/` to share them across workers, or under `.caffeine/workers/<role>/skills/<name>/` to give them to a single worker. Each folder needs a regular `SKILL.md` with a matching `name` and nonempty `description` in YAML frontmatter. Keep relative references and scripts inside the skill folder. Caffeine reads project skills and their regular companion files from the confirmed baseline. Project and host skill snapshots exclude `.git` and names beginning with `.env`, including directories, regardless of case.

```text
.caffeine/
  factory.yaml
  skills/order-domain/SKILL.md
  workers/
    coordinator-long/worker.md
    build/
      worker.md
      skills/order-migrations/SKILL.md
      skills/order-migrations/references/retry.md
```

To opt into installed host skills, add `x-caffeine.skills: [skill-name]` to the factory or an individual worker. Add `skills` alongside any existing keys in the `x-caffeine` mapping. Names use lowercase letters, digits, and single hyphens between segments. Each list contains unique names. For example, `.caffeine/workers/build/worker.md` can select an installed skill alongside a model override.

```markdown
---
harness: {type: codex, model: gpt-6.2-sol, reasoningLevel: medium}
x-caffeine: {skills: [verify-migrations]}
---
```

For a matching name, Caffeine checks the worker's committed skill, the shared committed skill, then host installations requested by the worker or factory. Both host declarations search `~/.agents/skills`, `${CODEX_HOME:-~/.codex}/skills`, `${CLAUDE_CONFIG_DIR:-~/.claude}/skills`, and `${PI_CODING_AGENT_DIR:-~/.pi/agent}/skills` in that order. Installer links to skill directories are supported. A malformed installation is reported at its location.

```sh
caffeine blueprint preview delivery --repo . --base HEAD
caffeine blueprint preview delivery --repo . --base HEAD --json
```

Preview shows which skills each worker selects, which copies are shadowed, and where it searched for missing names. Preview still exits successfully when a skill is missing. A missing or malformed selected skill blocks dispatch for the affected worker. Install or repair the skill in a searched host location and retry. Once selected for a run, the saved skill version and its companions are reused on retry and resume. Host locations and skill contents stay out of the repository settings pin.

## Acceptance boundaries

An optional `workflowPolicy.acceptance` supplies shared criteria for every checkpoint. Give `supported` and `invariants` nonempty lists of distinct nonblank strings. The optional `excluded` list may be empty. A task supplying this object replaces the repository object as a whole. Keep all mandatory project rules and required checks. A task cannot waive correctness by changing these criteria.

```json
{
  "requiredChecks": ["inventory"],
  "workflowPolicy": {
    "acceptance": {
      "supported": ["Local CSV files with up to 100 rows"],
      "invariants": ["A rejected file leaves every saved count unchanged"],
      "excluded": ["Simultaneous imports from different machines"]
    },
    "recovery": {"maxAttempts": 5, "maxReviewRounds": 2}
  }
}
```

Preview the settings before launch. Each completed review across all scopes consumes one round. Missing evidence and adjudication on the same candidate stay in that round. Failed checks consume attempts but no review round. Either cap can prevent another fix. Omit the review limit to retain the original time and token budgets without a separate round cap.

## Adaptive model routing

For a committed `x-caffeine.routing` policy or an explicit task `routing` override, record the workload in the task settings before pinning. Use `workload.complexity` (mechanical, routine or complex), `risks` (architecture, data-integrity, compatibility, concurrency or publication), `exploration`, `previousFailures` and `budget` (normal or constrained). Base the classification on the brief and actual evidence. Use `caffeine blueprint preview --repo "$product_repo" --task "$task_settings" --json` to inspect the decision and verify the selected roles with the usual route checks.

With `strategy: adaptive`, use `planning.default` and `planning.exploration` for astra, fable, sonnet or opus. Implementation keys are mechanical, routine and complex with luna, terra, sonnet or opus. Reserve Astra builds for explicit requester selection under [route settings](routes.md#select-an-alternative-before-pinning). Review keys are correctness and architecture with sol, astra, sonnet or opus. Use explicit role settings first. Keep the default routes when a profile is absent. A task routing block replaces the repository block. Use `strategy: fixed` for Herdr. A recommendation from `caffeine performance report` is evidence for a future decision. It cannot change the current run.

## Runtime selection

Use `x-caffeine.runtime` in the baseline factory file for the repository preference. For example, add `runtime: paseo` alongside `requiredChecks`. An explicit task preference such as `{"requiredChecks":[],"runtime":"herdr"}` overrides it. The known names are `paseo`, `herdr` and `orca`. Paseo handles Lark and PR delivery. For a reviewed change in the checkout, use [local delivery](../../deliver-task/references/runtime.md#local-delivery) on Paseo, Herdr or a dedicated Orca host with at least one effective required check. The example Herdr request is incompatible with the PR handoff. For Lark, include `Delivery runtime: NAME` on its own line in the confirmed brief only for an explicit request.

The settings and route pins preserve an explicit selection. With no preference, both keep their original format and default to Paseo. On resume use the [saved runtime](../../deliver-task/references/runtime.md#resume). Local jobs have separate host settings.

## Scorers and benchmarks

Keep scorer rubrics in `.caffeine/scorers/<slug>/scorer.md` and benchmark suites in `.caffeine/benchmarks/<suite>/suite.yaml` with tasks in `tasks/<task>.yaml`. Run `caffeine bench init` to add starter scorers and `caffeine bench check` to check the files. Both accept `--repo DIR`. `caffeine bench check` lists every problem with its path and then the valid scorers and suites; a scorer or suite with a reported problem is not listed. Grades are report only and never block a run or PR. Intake accepts these folders without reading them. The settings pin covers the whole `.caffeine/` tree, so editing a scorer changes the pin on a new baseline. Scoring (`caffeine score`), harvesting and replay are not built yet.

A valid file passes the published schemas at pinned Open Factory Spec commit `a2e08ab586c0c962b19a74cec89781c8bd6f88fa`; compatibility with Warp's own product is untested. Suite harnesses take `type` and `model` only. The published schema accepts `auth`, but Caffeine refuses it. Keys starting with `x-`, including `x-caffeine`, are ignored in these files. Scorer folder, suite folder and task file slugs use lowercase letters, digits and hyphens.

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

## Review scopes

At intake translate explicit reviewer requests into task settings. For new reviewed deliveries include `reviewScopes` in the task file, using `[]` when there are no overrides. This pins `review_scopes` with the checks so publication requires a checkpoint plan even for one reviewer. The review route still selects the model. Keep historical pins unchanged on resume.

Use the optional `x-caffeine.reviewScopes` list in the factory example above for project defaults.

Use unique lowercase IDs starting with a letter and containing letters, digits or hyphens. Give each new scope a condition, focus and mode. The coordinator evaluates the condition against the change and records the evidence. These fields describe questions for review and grant no permissions.

For “Require architecture review, skip visual polish and check keyboard navigation when forms change”, the task file could contain

```json
{
  "requiredChecks": [],
  "reviewScopes": [
    {"id":"architecture","mode":"required"},
    {"id":"visual-polish","mode":"disabled"},
    {"id":"keyboard","when":"Changes forms","focus":"Complete the form using the keyboard","mode":"required"}
  ]
}
```

Task fields override matching repository fields by ID. If a scope comes from the coordinator instead, retain the partial override until planning. For example, a focus-only override for `correctness` keeps its required mode. Supply missing conditions and focus from the proposed scope or the confirmed task at planning. Disabled IDs stay in the pin so automatic selection cannot bring them back. Other repository scopes remain in effect. The coordinator fills uncovered risks at [planning and freeze](../../deliver-task/references/review.md#assign-checkpoint-reviews). Correctness always covers the complete checkpoint. It cannot be disabled or downgraded, and no mode changes the required checks.
