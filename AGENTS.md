# Working in Caffeine

## Engineering principles

1. **Build only our core.** Caffeine owns Blueprint, Benchmark and Upgrade. Integrate existing tools with thin adapters. If none can provide a supporting capability, document the gap and obtain an explicit exception from the requester before building it. Continue independent work.
2. **Reuse before rewriting.** Search this checkout and its dependencies first. Extend or refactor the working path, preserve its contracts and remove one redundant element at a time. Keep each removal only after checking behavior and quality.
3. **Ship the smallest useful improvement first.** Choose a user action that can work end to end, including installation and recovery. Add an abstraction when a concrete integration needs it.

During planning and review, apply the [ownership boundaries](docs/architecture.md#what-caffeine-doesnt-build). These are rules for developing Caffeine itself.

When creating or changing any bundled skill, follow [author-skill](skills/author-skill/SKILL.md). This includes the Caffeine skills.

To find an outcome, entry point or evidence, pull the matching row from the [feature map](docs/feature-map.md) with `rg` on its ID or a keyword. Each row is one line. Read the whole map only for a map review or sync. Use the [README](README.md) for installation and invocation.

Open a doc below only when the task needs it.

| Doc | What it covers |
|---|---|
| [architecture](docs/architecture.md) | Layers Caffeine owns, and the harnesses and runtimes it uses instead of replacing |
| [feature-map](docs/feature-map.md) | Outcomes, entry points and checks, one row each |
| [bug-faq](docs/bug-faq.md) | Recurring symptoms with causes and prevention checks |
| [delivery-handbook](docs/delivery-handbook.md) | First-change walkthrough from issue to reviewed PR |
| [install-workdesk](docs/install-workdesk.md) | Steps to install Caffeine in a product repo |
| [planning-trial](docs/planning-trial.md) | Trial results on extending the first working slice |
| [runtime-adapter-plan](docs/runtime-adapter-plan.md) | Design and acceptance plan for Herdr and Paseo workers |
| [CONTRIBUTING](CONTRIBUTING.md) | Source builds, releases and skill benchmark prompts |

Before editing an app, package or plugin, read the `AGENTS.md` beside its `package.json`. For shared setup and runtime checks, follow [Build from source](CONTRIBUTING.md#build-from-source) and [Check a change](CONTRIBUTING.md#check-a-change).

For new delivery work, use the [default delivery path](README.md#default-delivery-path). Bring the same confirmed issue brief into Paseo kickoff.

For changes to Caffeine, branch from `develop` and target `develop` in the PR. Only a [promotion from this repository’s `develop` branch](CONTRIBUTING.md#branch-workflow) can target `main`.

When publishing a PR to Caffeine, use [label-pr-by-area](skills/label-pr-by-area/SKILL.md). Use `module:skills` for the bundled skill collection and `module:caffeine` for the runtime workspaces when each is affected. Use `feature:<id>` for a changed capability in the feature map. Create missing labels in these namespaces as needed for the PR.

## Make the change

- Derive setup, acceptance checks and evidence from the target project. Keep stack-specific helpers conditional. Verify reusable workflow changes against a different kind of project before treating them as general defaults.

- State the observable outcome. Edit the skill or stage reference that owns the decision. Keep the entry point short and link shared rules from their owner.
- Put new guidance in the existing page that owns the topic. Add a Markdown file only when it serves a distinct reader task, is loaded by a tool or workflow, or preserves evidence used for verification. Make its use discoverable through a link, a documented loading convention, or the consuming code. When retiring a feature or workflow, remove Markdown that has no remaining use.
- Check the callers before changing a skill name, feature ID, verdict or worker contract. For worker changes, check both the [Codex profile](agents/codex/feature-map-sync.toml) and [Claude Code profile](agents/claude/feature-map-sync.md). For invocation changes, check the skill's metadata and [Claude settings](.claude/settings.json).
- When a mapped outcome, entry point, check or relationship changes, follow the [map sync procedure](skills/deliver-task/references/implement.md#sync-an-existing-product-map) before freezing the candidate. Map review is read-only. An explicit sync owns only the assigned map pages.

## Verify the decision

For a known symptom, check the bug FAQ. After confirming a reusable fix, update the matching entry with its reproduction and prevention check using the [bug-faq skill](skills/bug-faq/SKILL.md).

Start with the smallest realistic request through the affected entry point. Keep a reproducible failing case for each confirmed bug and generalize the behavior it should protect. For an implicit invariant, spell out its assumptions and observable result, then seek a proof or counterexample. Label the limits of a fixture or desk check. Use a narrower check when an end-to-end run cannot exercise the condition, and say what it covers.

For example, a reviewer finds an unreachable button and suggests aligning two labels. Only the demonstrated reachability failure enters the fix assignment. After it is fixed, optional alignment alone permits a pass when required checks succeed. Use the [verdict rules](skills/deliver-task/references/review.md#decide-and-act) to judge the result.

Verify changed relative links and anchors, parse any changed profile metadata, and run `git diff --check`. Use the [comparison procedure](skills/deliver-task/references/compare-runs.md) for claims about review quality, tokens or latency. Report document length separately.

## Find evidence

Use `rg` for wording and file paths. This collection is mostly Markdown and configuration, so direct reads are usually the shortest path.
