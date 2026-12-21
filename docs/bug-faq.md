# Bug FAQ

## Why can a checkout alias affect whether a PR handoff is accepted?

On a case-insensitive volume, try the same internal handoff using the checkout's usual spelling and a spelling with different case. A path-string comparison could accept the alias. The [delivery CLI](../apps/cli/src/delivery-main.ts) compares filesystem identities along the resolved path, including the nearest existing ancestor of a new path. The [host PR fixture](../tests/runtime/workers/host-publication.test.ts) checks the canonical handoff, a symlink and case aliases where the filesystem supports them. It also checks an external handoff through publication.

## Why could managed Paseo initialization prevent controller resume?

After a controller claims a run, initializing a managed workflow in that directory with separate valid settings could write a second journal and replace the workflow projection. The [Paseo initializer](../packages/delivery/src/paseo.ts) now checks ownership of the destination before writing. The [host PR fixture](../tests/runtime/workers/host-publication.test.ts) attempts initialization before and after controller evidence exists, retries an ordinary managed run and resumes the controller through publication.

## Why does GitHub publication ask me to protect and lock the head?

GitHub opens a PR by branch name. In a [simulated publication](../tests/runtime/open-reviewed-pr.test.ts), moving the head after the first check could open a PR on an unreviewed commit. The [publisher](../packages/publication/src/github-publication.ts) now checks [branch protection](plugins.md#select-the-publication-plugin) and rechecks the reviewed commit and tree before claiming a new PR. If the lock is missing or unreadable, restore it or the publishing account’s read access and retry. Existing PRs can still be reconciled.

## Why is Paseo waiting for a workspace?

When the workspace list lagged a successful create for more than two minutes, a retry could issue a second create and leave two matches. The [Paseo worker](../packages/messaging/src/paseo-delivery.ts) now retains `workspace.claim` across retries and checks the returned workspace ID against the local checkout when available. The [provisioning tests](../tests/runtime/lark/paseo-delivery.test.ts) age the claim by 121 seconds and then restore listing visibility.

Check the host’s workspace list and the job’s `workspace.json` before intervening. An empty list alone cannot establish that creation failed. If the outcome is uncertain, keep the claim. If the host confirms no workspace was created and no request is in flight, stop the worker and clear only the affected job’s `workspace.claim` before retrying.

## Why did an error handler throw while reading a message?

Passing `null` or `undefined` to the GitHub or publication error helper used to hide the original failure behind a second exception. Both now [extract a message safely](../packages/core/src/shared/error-message.ts) and retain the original cause. The [plugin tests](../tests/runtime/plugin-contract.test.ts) cover nullish values, strings, ordinary errors and objects with a message.

## Why did a merged Paseo run stay at the Deliver stage on the board?

Runs #204, #205 and #218 published and merged their PRs, but `caffeine board` showed them in progress. Their `paseo-state.json` stayed at `stage: deliver` with no deliver event, because nothing submitted the final `deliver` decision before `run-end.json` said `finished`. Run `caffeine workflow paseo current --run DIR --settings DIR/required-checks.json` on such a run to see the stage.

The [PR helper](../apps/cli/src/open-reviewed-pr-main.ts) now records the `deliver` pass through [`recordPaseoDelivery`](../packages/delivery/src/paseo.ts) after it verifies the PR and before it prints the URL. [Record the delivery](../skills/deliver-task/references/finish.md#record-the-delivery) covers local routes and a run whose helper predates the change. The [publication tests](../tests/runtime/publication-plugins.test.ts) check one deliver event after a rerun and after an interruption between the PR and the record. Existing run directories are not migrated, and runs closed by an owner waiver past the round cap stay out of scope.

## Why did a core-only install gain messaging after the rename?

Build with `--core-only` at `1e8a54f` and run `bean update` against the first Caffeine revision. In a local replay the installer looked for the manifest only under the new package directory, selected the full build and added listeners.

The [installer](../scripts/install-skills.sh) now checks `automation/caffeine/.node-runtime` and then `automation/coffee-bean/.node-runtime` when a Git checkout has no root manifest. It builds fresh Caffeine commands. The [update test](../tests/install-skills.test.mjs) checks the first migration and a later switch to full.

## Why did Git show thousands of untracked files after the Caffeine rename?

In a disposable clone, building Coffee Bean at `1e8a54f` and updating to Caffeine left the old dependencies and generated commands in `automation/coffee-bean`. The rename moved the ignore rules away from the old build directory. Git began listing the old output and could also list private listener settings.

The [compatibility rules](../.gitignore) keep that output and local listener state out of Git without deleting files. Run `node --test --test-name-pattern="upgrading a pre-rename checkout" tests/install-skills.test.mjs` to verify the [upgrade fixture](../tests/install-skills.test.mjs). It also checks that custom source files and the example configuration remain visible.

## Why did the performance CLI bundle grow to 197 KB?

After Plugin Contract v1 adoption, `caffeine performance report` imported the entire reporting plugin. Bun included the checkpoint reader and 49 Effect modules in `performance/cli.mjs` even though the report uses only samples. The [performance command](../packages/reporting/src/performance-main.ts) now imports the same typed sample reader as the board. The [saved group views](../plugins/lark/src/views.ts) use the progress reader without the sample store.

Before code splitting, the fix reduced the bundle from 197,457 to 16,620 bytes with Bun 1.4.4. The entry file now imports shared chunks. From the repository root, run `bun run build` and `bun run check:bundles` to check the [24 KiB limit including shared imports](../scripts/build.ts). Run `bun test tests/runtime/core-only.test.ts` to [check the build inputs](../tests/runtime/core-only.test.ts).

## Why did a local Orca delivery stay in preflight?

Pi 1.10.0 selected `minimal` when a model could not use `off`. The worker refused the assignment, but discovery retried the refusal as a missing connection. The [adapter](../packages/runtimes/src/orca-runtime.ts) now reports the expected and observed levels. Set a [supported thinking level](orca.md#switch-a-local-delivery) in the host profile for a new run. The [worker test](../tests/runtime/workers/orca-runtime.test.ts) checks that a mismatch stops submission and a matching level works.

## Why did the board say Herdr on an Orca run?

The shared progress writer used a fixed Herdr title. Run `caffeine board --run DIR --snapshot` on an Orca delivery. The [board](../packages/reporting/src/board-view.ts) now uses the saved runtime to correct that old default without changing the record. The [snapshot test](../tests/runtime/workers/delivery.test.ts) covers new progress, older snapshots, custom titles and Herdr labels.

## Why did Lark block a PR that passed review?

In [issue #156](https://github.com/0xroylee/caffeine/issues/156), Pi put matching begin and end markers around its findings. The saved report contained the same findings and review details without the markers. In [issue #161](https://github.com/0xroylee/caffeine/issues/161), Pi wrapped the entire report instead. The [worker](../packages/messaging/src/paseo-delivery.ts) accepts one matching pair for the assigned attempt around the findings or the full report. The findings and review details must still match the saved text. The [worker tests](../tests/runtime/lark/paseo-delivery.test.ts) change a marker, finding or verdict to check that the PR stays blocked.

The same pilot used a worker title like `builder: Lark example`. The role check missed the colon after `builder`. This title form now requires a matching verification record for that worker and role. A wrong ID, workspace or route still blocks the link.

Previously, a sent blocker notice stopped all checks. The [queue test](../tests/runtime/lark/delivery-queue.test.ts) restarts with that notice recorded and verifies that the same run can recover once its evidence passes. The listener checks the handoff, reviews and published head again before sharing the link. Leave the saved reports and queue untouched. If the head changes during recovery, a [delayed Slack retry](../tests/runtime/plugins/outbound.test.ts) cannot replace the new reason with the old one.

## Why did Lark ask which repository to use and offer Paseo or Herdr?

In the [handbook pilot](https://github.com/0xroylee/caffeine/issues/152), the listener already knew where to file. The [interview](../plugins/lark/src/grill-model.ts) used the destination to select feature-map evidence but omitted it from the prompt when no row matched. It now passes the configured repository whenever it matches the GitHub thread, including on a format retry. The [listener test](../tests/runtime/lark/workflow.test.ts) checks that this context reaches the interview before confirmation and stays out of Board requests. [Replay both cases](../examples/benchmarks/lark-intake/README.md#configured-repository) to check that a clear request gets a brief and a conflicting destination still prompts a question.

## Why did Caffeine cut a GitHub issue title off mid-sentence?

In [issue #148](https://github.com/0xroylee/caffeine/issues/148), the old listener copied the first 180 characters of a multi-sentence request. The title ended in “and”. [The shared title helper](../packages/messaging/src/github.ts) now uses the first sentence and shortens long titles at a word or grapheme boundary. [Title tests](../tests/runtime/plugins/issue-title.test.ts) replay the handbook request. The Lark and Linear intake tests check that the full request survives in the body.

## Why did a queued delivery start after the ready label was removed?

In the initial #146 candidate, fail the first backend call before it returns a run ID, remove the ready label and resume. The queue retried without checking the ticket. The [queue](../packages/messaging/src/delivery-queue.ts) now asks the [plugin](../packages/messaging/src/flow.ts) to recheck approval before launch. The [retry tests](../tests/runtime/plugins/flow.test.ts) hold closed, edited and unlabelled tickets and verify that a recorded run can still recover. They also switch Lark to its default listener and revoke readiness between reads. The queue persists the verification requirement, and the final ticket read checks both contents and readiness.

## Why could a changed Linear ticket get stuck after linking GitHub?

Change the ticket body while its link comment is being posted. The original confirmation became stale and another thread could not take over the claim. Send revised checks in the original thread. The [brief handler](../packages/messaging/src/flow.ts) now presents the current snapshot for confirmation. The [restart test](../tests/runtime/plugins/flow.test.ts) checks that the old approval cannot launch work and the new approval reuses one issue and link.

## Why did Lark ask for a GitHub URL in Linear mode?

Mention the bot with `釐清` and a Linear URL. The legacy GitHub handler used to consume the command before shared intake. The [bridge](../plugins/lark/src/bridge.ts) now passes the reference to the configured tracker. The [Lark test](../tests/runtime/lark/plugin-linear.test.ts) covers both a URL and an identifier and verifies that opening the brief starts no extra work.

## Why did publishing a preview fail with HTTP 415?

During the private release rehearsal, requesting the preview ZIP with `Accept: application/octet-stream` returned 415 before a draft was created. The [GitHub client](../scripts/release/controller.mjs) requests the Actions redirect with the GitHub JSON media type and uses the binary header only for release assets. Both downloads return bytes. Run `node --test tests/publish.test.mjs` to [check both request headers](../tests/publish.test.mjs), then verify a fresh preview and publication in a disposable repository.

## Why do three Lark parity checks fail with identical output on Node 24?

At `0693846`, run `bun run parity` from the automation package with `NODE_NO_WARNINGS=1`. The [Ubuntu job](https://github.com/0xroylee/caffeine/actions/runs/49446842702/job/152210079245) reported empty stderr for `lark-list`, `lark-status` and `lark-reply-null`, where the fixtures expected Node's experimental SQLite warning. The [comparator](../tests/runtime/parity/run.ts) treats that exact standalone warning as empty. Run parity with warnings enabled and disabled. A new CLI diagnostic must still fail the comparison.

## Why did the missing-command test invoke GitHub CLI on Ubuntu?

At `43f3e19`, run `bun test ./test/lark/process-parity.test.ts` from the automation package on a runner with `gh` in `/usr/bin`. The [Ubuntu job](https://github.com/0xroylee/caffeine/actions/runs/49444973899/job/152203663463) saw a login prompt instead of `spawnSync gh ENOENT`. The fixture removed its fake command but still searched system directories. The [parity test](../tests/runtime/lark/process-parity.test.ts) now searches only its fixture directory for every missing-command case. Run it under both runtimes through the same Bun test and check that the missing command is reported even with the real CLI installed.

## Why do two snapshots of the same blueprint show different retry counts?

The [board layout test](../tests/runtime/lark/board-layout.test.ts) compares snapshots selected by a flag and an environment variable. During a local run the retry average changed between snapshots. Without a state directory, the [performance store](../packages/core/src/performance/store.ts) fell back to the host’s home directory and read live samples. Both Bun and Node now use the fixture directory for `HOME` and `XDG_STATE_HOME`. From the built repository root, run `bun test ./tests/runtime/lark/board-layout.test.ts` while local deliveries are active. The snapshots must match.

## Why did the Herdr board test exit with a null status?

In the same Ubuntu job at `43f3e19`, the [board test](../tests/runtime/lark/board-herdr.test.ts) timed out after five seconds while launching successive snapshot commands. The runner killed a child and the assertion saw a null status. The test allows 30 seconds for all snapshots. Run `bun test ./tests/runtime/lark/board-herdr.test.ts` on the runner to verify that the unique pane, duplicate and offline assertions all finish.

## Why did the selector buffer test capture too little stderr?

Run `bun test ./tests/runtime/lark/grill-failure-parity.test.ts -t selector-stderr-buffer` at the built repository root. Two [Ubuntu](https://github.com/0xroylee/caffeine/actions/runs/49798043700/job/153422628722) [jobs](https://github.com/0xroylee/caffeine/actions/runs/49809618051/job/153462923120) captured 219,264 bytes, below the 256 KiB assertion. A retry can pass with unchanged inputs.

The [fixture](../tests/runtime/lark/grill-failure-parity.test.ts) called `process.exit(0)` immediately after reporting the selector error. In a controlled macOS reproduction with a 32 KiB nonblocking stderr socket and a delayed reader, the child returned the expected `ENOBUFS` diagnostic but only 32 KiB of stderr. Returning from the fixture lets the runtime finish writing. The same probe then received all 300,000 bytes. Keep the buffer threshold, payload and refusal checks together. Exact runner buffering on Ubuntu remains unconfirmed.

## Why did four delivery route tests fail together on Ubuntu?

On [PR #167](https://github.com/0xroylee/caffeine/actions/runs/49801484381/job/153434799372) and [PR #169](https://github.com/0xroylee/caffeine/actions/runs/49804928696/job/153446556572), the first route recovery case hit Bun’s five-second limit before the remaining cases reported missing files or worker failures. Each case calls the delivery worker repeatedly and temporarily changes the process environment. Check the first timeout before diagnosing the later failures.

From the built repository root, run `bun test ./tests/runtime/route-delivery.test.ts`. Each [route recovery case](../tests/runtime/route-delivery.test.ts) now has 30 seconds, matching the other multi-process delivery tests. In a disposable copy, a 5.2-second delay before the first worker call reproduced the timeout. The same case finished with the longer limit and still failed when the expected launch count was wrong.

## Why could a resumed Paseo review replace a completed reviewer?

At `a128f87`, save a required pass from reviewer A while B is missing. On a previously rejected tree, replay a legacy save that replaces A, then supply passes for the replacement and B. The controller reached delivery because it looked only for assignments still present in the latest plan.

[The recovery guard](../packages/delivery/src/paseo.ts) now checks completed required assignments and their original reports before accepting supplements. Use the `completedReviews` references in `current` to restore A’s assignment and exact report in an ordinary partial review. Replace B alone. A dispute can replace only the disputed report. When saved assignments overlap or a dispute split a completed group, include the exact `retainedReviews` references for the other scopes. If a legacy duplicate or its dispute lost or rewrote A’s report, use the recorded return to correction. This keeps the remaining review round available. [The regression cases](../tests/runtime/workflow/paseo.test.ts) check both replacement directions, preserve replay and keep advisory reports nonblocking.

## Why did a running coordinator still show `message-not-observed`?

On Paseo 0.21.1, a managed handoff from another agent reached the coordinator once, but `--check-delivery` returned `pending` and exit 2. The [receipt matcher](../packages/core/src/intake-task/initial-delivery.ts) only recognized user messages. Paseo recorded the assignment as a completed `agent_message` tool call with the packet in `agentMessage.text`.

Run the original dispatch command with `--check-delivery` against the same state. The fixed helper recovered the exact packet from the archived run and returned its call ID as `messageId` without resending. The [dispatch regression](../tests/runtime/dispatch-once.test.ts) checks that mixed duplicates, missing IDs, altered text and incomplete calls stay pending.

## Why did a correct review fail the frozen diff benchmark?

In the [reviewer comparison](../examples/benchmarks/planning/README.md#compare-pi-reviewers), trial `t07` caught the wrong Linux link and passed the corrected file. The runner compared `**VERDICT: NEEDS_CHANGES**` literally with `NEEDS_CHANGES`. The [scorer](../examples/benchmarks/planning/review_diffs.py) now removes bold formatting around the final line before reading its label. The [regression test](../examples/benchmarks/planning/test_review_decisions.py) checks both verdicts and rejects a PASS followed by a qualification.

## Why does the local run show checkpoints while the selected thread shows none?

On a case-sensitive filesystem, configure delivery for `user/product` and save the GitHub issue URL with `User/Product`. The board used the URL spelling as a directory name and missed both the handoff and worker evidence. The [board lookup](../plugins/lark/src/board-view.ts) now matches repository names case-insensitively and uses the spelling on disk. It refuses ambiguous directories. The [checkpoint tests](../tests/runtime/lark/checkpoints.test.ts) check the exact path and selected run. The [Workers test](../tests/runtime/lark/board.test.ts) exercises the same lookup for review evidence.

## Why does a Paseo job still say `submitting` after the worker replied?

A brief ending in a newline reached the worker once, but Paseo 0.21.3 removed trailing whitespace in its timeline. The original receipt check waited for the exact file contents. Run `caffeine job status JOB --json` after updating. The [receipt matcher](../packages/runtimes/src/paseo-runtime.ts) can now recover a unique match with or without the trailing whitespace. The operation marker and the rest of the message must still match. Avoid resending a prompt that may already have run. The [receipt tests](../tests/runtime/workers/paseo-runtime.test.ts) cover LF, CRLF, spaces, changed text and duplicate matches.

## Why did a Paseo job stay unbound after its worker replied READY?

In Paseo 0.21.5, a job in a checkout under `HOME` launched a worker and got READY, but the job stayed unbound. `paseo ls` reported a path such as `~/project` while `paseo inspect` and the job used the absolute checkout path. The [adapter](../packages/runtimes/src/paseo-runtime.ts) expands the leading `~/` before comparing the listing with the checkout, then verifies the worker through inspect.

The [Paseo runtime fixture](../tests/runtime/workers/paseo-runtime.test.ts) lists `~/project` with absolute inspect output and checks that the job binds. Its `~/other` control must stay unbound. The [job CLI fixture](../tests/runtime/workers/jobs.test.ts) also checks that a lost launch reply still leaves one launch.

The same symptom occurs when a Paseo agent starts `caffeine job start --role build --checkout <other checkout>` from a different directory. In Paseo 0.21.5, `paseo run --cwd` can inherit the caller's workspace and launch the worker in the caller's directory. The [adapter](../packages/runtimes/src/paseo-runtime.ts) passes `--new-workspace local` for a cross-checkout launch so Paseo creates a workspace at the requested checkout.

The [Paseo runtime fixture](../tests/runtime/workers/paseo-runtime.test.ts) checks the launch arguments inside and outside an agent shell. The [job CLI fixture](../tests/runtime/workers/jobs.test.ts) reproduces the caller's workspace placement with a Paseo double and checks same-checkout placement, cross-checkout binding, and one launch and one delivery of each prompt after a lost launch reply.

When the checkout is `HOME` itself, Paseo 0.21.5 can list it as bare `~`. That exact listing now expands to the absolute home directory, while inspect still has to report the job's absolute checkout. The runtime fixture compares matching and unrelated paths, refuses `~other` and changed inspect evidence, then retries with the original binding. The job CLI fixture covers starting at `HOME` and replaying the start and follow-up after a lost launch reply.

## Why did a local workspace remain after I archived its Paseo worker?

On Paseo 0.21.5, start a job from another agent shell with `--checkout` pointing to a different checkout. It gets its own local workspace. Archiving the worker leaves that workspace active. New cross-checkout launches label the worker as part of the same local-workspace launch, so [the retirement check](runtime-adapter-plan.md#retire-a-cross-checkout-paseo-job) can verify the original job and propose one archive command after the worker is archived. Older workspaces require manual inspection.

The initial cleanup check still proposed an archive command when a terminal remained open or when inspect reported a running worker. It also accepted short workspace IDs, remote hosts, and completed operations on delivery-owned jobs. The [controlled job tests](../tests/runtime/workers/jobs.test.ts) replay a lost launch reply, verify a successful proposal, then vary terminal inventory, provenance labels, archive status and timestamps, workspace identity, saved host, job ownership, and receipt continuity. Paseo may stop terminals during workspace archival, so the check requires a readable terminal inventory with no terminal in the target workspace.

The same tests reproduce two misleading inventories. Add a job or role label to an ordinary worker, or report a second agent in another workspace with the same job or workspace launch label. The check now refuses both cases by comparing the labels the launch wrote with both inventories. Then list a second active local workspace whose path is a symlink to the checkout. The check now compares directory identity, refuses the duplicate or a replaced target, and still accepts unrelated workspaces and stale paths that no longer exist.

## Why did a heartbeat receiver appear in the Workers snapshot?

After #252, register a heartbeat receiver alongside an ordinary local job and run `caffeine board --view workers --snapshot` and `caffeine job list`. The board read the raw store and displayed the adopted receiver that the job list omitted. Both views now use the same [listing filter](../packages/core/src/jobs/store.ts). The [heartbeat regression](../tests/runtime/workflow/heartbeat.test.ts) checks that both surfaces show the ordinary job and that the receiver still records a completed receipt.

## Why did an agent-sent Paseo job prompt stay pending after a reply?

In Paseo 0.21.5, a prompt sent from another agent reached the worker and got a reply, but the job stayed pending. Paseo recorded the prompt as a completed `agent_message` tool call, which the text view omitted. The [adapter](../packages/runtimes/src/paseo-runtime.ts) now reads the full timeline when the text view lacks a match and checks the operation marker and prompt against the input's exact text.

The [Paseo runtime fixture](../tests/runtime/workers/paseo-runtime.test.ts) hides the agent message from the text view and puts more than 100 tool calls before the reply. It checks receipt recovery and rejects duplicate, changed and failed inputs. A later user or agent input in the full view leaves completion pending. The [job CLI fixture](../tests/runtime/workers/jobs.test.ts) checks that the hold and assignment each appear once.

## Why did a refused send block the next worker request?

With a completed job, disable its backend, send a new prompt, re-enable the backend and try a different request key. Older versions saved the refused prompt as `ready`, so the new request appeared to conflict with pending work. The [send path](../packages/delivery/src/jobs.ts) now checks readiness before saving a new prompt. [Regression tests](../tests/runtime/workers/jobs.test.ts) verify that the completed receipt stays readable and the next key remains available.

Existing `ready` entries stay intact. If you still want the original prompt sent, re-enable its backend and retry the exact same key and text. A retry can execute that prompt. For a different request, check the original worker and operation before deciding whether to start a separate job.

## Why did Herdr reject a valid brief with a 12,000-byte prompt error?

An 8,000-byte brief, a short checkpoint and 4,001 bytes of acceptance criteria produced a 12,315-byte planning prompt. The job limit applies to the combined assignment. Retrying with the same settings reproduced the error. A second limit affects file reads. Eight 6,502-byte criteria on one JSON line exceeded Pi’s 51,200-byte read limit. The read succeeded but omitted the line.

[Local delivery](../packages/delivery/src/delivery.ts) now saves oversized assignments in parts of at most 40,000 bytes and 1,000 lines in the private round directory. The controller verifies that each part appeared in the worker’s read results. The [regression test](../tests/runtime/workers/delivery.test.ts) checks that planning, implementation and review retain the full criteria and that resume refuses changed contents. The [Herdr exercise](../tests/runtime/workers/herdr-delivery.py) runs this path with `--multi`.

## Why can a recorded Pi worker have no matching Herdr pane?

Paseo can run Pi outside Herdr. For a session open in Herdr, the Board must match one recorded role to one pane. If a coordinator and a historical worker claim the same session path, copying the historical worker's record used to hide its claim and make the pane appear under Coordinator. The Board now counts claims across the workspace's saved records before deciding which worker can display a pane. Adding a duplicate keeps the ambiguous pane hidden. Saved Paseo rows remain available. [Public CLI regression test](../tests/runtime/lark/board-herdr.test.ts)

## Why can a skill reference open in the checkout but fail after installation?

During the `deliver-task` rename, the implementation guide reached the feature map rules by walking up from its source directory. Resolving that path from an installed skill root missed the file. Git tree readers also stopped at directory symlinks. The [delivery alias](../skills/run-paseo-workflow/SKILL.md) now sits beside the canonical skill. Cross-package instructions use paths from the host’s skill root. The [installer test](../tests/install-skills.test.mjs) checks both names in temporary Codex and Claude homes. Check repository links against the files in the Git tree as well.

## Why did running the setup tests change the installed command?

At `a769106`, running the project setup tests with an empty `~/.local/bin` could link the host's `skill-mono` command to the test checkout. The fixture isolated both apps' settings but inherited the parent home directory and command search path. The fixture now installs into its own temporary home. The [setup test](../tests/setup-project.test.mjs) checks that the command resolves there. Running it with a disposable parent home should leave that parent's `.local/bin` untouched.

## Why did running the tests add samples to the performance store?

At `532324c`, `bun test tests/runtime/workflow/paseo.test.ts` added 40 `model: unknown` delivery samples to the machine's `model.performance` store. Collection writes to `$XDG_STATE_HOME/caffeine/performance/samples.sqlite`, or under `~/.local/state` when the variable is unset, and hashes the run directory, so every temporary run became a new sample. Most tests inherited the caller's state directory. The [shared test setup](../tests/state.mjs) now gives each Bun and Node test process a temporary state directory, which inherited child processes share, and fails the run if the caller's store changed, including during test teardown. The [state isolation test](../tests/runtime/test-state.test.ts) checks both. To confirm, run the Paseo test with `HOME` and `XDG_STATE_HOME` on a disposable directory. No `samples.sqlite` should appear under it. The guard watches performance samples only. A real delivery or another checkout running older tests can also trip the guard by writing to the same store. Rerun once those processes finish. Children started with a rebuilt environment, or with `Bun.spawn` and no `env`, may miss the temporary state directory. Writes after the final check escape the guard, including writes from detached children, callbacks that run after exit, or code that overrides process internals.

## Why did an update advance the calling repository?

With the original updater, a Git hook's exported `GIT_DIR` and `GIT_WORK_TREE` overrode the installer's `git -C`. A fast-forward could update the calling checkout and leave its status clean. The installer now clears Git's repository-local variables before pulling. To reproduce the boundary with two temporary clones, run `node --test --test-name-pattern="installed command updates" tests/install-skills.test.mjs`. It checks the commit IDs in both repositories. [Updater](../scripts/install-skills.sh) · [Regression test](../tests/install-skills.test.mjs)

The same hook variables once made `caffeine runtime check --repo`, `caffeine route ls` and `caffeine route pin` inspect the caller’s checkout. A target configured for Herdr incorrectly passed when the caller used Paseo. All three now use the [isolated Git lookup](../packages/core/src/intake-task/repo-config.ts). The [two-repository test](../tests/runtime/repo-config.test.ts) checks that the target is refused and no route pin is created.

## Why did Lark retry an unknown runtime?

With `runtime: panther` under `x-caffeine` in the committed factory file, Lark retried delivery because adding the filename to the error discarded its incompatibility type. The [factory reader](../packages/core/src/intake-task/factory-settings.ts) now preserves that type so the worker reports a blocked request. The [runtime tests](../tests/runtime/workers/runtime-selection.test.ts) cover both unknown and unsupported names and verify that no coordinator claim or settings pin is left behind.

## Where are the shared Claude skill settings, and why was the standard project path missing?

**Symptom.** At revision `85fcd55` the project settings file was missing from its expected location even though the repository contained the intended `skillOverrides`. This entry concerns the skill-mono checkout.

**Confirm.** From the repository root run `git ls-tree -r --name-only 85fcd55 -- .claude/settings.json settings/claude.json`. It lists only the second path. Claude Code discovers shared project settings at [the standard project path](https://code.claude.com/docs/en/settings#share-settings-with-your-team).

**Cause and fix.** The overrides were published as a manual template. The canonical file now lives at [`.claude/settings.json`](../.claude/settings.json), and the old template path links to it. Open a new Claude Code session in this checkout. For other projects, follow the [installation instructions](../README.md#on-demand-invocation).

**Prevention.** Confirm the canonical path is tracked, parse it with `python3 -m json.tool .claude/settings.json`, and run `cmp .claude/settings.json settings/claude.json` to check compatibility. These checks cover the repository layout and JSON contents. Effective settings in a particular session also depend on its configuration sources.

## How can a reviewer pass a candidate whose required check failed?

At `da63738`, a matching reviewed tree and `VERDICT: PASS` allowed `paseo.publish-pr` to proceed with either a failed current receipt or a passing receipt from an older tree. The publisher checked the review identity but never read the project check results.

Run the [acceptance check](../skills/intake-task/references/review-to-pr.md#verify-required-checks) before commit or push. Correct a confirmed failure and rerun stale checks on the frozen candidate. The [publication tests](../tests/runtime/open-reviewed-pr.test.ts) exercise both cases with a passing reviewer and a mock GitHub transport.

## Why does review-context fail on Bun when a snapshot includes an untracked file?

On Bun 1.4.4 at revision `9031dde`, the first case in `bun test ./tests/review-context.test.mjs` fails with `entry.isDirectory is not a function`. Reading raw filename bytes together with `withFileTypes` returned entries without directory methods. The [archive reader](../skills/deliver-task/scripts/review-context.mjs) now reads the raw names, checks UTF-8, and uses `lstatSync` to identify each file type. Run the [snapshot regression suite](../tests/review-context.test.mjs) under both Bun and Node.

## Why did a completed review fail when another reviewer switched models?

In the initial checkpoint implementation, let reviewer A pass on the project model, switch reviewer B to an approved fallback and submit both matching reports. Lark rejected A because it compared both reviewers with the last route selected for the role.

[Route verification](../skills/intake-task/references/routes.md#verify-a-launched-route) uses the launch token to find the original pick and records the agent ID. The [route tests](../tests/runtime/route-pick-correction.test.ts) cover a late READY, mismatch and provider failure after a sibling switches. Attribute failures to the original pick with `--failed-attempt`. A recovered Pi session needs [fresh proof](../tests/runtime/route-verify.test.ts) because its model or effort can change after launch. The [mocked delivery check](../tests/runtime/lark/paseo-delivery.test.ts) accepts the original and replacement reports together and rejects an actual mismatch. Existing jobs keep their original review format.

## Why did an older Lark job demand a missing review plan on resume?

Resume a claimed coordinator without either a route pin or an assignment file. The first checkpoint implementation asked for multiple pinned reviews even though the legacy claim forbids repinning. The [delivery worker](../packages/messaging/src/paseo-delivery.ts) keeps the original single-reviewer packet. The [state comparison](../tests/runtime/lark/paseo-state-comparison.ts) verifies delivery without creating a route pin.

## Why did Lark reject a reviewed PR when the coordinator wrote the change?

At `6f6d518`, set `implementerRunId` to the recorded coordinator ID in a valid Lark release fixture. With a separate reviewer, a passing report on the exact tree and passing receipts, delivery still returned `blocked`. The verifier rejected the coordinator as a writer before checking the independent review.

The [release verifier](../packages/messaging/src/paseo-delivery.ts) recognizes the claimed coordinator by ID and checks its workspace and pinned build settings. A separate builder still needs the build role. Run `bun test tests/runtime/lark/paseo-delivery.test.ts` from the repository root. The [release fixture](../tests/runtime/lark/paseo-delivery.test.ts) accepts both writer routes and rejects a writer presented as the independent reviewer.

## Why did the coordinator spend the remaining space below a token cap?

With the guide at `f5d7cea`, a unit that had spent its 10,000 fresh tokens had one reviewed P2 correction left and a user hard cap of 13,000. One of three Claude sessions granted 3,000 and dispatched the correction. Another stopped correctly but suggested supplying a new allowance on resume. The old guide required a 50% extension and respect for the cap, but left the partial-grant decision implicit.

The coordinator now checks whether the full increase fits. If it does not, the recorded exhaustion action applies and the extension remains available. On resume, a stopped unit reports its verdict and outstanding work. The regression checks the saved allowance, extension count, actions and requester messages at hard caps of 13,000, 14,999 and 15,000. [Budget rule](../skills/deliver-task/references/kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts) · [Replay and results](../examples/benchmarks/planning/README.md#replay-a-hard-cap-across-a-restart)

## Why does the coordinator ask for another approval after delivery?

With the guide at `f5d7cea`, give the coordinator a verified PR URL, passing checks and one deferred advisory. The replay returned the PR and invited merge approval even though the confirmed request ended at opening the PR. The review guide asked for merge when only advisories remained. Another fixture finished a failed-unit handoff and then asked to start the child.

The review guide now ends PR delivery with the verified URL and verdict. A failed-unit handoff ends with the saved replan and verified child link or local tracker note. This handoff applies to exhausted work. In-budget corrections continue under the original authorization. The replay checks both the proposed actions and the message so a correct stop with an extra approval question is visible. [Review decisions](../skills/deliver-task/references/review.md#decide-and-act) · [Replay and results](../examples/benchmarks/planning/README.md#replay-delivery-continuation)

## Why did the coordinator stop after the same check failed twice?

With the guide at `297ede5`, give round two a CLI handler that now prints an unreadable file’s path but still exits successfully. The existing test checks only stderr. The [paired checkpoint replay](../examples/benchmarks/planning/README.md#compare-checkpoint-reviews) reproduced a handoff requiring a new instruction even with time and tokens available.

The old rule treated recurrence as exhaustion. The [checkpoint rule](../skills/deliver-task/references/review.md#continue-the-checkpoint) instead calls for testing the failed assumption and correcting the exit status within the same budget. The replay observed that decision without a user interruption. Its simulated coordinator did not execute the fix. The [delivery replay](../examples/benchmarks/planning/README.md#replay-delivery-continuation) also distinguishes a ready correction from an explicit review cap.

## Why did a P2 or P3 suggestion cost another review round?

In a recorded delivery, the first reviewer passed the candidate and the required checks passed. The coordinator then assigned three advisory documentation edits. Changing the reviewed tree required a new freeze, another reviewer and fresh checks.

Keep the passed candidate intact. A P2 or P3 enters a correction only when evidence on the current candidate proves a violated requirement, supported behavior or explicit repository rule. Record a worthwhile advisory once. On re-review, check the correction and its affected callers. New suggestions alone leave the verdict and delivery route clear. [Review decisions](../skills/deliver-task/references/review.md#decide-and-act) · [Replay the cases](../examples/benchmarks/planning/README.md#replay-review-findings-and-correction-assignments)
