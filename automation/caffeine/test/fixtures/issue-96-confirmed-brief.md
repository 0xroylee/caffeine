## Confirmed brief, revision r1 (2026-12-11)

**Repo:** `0xroylee/caffeine`, base `main` @ `52e9ef5`
**Goal:** fix the four route-command follow-ups listed in #96. Also, use this run's independent review as the first live check of an OpenCode DeepSeek route verified from OpenCode's own records (the check left untested in #74/#75).

**Scope (one PR):**
1. `caffeine route verify` prints the Fast-tier mismatch reason once, naming the record, instead of once per daemon log line.
2. `caffeine route pick` writes no event line when the selection doesn't change.
3. Reading a saved attempt request rejects a non-worker role.
4. The task-settings shape has one owner, removing the duplicate definition between `repo-config.ts` and the routes module.

**Out of scope:** any other route behavior change, `caffeine job` (#95), releases.

**How we'll know it worked:**
- Each item has a regression test that fails without the fix (mutation check) and passes with it.
- Existing behavior is unchanged: v1 configs, old pins and the parity goldens still pass.
- The reviewer runs on the pinned `review` route, `opencode` / `opencode-go/deepseek-v4-pro` / high / mode `plan`. `caffeine route verify --role review` against the run pin returns exit 0, with the evidence read from `opencode.db`. Exit 2 or 4 is reported as a finding about the route system, not ignored.

**Checks for the PR:**
- in `automation/caffeine`: `lint`, `typecheck`, `build`, `test`, `check:bundles`, `parity`
- root `node --test tests/*.test.mjs` (after `build-runtime.sh`)
- `git diff --check`
- changed links resolve
- labels per `AGENTS.md`

**Routes:** pinned at `~/.local/state/caffeine/runs/caffeine-96-r1/routes.json`. All defaults, except review, which is set in the brief: `opencode` / `opencode-go/deepseek-v4-pro` / `high` / `plan`, billing `api`. No fallback is configured. If the DeepSeek route is unavailable or fails verification, stop and report it; don't switch reviewers.

**Coordinator:** short run, Claude Sonnet 5.5 High (`claude-sonnet-5-5`).

**Authorization:**
- Commit, push a task branch, and open one PR.
- Paid usage: only the DeepSeek review route above, for this run's review rounds. Approved in the requester's words: "start 96 with DeepSeek review".
- The parent session handles worker permission prompts within this scope.
- No merging, deploys, releases, or other paid model launches.

Requester confirmation: "start 96 with DeepSeek review"
