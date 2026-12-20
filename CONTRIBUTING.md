# Contributing to Caffeine

Agents working in this repo should start from [AGENTS.md](AGENTS.md). This page covers the maintainer tasks that don't belong in the user README.

## Branch workflow

Start changes from `develop` and open each pull request against `develop` with `gh pr create --base develop`. GitHub defaults to `main`, so select `develop` explicitly in the web UI. If you retarget a PR, push a new commit or reopen it to run checks against the new base.

To promote the integrated changes, open a PR from this repository’s `develop` branch to `main`. Use a merge commit to preserve the shared history. Afterward, sync `main` back into `develop` through a PR so the next promotion includes the latest merge commit. Releases use `main`.

Both branches require an up-to-date PR and the `required` GitHub Actions check, including for admins. On `main`, also require `develop-to-main`. That check verifies the source repository and branch before CI checks out the code.

## Build from source

Run `./install` in a checkout to build and link the commands. The installer uses your installed Bun, or runs the pinned Bun version through npm for the build. When a listener is running, develop in a separate checkout.

The repository root owns the Bun workspace, lockfile, TypeScript, Oxlint and Biome. Each app, package and plugin declares its own dependencies. The optional listener has its own npm lockfile for prebuilt installations. The [benchmark runner example](examples/benchmarks/build-runner/README.md) can be copied separately. For a fresh development checkout, use Bun 1.4.4 and Node.js 24 or later. Run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run check
```

Use workspace exports for imports across packages, including in runtime tests. For example, import `openBridge` from `@caffeine/lark/bridge`. Within a workspace, use relative imports such as `./bridge.ts`. For a subprocess that needs a source file, resolve the workspace export before spawning it. Keep actual filesystem paths for build inputs, release bundles and checks that run before installation.

When updating an older checkout, `caffeine update` reads the previous profile and rebuilds at the root. If the old publisher is still installed, the installer links missing skill references under `automation/caffeine/skills/` to their new locations. This keeps saved handoffs readable without changing their receipts. Update any listener service that points to the previous directory. The [listener guide](runtime/lark/README.md#install-the-listener) covers the new paths. Keep using the same environment file and state directory.

Run `bun run build` for the full build, `bun run build:minimal` for the minimal build, or `bun run build --core-only` for the core-only build. Run `bun run lint` or `bun run typecheck` for individual checks.

The default install and full release include reporting and messaging. For a smaller source install, choose a profile before running `./install` from the repository root.

| Build | Included commands | Build from the repository root |
| --- | --- | --- |
| Full | All commands, including Slack and Lark | `sh scripts/build-runtime.sh` |
| Core only | All local commands, including the board and performance reports | `sh scripts/build-runtime.sh core-only` |
| Minimal | Delivery, checkpoints, jobs, all runtimes, routes, Blueprint, Benchmark, scoring and Upgrade | `sh scripts/build-runtime.sh minimal` |

Each command installs the dependencies for its profile using Bun or npm’s temporary Bun. To verify a minimal build directly in a fresh checkout, run these commands in the repository root.

```sh
bun install --production --omit=optional --frozen-lockfile
bun run build --minimal
bun run check:bundles --minimal
node runtime/workflow/blueprint.mjs list --json
```

For core only, omit `--omit=optional` and replace both `--minimal` flags with `--core-only`. The build records the profile and file list in `.node-runtime` and removes omitted bundles. `caffeine update` keeps the selected profile. After a production-only install, repeat the frozen development install above before running the root checks. Saved runs and performance samples survive profile changes.

The [build script](scripts/build.ts) minifies Node entry points and shares code across commands. Package every path in `.node-runtime`, including the generated chunks. The `intake-task` scripts share their own chunks so the skill directory can still be copied separately.

From the root, run `bun run check:bundles` with the build’s profile flag to verify the manifest, file contents and uncompressed size. The limits are 880 KiB for minimal, 960 KiB for core only and 1,280 KiB for full. Each limit includes the Pi extension and counts each chunk once. The performance CLI's 24 KiB limit includes its shared imports.

The [Core isolation workflow](.github/workflows/core-isolation.yml) builds with required dependencies alone, then tests both reduced builds with their omitted source directories removed. The [isolation tests](tests/runtime/core-only.test.ts) check the two required dependencies, reporting imports and the [24 KiB performance CLI limit](docs/bug-faq.md#why-did-the-performance-cli-bundle-grow-to-197-kb). The [live Lark regression check](runtime/lark/README.md#verify-saved-deliveries-against-lark) runs separately on a configured host.

## Check the README

To update the [project README](README.md), use [update-readme](skills/update-readme/SKILL.md) in the checkout. For example, paste this into Codex. In Claude Code, start with `/update-readme`.

```text
$update-readme Check the quick start against the installer and setup guide.
Fix outdated steps and keep the chat prompt copyable.
```

Run `node --test tests/readme.test.mjs` from the repository root with Node.js 24. The pull request workflow compares the chat prompt with the setup guide and checks links and anchors in the README, setup guide, and [CLI reference](docs/cli-reference.md). It also checks artwork, installation URLs, command names, and the default workflow diagram. It runs offline and does not execute examples from Markdown. Check external links and rendered diagrams separately.

## Check a change

For a first-party integration, check its interfaces against [Plugin Contract v1](docs/plugin-contract.md). Run `bun run typecheck` from the root to check the declarations, then exercise the affected adapter through its existing tests. Run `bun test ./tests/runtime/import-boundaries.test.ts` from the repository root to check binding ownership and optional imports. Required CI runs this test with development dependencies.

[CI](.github/workflows/ci.yml) compares the complete PR merge result with `develop`. The [selector](scripts/ci-checks.mjs) combines the checks below for feature PRs and explains the selection in the run summary. A new commit cancels the previous run for that PR.

| Changed files | PR checks |
| --- | --- |
| Markdown in `docs/`, files in `examples/`, the standalone tour (`brand/demo/` and `brand/scripts/tour-voice/`), root and workspace guides (`README.md`, `AGENTS.md`, `CLAUDE.md`), `CONTRIBUTING.md` and the brand, Lark runtime and npm READMEs | README checks only. Example tests and tour playback remain manual. |
| Added or modified `tests/readme.test.mjs` | README checks only. Other changed files still select their usual checks. |
| Added or modified `*.test.ts` files under `tests/runtime/` | README, lint, types, import boundaries, build and the changed tests on Ubuntu |
| This repo’s `.caffeine/factory.yaml` or built-in worker profiles | Static checks, build and factory schema tests |
| TypeScript in `plugins/slack/src/` or `packages/reporting/src/` | Static checks, build, bundle validation and comparison, build profiles, plugin contracts and core isolation. Slack adds listener and outbound tests. Reporting adds performance, board, checkpoint, delivery and workflow tests. |
| Lark plugin TypeScript or `runtime/lark/blueprint.yaml` | Parity and core isolation plus Lark, saved state, listener routing, plugin contract and build profile tests |
| Shared messaging source | Lark checks plus the shared plugin suite |
| Bundled `SKILL.md` files or Markdown under a skill’s `references/` directory | Parity and core isolation plus skill scope, portable resources, factory schema, interview and runtime selection tests |
| Release and npm scripts, `scripts/package-runtime.sh`, logo and social SVGs | Parity and core isolation, including both archive size checks |
| Other code, fixtures, dependencies, workflows, deletions or file type changes | Parity, core isolation and smoke tests for shared utilities, the workflow engine, plugin contracts and build profiles |

Selected runtime tests run together in one Ubuntu job, alongside parity checks when needed. If CI cannot read the diff against `develop`, selection fails. **CI / required** checks that every selected job passed and only unselected jobs were skipped. To exercise the selector and gate locally after installing dependencies, run `node --test tests/ci-checks.test.mjs`.

Every promotion PR from `develop` to `main` and every push to `main` runs full CI. One Ubuntu job runs the entire runtime suite with `bun run test:runtime`. The parity job runs lint, type checks, bundle checks, runtime parity, repository tests and archive size checks. The PR summary compares [bundle bytes and direct dependencies](scripts/bundle-report.mjs) against the base using the same Bun version. Both jobs and core isolation must pass. Only [release preview](#preview-a-release) runs the installer tests and macOS checks in Actions.

Run the commands in each workspace’s `AGENTS.md` from the repository root. Edit the TypeScript sources and run `bun run build` before testing generated Node commands. The Lark, GitHub and Paseo fixtures use temporary files and need no credentials.

- For one file, run `bun run lint plugins/lark/src/bridge.ts` and `bun run format plugins/lark/src/bridge.ts`. Add `--write` to the format command to apply changes.
- For checkpoint recovery, run `bun run test:recovery` before the first review. It selects the Paseo and Herdr tests marked `recovery case`. Reuse a full run on the same candidate if it already covered them.
- For runtime tests alone, run `bun run test:runtime`. For shared workflow changes, also run `node --test tests/*.test.mjs`. If running the Node suite on its own, build first with `sh scripts/build-runtime.sh` because setup tests restrict `PATH`.
- After a full build, run `bun run parity` to check Node bundles against saved outputs and compare selected commands with their Bun source. The Node child runs without Bun on its `PATH`. Run `bun run bench` for the [initial delivery benchmark](packages/core/src/bench/initial-delivery.ts).

`bun run test` builds the full runtime, runs the runtime’s Bun tests, then runs the repository’s Node tests. The [root command test](tests/root-commands.test.mjs) checks build flags, ordering and early exit with stubbed tools. `bun run check` runs lint, type checking, a full build, both test suites and bundle validation in that order. It stops at the first failure and reuses the build throughout.

## Check the Node archive

The [packager](scripts/package-runtime.sh) takes installation files, skills, profiles, guides, the [built-in preset config](blueprints/presets.json), the [audit Blueprint](blueprints/agent-overbuilding-audit.yaml), the [TLA review Blueprint](blueprints/tla-review.yaml), their [shared workers and export manifest](warp-factory-component-exports.yaml) and runtime resources from the release commit. Each profile builds in a temporary directory so packaging preserves the local build. The archive includes every file in its runtime manifest. The delivery benchmark still reads its dispatch fixture at runtime. The archive keeps that fixture and the README artwork. [Documentation links](scripts/release/archive-docs.mjs) to omitted files point to the same commit on GitHub.

From a clean checkout, run the archive checks used in release preview. Full CI passes `--size-only` before each archive path to stop after checking compressed and expanded sizes.

```sh
out="$(mktemp -d)"
sh scripts/package-runtime.sh "$out/caffeine-node.tar.gz"
sh scripts/release/smoke.sh "$out/caffeine-node.tar.gz"
sh scripts/package-runtime.sh --minimal "$out/caffeine-node-minimal.tar.gz"
sh scripts/release/smoke.sh --minimal "$out/caffeine-node-minimal.tar.gz"
```

The [smoke test](scripts/release/smoke.sh) reports both sizes in the Actions summary. The full limits are 768 KiB compressed and 2,560 KiB expanded. The minimal limits are 576 KiB and 1,920 KiB respectively. Expanded sizes include tar headers. These limits cover the distributed package before installation of optional listener dependencies. The check then installs the archive without a source rebuild and exercises both hosts and the CLI. It checks listener usage on full and verifies that minimal omits reporting and messaging.

## Preview a release

Caffeine versions the command, runtime, skills and profiles together. Wait for **CI / required** on the latest push to `main`. Run [Preview release](.github/workflows/release-preview.yml) from `main` in Actions. Choose patch for fixes or minor for new capabilities. Before 1.0, use minor for breaking changes. Choose major to declare 1.0 or for later breaking changes. Include migration instructions for breaking changes. The first version is always `v0.1.0`.

Preview tests installation and filesystem behavior on macOS, then runs [installation and update tests](tests/install-skills.test.mjs) on Ubuntu for minimal, core-only and full builds. It compares published versions with Git tags, lists merged changes and tests both archives with fresh installations. All checks must pass before the preview artifact is uploaded.

Review the summary and download `caffeine-preview` within seven days. It contains both archives, their SHA-256 checksums, notes and a shared manifest. A preview creates no tag or public release. Start a new preview if main changes or the artifact expires.

## Publish a release

Run [Publish release](.github/workflows/release-publish.yml) on `main` only after reviewing the preview. Copy its numeric run ID, proposed version including `v` and full commit SHA into the three fields. Submitting the run approves publication. The workflow checks the preview’s origin, digest, version and current CI, uploads the exact tested files to a draft, verifies the downloads and publishes it with its tag. Check the release link in the summary. Pushing a tag alone does not publish.

If a transfer fails, rerun with the same inputs while the preview is current. The controller resumes a matching draft and verifies a matching published release without replacing its files. If main or the previous release changes, start a fresh preview. Inspect any conflicting draft or orphan tag before retrying. Remove an obsolete unpublished draft only after confirming its contents and owner. Leave published versions intact and ship corrections as a new patch. See [installation and rollback](docs/cli-reference.md#install-options).

## Publish the npm package

Download `caffeine-node-minimal.tar.gz`, `release-manifest.json`, and `SHA256SUMS` from the same published GitHub release. Run the [npm packer](scripts/npm/README.md#pack-a-published-release) and test the resulting tarball through npx and bunx. Check that `--version` reports the selected release, `blueprint list --json` returns the built-in Blueprints, and `install codex` links the command and skills in an isolated home.

Sign in to npm as a maintainer. Publish the tested tarball with its release version in the filename, as in this example.

```sh
npm publish ./getcaffeine-0.3.0.tgz --access public --tag latest --ignore-scripts --registry=https://registry.npmjs.org/
```

Verify `npm view getcaffeine@latest version bin dist.integrity` against the tested tarball, then run `npx getcaffeine@latest --version` and `bunx getcaffeine@latest --version` with fresh caches. If a publish attempt ends without a clear result, check the registry for that version and tarball integrity before retrying.

## Change a skill

Every bundled skill follows the [authoring guide](skills/author-skill/SKILL.md). Check one request that should trigger the skill and one that should take a different route. For a read-only assessment, use the [review guide](skills/review-skill/SKILL.md).

## Audit tests and agent instructions

From the Caffeine checkout, preview the [agent overbuilding audit Blueprint](blueprints/agent-overbuilding-audit.yaml) and send it as a self-contained brief to your configured worker.

```sh
caffeine board --blueprint blueprints/agent-overbuilding-audit.yaml --view blueprint --snapshot
caffeine job start --checkout . --key overbuilding-audit-001 --brief blueprints/agent-overbuilding-audit.yaml
```

Use a fresh key for each audit and when starting with a revised brief. On retries, reuse the key with the same checkout and brief.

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

Scoring rules are in the [comparison procedure](skills/deliver-task/references/compare-runs.md).

The [tool output trial](examples/benchmarks/tool-output/README.md) compares a full evidence read, a 2,000-token preview and local context-mode search on five fixed verification tasks.

## Harvest a benchmark task

Use a merged PR to turn its issue brief into a draft benchmark. Run `caffeine bench init` once in the project. Replace `N` with the PR number.

```sh
caffeine bench harvest --pr N [--suite slug] [--issue M] [--slug task-slug] [--prompt-file FILE] [--criteria-file FILE] [--repo DIR]
```

Harvest reads GitHub and writes a draft under `.caffeine/benchmarks/`. Read the task before committing it. When a PR closes several issues, select the task issue with `--issue`. Run `caffeine bench check` to validate the files.

Harvest never overwrites an existing task. In an existing suite, write each `tasks` entry on its own line.

The brief's success criteria section can be headed `How will we know it worked`, `How we'll know it worked`, `Acceptance`, or `Acceptance criteria`. Harvest omits those criteria and delivery-only sections from the prompt. The delivery-only headings are `Checks for the PR`, `Checks for the pull request`, `Routes`, `Coordinator`, `Delivery`, `Authorization`, `Pointers`, and `Left to the planner`. Headings can be Markdown headings or bold labels. Use the file options to supply either field directly.
