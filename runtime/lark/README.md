# Run Caffeine in Lark

The optional Lark plugin connects a group to [Caffeine’s delivery workflow](../../README.md#how-it-works). Use it for group intake, Paseo delivery and reports. You can skip this setup for local work or a PR started in your assistant.

The bot uses English for new replies and cards. Existing Chinese command spellings still work.

A group member mentions Caffeine to describe a task. With the intake interview enabled, the bot asks about missing product decisions or shows a brief immediately when the task is clear. The configured requester can file a new GitHub issue, clarify an existing issue, or start work on an open issue in the configured repo. Group members can check progress and read reports.

## Install the listener

Use Git, Bun 1.4.4 or newer, and Node.js 24 or newer on the computer that will run the bot. If you already have a checkout, start at the `cd` step with its path.

```sh
git clone https://github.com/0xroylee/caffeine.git
cd caffeine
bun install --frozen-lockfile
```

Run the listener commands below from this directory. For a new installation, create the settings file once. For an existing group, use its current file and state directories so the bot can find earlier requests.

```sh
mkdir -p "$HOME/.config/caffeine"
(umask 077 && cp -n runtime/lark/.env.example "$HOME/.config/caffeine/lark.env")
```

For a Node-only listener, start with the prebuilt `caffeine-node.tar.gz` from [Releases](https://github.com/0xroylee/caffeine/releases). From the extracted directory, run `npm ci --prefix runtime/lark`. Run the Node examples below from `runtime/lark`. To use Node from a source checkout, first run `./install` at the repo root to build its runtime bundles.

## Share intake with super-shacho

Lark delivers an event to one connection for an app. Run only one event consumer for the same Lark app: when super-shacho owns the connection, configure Caffeine to read its intake spool instead of opening another connection.

Set `CAFFEINE_LARK_SOURCE=spool:/absolute/path/to/intake-spool` in the listener environment. The directory must be the super-shacho intake spool for this bot. Start super-shacho first, then restart Caffeine with this setting. Caffeine recovers claimed files on restart and removes them after recording a terminal ingest or skip. It accepts regular files up to 1 MiB in the writer's reduced format. Invalid entries go to the spool's `rejected` directory when possible. Keep the spool directory private to the listener account.

At startup the listener resolves the spool path and uses that path for the lock and scans. The spool, `processing`, and an existing `rejected` directory must be owned by the listener's uid and have no group or other permission bits. Every ancestor of the resolved spool through `/` must be owned by the listener's uid or root and disallow group and other writes. On macOS all of these directories must have no `allow` ACL entries. `deny` entries are allowed. An untrusted directory such as `/tmp` makes the listener exit with code 2 before connecting.

The listener holds `.listener.lock` in the spool with its PID and refuses a second live listener. A dead PID is replaced on startup. A process running as the same uid can still replace directories on the resolved path or race stale-lock replacement.

If a crash leaves an empty `.listener.lock`, startup refuses it. Verify that no listener is running before removing the lock.

Published files move into `processing` when claimed. An ingested or skipped message gets a durable disposition before its file is deleted. A reply requiring an absent Board root waits in `processing`; mentioned read commands can run without that root. After 24 hours from the persisted first claim, an orphan is recorded as expired and moved to `rejected`. Failed dispatches are deferred until restart; a second failure is rejected. Invalid files are quarantined. One slow or silent SDK dispatch can delay later files.

`spool_dispositions` is created only for spool mode; a pending claim has no terminal state until it is ingested, skipped, failed or expired. `implementation_events` retains its original ID-only meaning: every claimed kickoff is terminal. A database briefly used with the previous #124 version can retain a nullable `pending_root` column, which is ignored. If the listener crashes after claiming a kickoff but before creating a job, send a new “start delivery” message after accepting the guide.

To roll back, stop super-shacho, remove `CAFFEINE_LARK_SOURCE`, and restart Caffeine with the default WebSocket listener. While super-shacho is down, it cannot spool events it has not received. The gateway limits which messages reach Caffeine. Its writer drops numeric timestamps, and channel policy can reject a serialized `@_all` mention.

A reply that needs its Board root stays in `processing/` until the root is saved or the claim expires. Other files can move past a reply waiting for its root. The reader dispatches one file at a time, so slow handling can delay the next file. A missing disposition counts as a failure after the five-minute timer expires and the SDK dispatch returns. Caffeine defers the file until restart and quarantines it after a second failure. The timer cannot interrupt the SDK dispatch.

An authorized kickoff can resume verification and create its delivery job after a listener restart. Kickoff records saved before resumable claims were introduced remain terminal because those records could represent rejected commands.

## Open the terminal board

After running the repository installer, open `caffeine board` from any directory with Node.js 24 or later. With no configuration it shows the shared workflow. A group scope adds Lark threads and the plugin’s kickoff and reporting steps. To inspect saved records, run `caffeine board --scope /path/to/group` or set all three environment variables (`CAFFEINE_LARK_STATE`, `LARK_APP_ID` and `CAFFEINE_LARK_CHAT_ID`). Partial settings leave the standalone board active. Relative paths such as `--blueprint ./workflow.yml` resolve from your current directory.

To use Bun with the listener settings file, run this from the repository root on the listener host.

```sh
bun --env-file="$HOME/.config/caffeine/lark.env" run board
```

For the Node installation, run `node --env-file="$HOME/.config/caffeine/lark.env" board.mjs` from `runtime/lark/`. To explore the blueprint before connecting a group, run `bun run board` with no Lark settings. The viewer reads local records without contacting a model, Lark or Paseo.

| Key | View |
| --- | --- |
| `1` | **Blueprint** shows the Lark delivery stages, the decision that advances each stage, the fix and review paths, and the selected thread's saved state. |
| `2` | **Threads** lists this group's requests. Use ↑ and ↓ to select one. The ← and → keys switch threads in any view. |
| `3` | **Activity** orders the selected thread's latest 30 Vercel Board messages and its issue's latest 30 delivery events by UTC time. Message previews show up to 220 characters. |
| `4` | **Workers** shows the roles named in the blueprint and the recorded coordinator. With `CAFFEINE_DELIVERY_STATE`, it also reads the implementer and reviewer IDs for a matching review-ready PR. For checkpoint reviews it shows each assignment’s scopes, mode and reported verdict or missing status. When the local Paseo agent files are available, it lists titles, IDs, providers and saved statuses for agents in the same checkout and workspace, including earlier attempts. |
| `5` | **Skills** shows the active allowlist file and the skills each role loads by default. The board rereads the policy on refresh. |
| `6` | **Checkpoints** shows the last saved revision, passed count, each unit’s fresh-token usage when recorded, checkpoint states, review rounds, scope verdicts, blockers and any action needed from you. |

Use `caffeine board --run "$run_directory"` for a local run, including without Lark. Add `--snapshot` for one plain-text report. For a selected thread set `CAFFEINE_DELIVERY_STATE` and use `--view checkpoints` on the coordinator host. The board matches the issue and coordinator to the saved handoff and [checkpoint record](../../skills/deliver-task/references/checkpoints.md). Older runs can have no saved progress. An unreadable or mismatched record shows as unavailable.

To see which recorded Pi workers have a session open in Herdr, use `caffeine board --scope "$group_directory" --thread "$root_message_id" --view workers --herdr --snapshot`. Set `CAFFEINE_DELIVERY_STATE` to the local delivery state directory. The Workers view queries `herdr agent list` when it has an eligible saved role. A pane appears when its checkout and official Pi session path uniquely match the saved Paseo worker. A historical worker that claims the same session file makes the match ambiguous, even when its own record is duplicated. The status describes the open pane. A normal Paseo dispatch can complete without opening a Herdr pane. If the CLI or server is unavailable, the page still shows the saved Paseo records.

The active tab has a cyan background. On the thread list, blue means running, yellow means waiting, red means blocked, and green marks a ready state. The Blueprint marks independent review in magenta. Set `NO_COLOR=1` for monochrome. Piped snapshots are plain text.

The terminal refreshes every three seconds. Use ↑ and ↓ to scroll, `r` to refresh now and `q` to quit. A running job can span planning, implementation and review. Its recorded agent activity gives more detail when available.

The Lark interview launches Pi with tool and MCP discovery disabled and supplies the selected skill text. Managed delivery workers can inherit skills or MCP tools from their host. The Skills table shows the role defaults. Edit `defaults` in the [skill policy](../../skills/intake-task/references/skill-policy.json) for skills that a role always loads. Use `onDemand` for task-specific choices and `sources` to register where the selector finds each skill. The listener reads its intake settings at startup. A hard limit requires checking the worker's effective inventory. [Worker launch controls](../../skills/deliver-task/references/worker-context.md#apply-the-limit-at-launch)

### Performance

Press **7** or run `caffeine board --view performance --snapshot` to inspect locally saved outcomes. Use `n` or Page Down for the next page of model groups and `p` or Page Up for the previous page. Performance reloads on the three-second tick when the sample store changes. Compare matched trials separately from real runs. See [metrics, filters and opt-out](../../docs/model-performance.md).

### Inspect the running workflow

With `caffeine board --run DIR --view blueprint`, the [saved executable workflow](../../docs/executable-blueprints.md) takes precedence. The board shows its runtime, active checkpoint, stage, transitions and available budget. Use `--view workers` to inspect worker identities and `--view checkpoints` for each review. The diagram below remains available for standalone visualization.

### Edit the blueprint

This YAML controls the group preview only. To change how a run executes, see [executable blueprints](../../docs/executable-blueprints.md).

Copy [blueprint.yaml](blueprint.yaml) and edit the copy. Put the stages in display order. Use keys such as `build` and `code-review` that start with a lowercase letter and contain lowercase letters, digits or hyphens. A stage's `roles` list uses keys from `roles`. Its `next` map pairs each destination stage key with the condition for that transition. A stage with no outgoing transition can use `summary` to describe its result.

Preview your file from the repository root. Use either `.yaml` or `.yml`.

```sh
bun run board --blueprint ./workflow.yml --snapshot
```

With Node, run `node board.mjs --blueprint /path/to/workflow.yml --snapshot` from `runtime/lark/`. Set `CAFFEINE_BOARD_BLUEPRINT` in `lark.env` to load a file by default. The `--blueprint` option takes precedence. In the terminal, refresh rereads the file. An invalid edit displays an error and leaves the last valid blueprint visible.

The YAML describes the stages and roles shown in the terminal. Recorded workers still come from the run evidence. Set worker models and effort in the product repo's Caffeine settings, and use the skill policy for skills. The coordinator decides which roles to delegate. [Per-repo settings](../../skills/intake-task/references/repo-config.md) · [Worker selection](../../skills/deliver-task/SKILL.md#who-does-the-work)

To inspect a saved replay, pass the group directory containing `receipts.sqlite` and `board/local.db`. An optional Lark root selects a thread. A snapshot prints once and works in a pipe. Set `--view` to `blueprint`, `threads`, `activity`, `workers`, `skills`, `checkpoints` or `performance` to start on that tab or print only that view in a snapshot. With `--thread`, the Threads snapshot shows only the selected thread.

```sh
caffeine board --scope "$group_directory" --thread "$root_message_id" --view workers --snapshot
```

The activity view reads the local message projection shipped with the pinned `@vercel/board`. Its compatibility test writes a thread through the Board SDK and opens the viewer against that same database. [Terminal board checks](../../tests/runtime/lark/board.test.ts)

## Connect your group

1. In the [Lark Developer Console](https://open.larksuite.com/app), create a custom app and add the **Bot** capability. Enable `im:message.group_at_msg:readonly`, `im:message:send_as_bot`, `im:resource` to download files and images, and `im:message.group_msg` to receive thread replies without a mention.
2. Edit `~/.config/caffeine/lark.env`. Fill in `LARK_APP_ID`, `LARK_APP_SECRET`, and `CAFFEINE_LARK_CHAT_ID`. Find the chat ID in the group's **… → Settings**. Set `CAFFEINE_LARK_STATE` to a full, private path outside the checkout. For example, use the output of `echo "$HOME/.local/state/caffeine/lark-intake"`.
3. Start the listener and leave this terminal open. Wait for `Listening for mentions in the configured Lark group.`

   ```sh
   bun --env-file="$HOME/.config/caffeine/lark.env" plugins/lark/src/cli-main.ts listen
   ```

   You can also run `bun --env-file="$HOME/.config/caffeine/lark.env" run start`. With the Node-only installation, run `node --env-file="$HOME/.config/caffeine/lark.env" cli.mjs listen` from `runtime/lark/`.

4. In **Events & Callbacks**, choose **long connection** and subscribe to `im.message.receive_v1`. Publish the app, complete approval if your organization requires it, and add the bot to the group. [Lark event setup](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/event-subscriptions/faq)
5. In a new group message, select your Caffeine bot from the **@** menu and send `demo: readme install`. Open the bot's reply thread. Mention the bot on each reply, choose `A` or `B`, then send **issue only**. A reply such as `TEST-1` confirms the connection using a local test issue.

## Configure the intake interview

To let Caffeine ask about the specific task, sign in to your model provider in Pi on the listener host. Check that your Pi CLI supports `--no-tools` and `--no-mcp`. From the package directory, copy the [example settings](grill.example.json).

```sh
cp -n runtime/lark/grill.example.json "$HOME/.config/caffeine/grill.json"
```

Set `CAFFEINE_LARK_GRILL_CONFIG` in `lark.env` to the **full path** of that JSON file. Restart the listener. New requests now use the interview. With this setting empty, new requests use the original fixed question. Existing threads keep their original intake flow.

| Setting | What to change |
| --- | --- |
| `focus` | List product decisions that matter to your team, such as eligibility, scope, or what the user sees after a failure. |
| `prompt` or `promptFile` | Add instructions inline or point to a trusted local Markdown file, such as your team's product interview guide. Relative paths start at the JSON file's directory. |
| `maxQuestions` | Set 1, 2, or 3 questions per reply. Clear requests go straight to a brief. |
| `skills` | The bot loads `intake-task`. Add installed, [allowlisted intake skills](../../skills/intake-task/references/skill-policy.json) such as `grilling` or `design-automation-flow`. For pinned upstream skills, use `skillCheckouts`, for example `{"pstack":"/path/to/cursor-plugins"}`. |
| `model` | Set a Pi provider/model ID available on this host. The example uses `openai-codex/gpt-6.2-sol`. |

For a GitHub request, the interview uses the listener’s configured repository even without a feature map. A clear request goes straight to a brief. If you ask to file elsewhere, the bot asks whether to proceed in the configured repository. You can still name another repository for the actual repair. The brief keeps that work and its checks in scope. A Board request can receive a brief without a repository. GitHub writes still require confirmation from the configured requester.

Each model call receives the task, this interview's earlier replies and decisions, and the selected instructions. Tools and MCP are off. Team members can reply with option numbers or their own words, then send **confirm brief** to save their own brief on the Board. Only the configured GitHub requester can file an issue from their own thread. If the model is unavailable, reply **retry** in the thread after service returns.

### Enable interactive intake cards

Enable the interview first. In the Lark Developer Console for the **same app ID**, open Events & callbacks → Callback subscription, choose the existing long connection and add `card.action.trigger`. Keep the message subscriptions. Publish the app version and wait for approval. A connected listener alone cannot verify the callback subscription.

Set `CAFFEINE_LARK_INTAKE_CARDS=1` in the listener environment and restart it. Card mode asks one decision per turn even when `maxQuestions` is higher. The original requester can tap an option or @mention the bot with a letter or their own answer in the thread. Intent questions are neutral. Reversible design preferences can offer **You decide**. A missing fact gets a direct question. **Request changes** requests a new message. **confirm brief** saves the summary only. On a delivery-enabled GitHub brief, the configured requester can tap **Confirm and start** to confirm and start delivery. To file a new issue without starting work, type **issue only**.

In spool mode, clicks arrive only through super-shacho forwarding (the companion super-shacho PR), and super-shacho supplies the toast. Caffeine updates the original card for everyone after an accepted click or a later answer. Card updates require `im:message:send_as_bot`, `im:message:update`, or `im:message`; if the scope is missing, the next reply still arrives and the listener logs a warning. Keep `CAFFEINE_LARK_INTAKE_CARDS` off in a live spool installation until both PRs merge.

Verify with one marked test request. Tap a choice, check the next reply stays in the same thread and that the original card shows the selection without buttons for everyone, then @mention the bot to change a detail. An old card or another group member must not advance the interview. Do not issue a filing command during this check.

If clicks do not arrive, set the flag back to `0`, restart the listener and continue with text in the same thread. With cards enabled, SQLite resumes pending clicks after a restart. The listener falls back to text once on an explicit Lark rejection. For a missing receipt, inspect the thread and reconcile the existing delivery before retrying. Keep the original group state directory.

### Guide store operations

For store operations, add the optional `storeGuide` object to the interview settings. Replace all four example HTTPS links with the team's trusted entry points. In `promptFile`, describe the actual form, permissions, defaults and stock rules. The built-in checklist assumes a store with cash or points, optional collections, size or color variants, unlimited inventory when blank and an active default. Restart the listener after changing the settings.

```json
{
  "storeGuide": {
    "create": "https://admin.example.org/store/new",
    "catalog": "https://admin.example.org/store",
    "creator": "https://creator.example.org/products/new",
    "custom": "https://creator.example.org/products/new/custom"
  }
}
```

- **I want to add a product** starts a product worksheet. Send the name, optional collection, amount and currency or points, variants and stock in one message. Reply with missing details, write **pending** or choose **Show the checklist** to keep unknowns visible. Open the form and check the data before saving it yourself. The listener has no store write access by default.
- **I want to change the software** switches to a software request. Other operations get instructions, creator products get their own links and how-to questions get direct answers. A failed save gets troubleshooting first. Ask to report a bug or say it still fails to start a bug interview.
- Only the host supplies button URLs. The guide also works with text replies. While a guide is active, confirmation and kickoff commands cannot file issues or launch delivery. Existing linked issues keep their original interview.

Run `bun test tests/runtime/lark/intake-cards.test.ts` to check with a simulated channel. To disable guidance, remove `storeGuide` and restart. Keep the group state directory.

### Confirm an inactive OSU product in Lark

This opt-in integration requires the OSU deployment with `POST /api/lark/products`. Use a dedicated test app and staging store first. Keep the ordinary guide and interactive cards enabled. The only supported write creates **one inactive physical product per thread** in an existing collection. Provide one cash price (TWD, HKD, JPY or USD) and a finite stock count per variant. Up to 20 variants can use color and size. No points, digital delivery, uploads, creator submissions or publishing. Other requests keep the guided path.

1. Connect a dedicated OSU shared Agent account to the super-shacho OAuth client. It needs `agent.shared_account` and `products.write`. Each human approver needs a distinct OSU admin account with `agent.approve` and `products.write`. Agent writes must be enabled.
2. Provision a dedicated Ed25519 signing key on the trusted listener host under the service account. Keep it out of the repo, interview prompt and chat. For example, run in a private directory once per environment. This prints just the base64url public key and refuses to overwrite an existing private key.

   ```sh
   bun -e 'import {generateKeyPairSync} from "node:crypto";import {writeFileSync} from "node:fs";const {privateKey,publicKey}=generateKeyPairSync("ed25519");writeFileSync("listener.pem",privateKey.export({format:"pem",type:"pkcs8"}),{flag:"wx",mode:0o600});console.log(publicKey.export({format:"jwk"}).x)'
   ```

3. In OSU Agent access → Lark product approvals, a manager registers the public key, exact app ID and group ID, then verifies and enters each approver's app-specific open ID. Only trust a host authorized to attest clicks for these people. Changing the binding invalidates previews. Clear all open IDs and save to revoke access.
4. Set `CAFFEINE_LARK_PRODUCTS` to the absolute path of a host-only JSON file like `{"origin":"https://staging.example.org","keyFile":"/private/path/listener.pem"}`. Use the exact OSU HTTPS origin with no trailing slash. Restart the listener. Unset this variable and restart to return to read-only guidance.

The model extracts facts only. OSU validates the draft and resolves the collection before the card is sent. A preview expires after 15 minutes. Only the original requester can tap **Confirm product creation**. Text and **Edit details** cannot submit a product. A lost response is uncertain. Check the Agent action log and catalog before starting any new thread. Never use production for a test without explicit approval.

### Measure a live intake pilot

Set `CAFFEINE_LARK_INTAKE_PILOT=1` in the listener environment before starting it. Once the listener is connected, start the cohort from the Caffeine package directory. Use the same group settings as the listener.

```sh
bun --env-file="$HOME/.config/caffeine/lark.env" plugins/lark/src/intake-pilot-main.ts activate
bun --env-file="$HOME/.config/caffeine/lark.env" plugins/lark/src/intake-pilot-main.ts status
```

The pilot enrolls up to 20 new intake threads and counts Pi calls through the first brief confirmation. Format repairs have separate receipts. An interrupted call or unavailable usage leaves an unknown value. Status reports fresh input, output and cache reads for each slot, plus the median fresh input and output combined across confirmed briefs with complete usage. Repeating activation retains the original cutoff.

To review a slot on the host, find its root in `intake_pilot_threads` using the slot number as the rowid, then inspect its original request and recorded turns. Use `review SLOT SCOPE_CORRECTED UNNECESSARY_QUESTION` with the same command and environment. Set each flag to 1 if the thread exhibited the behavior or 0 after checking it. Count corrections against facts the requester had already supplied and distinguish them from later changes of mind. The reviewed count shows how many slots have been assessed.

### Try feature-map evidence in intake

On the listener host, add `featureMap` to the existing interview JSON to try the pilot. Use a local checkout whose `origin` matches `CAFFEINE_GITHUB_REPO`. Replace the example commit with a full SHA that contains the approved `docs/feature-map.md` in the [feature table format](../../skills/create-product-feature-map/SKILL.md#write-one-row-per-user-outcome).

```json
{
  "featureMap": {
    "checkout": "/path/to/product",
    "revision": "0123456789abcdef0123456789abcdef01234567",
    "aliases": {
      "stock.bulk-import": ["bulk import", "import in bulk"]
    }
  }
}
```

Restart the listener. Start a new GitHub-bound intake or use `clarify #123` on an existing issue. Mention the feature ID or a configured phrase in the request or a reply. For example, ask to skip a bad file and continue when the map says bulk import stops at the first invalid file. The bot asks whether to keep or change the documented rule before it asks how continuing would work. An unrelated README fix goes through ordinary intake.

The listener loads the Git blob at startup. It sends up to three matching rows, along with the repository, commit, and map path. Rows over 2,000 characters are skipped. When the map is unavailable, no row matches, or more than three rows match, the interview continues without map evidence. Board-only requests use the ordinary interview. The planner checks the delivered change against the actual source. To disable the pilot, remove `featureMap` and restart the listener.

## Send files and rich text

Reply with rich text just as you would with text. In a request thread, the requester can attach `.eml`, `.txt`, `.md`, `.csv`, PDF, and images. The bot acknowledges each file; the next reply's interview reads the attachments. Images go to the model when it accepts images. Images inside an `.eml`, inline or attached, are saved beside the email, named `<email> › <image>`, and count toward the limits below. Other unsupported files are listed by name. Only the original requester's attachments count.

Keep each file within 25 MB and each request within 20 attachments. The bot replies when a file cannot be processed. A file that cannot be downloaded or read is marked **Needs review**; a file over a limit is listed as not processed. Originals stay on the host under `CAFFEINE_LARK_STATE/<group hash>/attachments/` and are never uploaded. The issue includes full extracted text, in comments when the body would exceed GitHub's limit.

Install Poppler for PDF text extraction, for example with `brew install poppler`. Without `pdftotext`, PDFs are marked Needs review. Attachments in a thread linked to an existing issue feed the interview but are not posted to that issue.

## Connect GitHub and file an issue

1. Run `gh auth login` on the listener host with an account that can file issues in the target repo.
2. In a second terminal at the repository root, run the command below. Find the demo thread's `requester` value. In the settings file, set `CAFFEINE_GITHUB_REQUESTER` to that value and `CAFFEINE_GITHUB_REPO` to `owner/repo`.

   ```sh
   bun --env-file="$HOME/.config/caffeine/lark.env" plugins/lark/src/cli-main.ts list
   ```

3. Restart the listener to load the settings. For a foreground listener, press Ctrl+C and rerun the `listen` command. For a macOS service, use the restart command below.
4. From that requester's Lark account, mention Caffeine in a **new group message** with a real task. In its reply thread, mention the bot and describe the result you expect. Read the repo, task, and acceptance condition in the summary. When the summary offers delivery, mention the bot and reply **confirm and start**. To file without authorizing delivery, use **issue only**. Repeating the confirmation cannot file a second issue.

## Take the issue to a reviewable PR

Lark supports managed delivery on Paseo. For an explicit runtime request, the confirmed brief includes a separate `Delivery runtime: NAME` line. A conflicting or unsupported choice blocks dispatch and explains why. Check a repository preference locally with `caffeine runtime check --repo .`. [Runtime compatibility](../../docs/runtime-adapter-plan.md#check-runtime-compatibility)

On the listener host, [install the delivery skills](../../README.md#install-on-a-paseo-host), sign in to the model providers, and check that `paseo daemon status` reports a running daemon. The GitHub account needs permission to push a branch and open a PR. Set `CAFFEINE_DELIVERY_STATE` to a second full, private path in the settings file. If the repo takes feature PRs on a branch other than its default branch, set `CAFFEINE_GITHUB_BASE` to that branch, for example `integration`. Then restart the listener. A job keeps the base and baseline it started with.

If you chose to file first, wait for the issue link and invitation, then mention Caffeine and send **start delivery** in the original thread. A combined approval already includes that start. The listener edits the progress reply as work starts and finishes. If Lark refuses an edit, the listener can post a replacement. Caffeine implements the task, tests it, and gets an independent review. Open the PR link it posts in that thread. If the run ends without a PR, the thread gets its reason once: **Waiting for a decision** when a person owes a decision, or **Finished without a PR** when the run finished.

For an existing issue, mention Caffeine in a new group message and send **clarify #123** or **start delivery #123**. You can use the full GitHub issue URL in place of `#123`. Reply **confirm brief** to save the brief for later, or reply **start delivery** after reviewing the latest brief to start the run. If the issue closes, kickoff stops. If the title or body changes, the bot asks you to check an updated brief.

A GitHub interview brief includes its proposed run length when you confirm it. With the interview disabled, you can end the acceptance text with `Run length: long` or `Run length: short`. For an unclassified brief, the coordinator checks the route at kickoff before detailed planning. By default, short runs use Sonnet 5.5 and long runs use Opus 5.5 as coordinator.

## Check progress and reports

Mention Caffeine with any of these commands in the configured group.

| Command | Result |
| --- | --- |
| `status` | Check the issue linked to the current thread. |
| `status #123` | Check a tracked issue from any thread. You can also use the full GitHub issue URL. |
| `work list` | View the queue, including issues awaiting clarification or kickoff and queued, running, or blocked work. |
| `daily report` or `weekly report` | View Caffeine activity for the last completed day or Monday–Sunday week, plus the current queue. |

To schedule reports, set `CAFFEINE_LARK_REPORTS=1` in the listener's settings and restart it. The bot posts daily at 09:00 and weekly on Mondays at 09:05 in Hong Kong time. On restart it catches up the latest missed report of each kind. Existing issues and jobs appear in the queue. Report totals start when the updated listener begins recording activity.

If the log says `Lark report delivery needs reconciliation`, use the cadence, period boundary, and delivery ID in that entry to compare the report with the group's message history. An uncertain send is held across restarts. A verified send completes that period. If you confirm it was never sent and its period is still due, clear the claim for that delivery ID in the private `receipts.sqlite` database with the listener stopped, then restart it. Keep the saved body and delivery ID so the listener retries the same report.

To check progress from the host, use `list` to find the original message's `root` value. Replace `ROOT_MESSAGE_ID` below with that value.

```sh
bun --env-file="$HOME/.config/caffeine/lark.env" plugins/lark/src/cli-main.ts status ROOT_MESSAGE_ID
```

For explicit reviewer preferences the intake interview includes a single `Review scopes: [...]` line in the confirmed brief using the [task scope format](../../skills/intake-task/references/repo-config.md#review-scopes). Delivery pins the result at kickoff. The listener verifies every required review against the final candidate and Paseo activity. Advisory assignments appear on the board as recorded in local reports.

If the listener cannot verify the independent report or a worker’s identity, workspace or role, it rechecks the same run with increasing delays, including after a restart. Leave the original request in place. The listener keeps the job blocked until it verifies the workers, required reviews, checks and published PR. It then updates the progress reply with the PR link. It never starts another coordinator to repeat this check.

A completed job shows `review-ready` and its PR URL. If a reply is missing, check the original thread and the saved status. The listener checks outstanding jobs on restart. To check due jobs, run `bun --env-file="$HOME/.config/caffeine/lark.env" plugins/lark/src/cli-main.ts reconcile`. With the Node-only installation, run the same commands from `runtime/lark/` using `node --env-file="$HOME/.config/caffeine/lark.env" cli.mjs` in place of the Bun entry.

## Run at login on macOS

Run one listener per group. If the `dev.caffeine.lark` service is already installed, use the commands below to check it and read its log.

```sh
launchctl print "gui/$(id -u)/dev.caffeine.lark"
tail -n 10 "$HOME/.local/state/caffeine/lark-logs/stdout.log"
```

Look for `state = running` and the listening message. Startup errors go to `stderr.log` in the same directory. After changing settings, restart the installed service with this command.

```sh
launchctl kickstart -k "gui/$(id -u)/dev.caffeine.lark"
```

<details>
<summary>Install the login service on a new Mac</summary>

First verify the foreground listener, then stop it with Ctrl+C. Regenerate the Node plist if the listener directory changed. From `runtime/lark`, after `npm ci`, run this once with Python 3. Keep the checkout at that path. The service uses the Node and command paths from this terminal.

```sh
python3 - <<'PY'
import os
import plistlib
import shutil
from pathlib import Path

home = Path.home()
package = Path.cwd()
node = shutil.which("node")
settings = home / ".config/caffeine/lark.env"
assert node and (package / "cli.mjs").is_file() and settings.is_file()
logs = home / ".local/state/caffeine/lark-logs"
logs.mkdir(mode=0o700, parents=True, exist_ok=True)
agent = home / "Library/LaunchAgents/dev.caffeine.lark.plist"
agent.parent.mkdir(parents=True, exist_ok=True)
with agent.open("xb") as f:
    plistlib.dump(dict(
        Label="dev.caffeine.lark",
        ProgramArguments=[node, f"--env-file={settings}", str(package / "cli.mjs"), "listen"],
        WorkingDirectory=str(package), EnvironmentVariables={"PATH": os.environ["PATH"]},
        RunAtLoad=True, KeepAlive=True, ThrottleInterval=20,
        StandardOutPath=str(logs / "stdout.log"), StandardErrorPath=str(logs / "stderr.log"),
    ), f)
PY
```

For a Bun checkout, set `WorkingDirectory` to the repository root. If an existing service points directly to the old TypeScript entry point, update it to use the root start script and reload the service.

```python
ProgramArguments=[shutil.which("bun"), f"--env-file={settings}", "run", "start"]
```

Here `package` is the `runtime/lark` directory used in the script above; set `WorkingDirectory` to `str(package.parents[1])` and verify `shutil.which("bun")` is not `None`.

Start the service for your macOS account, then check its status above.

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/dev.caffeine.lark.plist"
```

To stop it for this login, run `launchctl bootout "gui/$(id -u)/dev.caffeine.lark"`. The same `bootstrap` command starts it again.

</details>

## Develop and test locally

See [Build from source](../../CONTRIBUTING.md#build-from-source) for setup and the [Lark plugin guide](../../plugins/lark/AGENTS.md) for intake, delivery and listener tests.

### Verify saved deliveries against Lark

On the listener host, use a separate checkout with the full dependencies installed. From the repository root, run the [read-only check](../../tests/runtime/lark/live-board.ts) against a group with at least one completed PR notification.

```sh
bun run build
node --env-file="$HOME/.config/caffeine/lark.env" tests/runtime/lark/live-board.ts --live
```

The check compares up to four recent deliveries in the local receipts database with `caffeine board`, the legacy board command and `caffeine job list --scope`. It reads each original message and PR reply from Lark and verifies the group, bot, thread and PR URL. A missing receipt, inaccessible message or mismatch fails the check.

This check sends no messages and leaves the listener running. It covers existing deliveries. It does not exercise new inbound events or outbound sends. Keep the listener settings on the host. CI uses no Lark credentials.
