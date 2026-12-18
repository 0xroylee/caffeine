# Contributing to Coffee Bean Factory

Agents working in this repo should start from [AGENTS.md](AGENTS.md). This page covers the maintainer tasks that don't belong in the user README.

## Build from source

Run `./install` in a checkout to build and link the commands. The installer uses your installed Bun, or runs the pinned Bun version through npm for the build. For changes under `automation/coffee-bean`, follow [its guide](automation/coffee-bean/AGENTS.md).

The standard build includes the optional Lark plugin. To build just the core commands in a fresh checkout, run the following from `automation/coffee-bean` with Bun. The production install skips the listener SDKs. The build writes the core bundle list to `.node-runtime`.

```sh
bun install --production --frozen-lockfile
bun run build --core-only
bun run check:bundles --core-only
node workflow/board.mjs --view blueprint --snapshot
```

Use a full `bun install --frozen-lockfile` and `bun run build` before working on the plugin or running the full test suite.

The [Core isolation workflow](.github/workflows/core-isolation.yml) runs on pull requests that need full CI, with production dependencies only. It builds in a temporary directory without Lark source, checks listener dependencies and tests the installed CLI. The [live Lark regression check](automation/coffee-bean/lark/README.md#verify-saved-deliveries-against-lark) runs separately on a configured host.

## Check the README

To update the [project README](README.md), use [update-readme](skills/update-readme/SKILL.md) in the checkout. For example, paste this into Codex. In Claude Code, start with `/update-readme`.

```text
$update-readme Check the quick start against the installer and setup guide.
Fix outdated steps and keep the chat prompt copyable.
```

Run `node --test tests/readme.test.mjs` from the repository root with Node.js 24. The pull request workflow compares the chat prompt with the setup guide and checks links and anchors in the README, setup guide, and [CLI reference](docs/cli-reference.md). It also checks artwork, installation URLs, command names, and the default workflow diagram. It runs offline and does not execute examples from Markdown. Check external links and rendered diagrams separately.

## Check a change

[CI](.github/workflows/ci.yml) runs only the README checks for pull requests limited to `examples/`, Markdown under `docs/`, `README.md` and `CONTRIBUTING.md`. Tests under `examples/` are manual. Changes to skills, scorers, code or workflows still get full CI, even alongside examples. A new commit cancels the previous CI run for that PR.

Full CI splits the Ubuntu tests across three parallel jobs. A fourth Ubuntu job runs lint, type checks, bundle checks, runtime parity and installation tests. macOS checks installation and filesystem behavior. **CI / required** checks the README result on the short path and requires all five matrix jobs on the full path. Each push to `main` runs full CI and [tests a clean installation](scripts/release/smoke.sh) from the release archive.

To reproduce the suite, follow the [automation guide](automation/coffee-bean/AGENTS.md) and run `node --test tests/*.test.mjs` at the repository root after building. To replay one shard from `automation/coffee-bean`, run `bun test --shard=1/3 --parallel=2 --timings=../../.github/bun-test-timings.json` with the shard number from CI. The [timing hints](.github/bun-test-timings.json) estimate slower files in milliseconds. Bun still discovers new tests automatically.

## Preview a release

Coffee Bean versions the command, runtime, skills and profiles together. Wait for **CI / required** on the latest push to `main`. Run [Preview release](.github/workflows/release-preview.yml) from `main` in Actions. Choose patch for fixes or minor for new capabilities. Before 1.0, use minor for breaking changes. Choose major to declare 1.0 or for later breaking changes. Include migration instructions for breaking changes. The first version is always `v0.1.0`.

The preview compares published versions with Git tags, lists merged changes and tests a fresh archive installation. Review the summary and download `coffee-bean-preview` within seven days. It contains the archive, SHA-256 checksum, notes and manifest. A preview creates no tag or public release. Start a new preview if main changes or the artifact expires.

## Publish a release

Run [Publish release](.github/workflows/release-publish.yml) on `main` only after reviewing the preview. Copy its numeric run ID, proposed version including `v` and full commit SHA into the three fields. Submitting the run approves publication. The workflow checks the preview’s origin, digest, version and current CI, uploads the exact tested files to a draft, verifies the downloads and publishes it with its tag. Check the release link in the summary. Pushing a tag alone does not publish.

If a transfer fails, rerun with the same inputs while the preview is current. The controller resumes a matching draft and verifies a matching published release without replacing its files. If main or the previous release changes, start a fresh preview. Inspect any conflicting draft or orphan tag before retrying. Remove an obsolete unpublished draft only after confirming its contents and owner. Leave published versions intact and ship corrections as a new patch. See [installation and rollback](docs/cli-reference.md#install-options).

To configure `main` after a successful PR, require pull requests, select the GitHub Actions check named `required` under CI, and require branches to be up to date. The workflow itself does not edit branch protection.

## Change a skill

Every bundled skill follows the [authoring guide](skills/author-skill/SKILL.md). Check one request that should trigger the skill and one that should take a different route. For a read-only assessment, use the [review guide](skills/review-skill/SKILL.md).

## Benchmark two versions of a skill

The [planning benchmark examples](examples/benchmarks/planning/README.md) compare two skill revisions on a price editor, an inventory CLI and a one-link README fix. Open this repo in your assistant and paste:

```text
/deliver-task Compare intake-task at 0072a2e and 9b66c00 with a mock tracker and dispatcher.
Test a confirmed README fix, an undecided refund policy and a repeated confirmation after a lost dispatch receipt.
Run each case three times per version in fresh sessions. Alternate A/B order and fix the model, effort, tools and case inputs.
Record questions, dispatches, original-run recovery, input/output tokens, cache reads and elapsed time. Score behavior first. Compare costs only for pairs that both passed.
```

To exercise local delivery with real workers in a throwaway repo:

```text
/deliver-task Verify local delivery end to end in a disposable repo with a failing README check and a confirmed synthetic issue. Run plan, build, test and independent review. Save the original failure, passing checks, reviewed diff, verdict and any operator approvals.
```

Scoring rules are in the [comparison procedure](automation/coffee-bean/skills/deliver-task/references/compare-runs.md).

The [tool output trial](examples/benchmarks/tool-output/README.md) compares a full evidence read, a 2,000-token preview and local context-mode search on five fixed verification tasks.

## Harvest a benchmark task

Use a merged PR to turn its issue brief into a draft benchmark. Run `bean bench init` once in the project. Replace `N` with the PR number.

```sh
bean bench harvest --pr N [--suite slug] [--issue M] [--slug task-slug] [--prompt-file FILE] [--criteria-file FILE] [--repo DIR]
```

Harvest reads GitHub and writes a draft under `.coffee-bean/benchmarks/`. Read the task before committing it. When a PR closes several issues, select the task issue with `--issue`. Run `bean bench check` to validate the files.

Harvest never overwrites an existing task. In an existing suite, write each `tasks` entry on its own line.

The brief's success criteria section can be headed `How will we know it worked`, `How we'll know it worked`, `Acceptance`, or `Acceptance criteria`. Harvest omits those criteria and delivery-only sections from the prompt. The delivery-only headings are `Checks for the PR`, `Checks for the pull request`, `Routes`, `Coordinator`, `Delivery`, `Authorization`, `Pointers`, and `Left to the planner`. Headings can be Markdown headings or bold labels. Use the file options to supply either field directly.
