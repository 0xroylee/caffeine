# Chat and ticket plugins

Caffeine can receive requests in Lark or Slack and file them in GitHub or Linear. Each chat chooses one tracker and one allowlisted requester. GitHub remains the default for Lark. A Linear ticket is not a delivery job: delivery still needs a GitHub issue and the existing reviewed delivery queue.

## Confirm a brief

The configured requester opens the thread, describes the change and checks the bot’s summary. In Lark, mention the bot in each message. Use the options shown on the latest summary.

| What you want | Reply in the same thread |
| --- | --- |
| File or link the ticket and start delivery now | `confirm and start` or `確認並開始` when offered |
| File or link the ticket without authorizing a start | `issue only` or `確認，只建 Issue` |
| Follow the shared plugin’s ready rules | `confirm` files the ticket. Delivery starts automatically only under the matching [preapproved policy](#preapproved-ready-tickets) displayed in the summary. |
| Start an already filed ticket | After the invitation, send `start delivery` or `開始實作`. The standard Lark listener uses `開始實作`. |

A combined confirmation grants the same authority as an explicit manual start. It requires no ready label. The bot checks the requester, the current summary, its delivery receipt and the ticket before dispatch. An old summary cannot gain the new option when the listener is upgraded. The standard Lark interview also supports a [delivery button](../runtime/lark/README.md#enable-interactive-intake-cards).

For new tickets, Caffeine takes the first sentence of the request as the title and shortens long titles at a word or character boundary. The body keeps the full request. Existing ticket titles stay intact.

The bot edits its ticket reply with the start and the verified PR link or a blocker. If an edit is explicitly refused, the bot can post a replacement. An uncertain response remains pending to avoid sending a duplicate. In the shared flow, send `status` or `進度` for an on-demand update.

On Linear, a request containing one Linear issue URL or consisting of an identifier such as `ABC-1` binds that existing issue in the configured team and presents its current contents for review. A start rechecks the confirmed ticket, reuses a single matching GitHub issue link in the ticket or creates one in the configured repository, and records the GitHub link as a Linear comment before queueing. A linked GitHub issue must be open and match the confirmed title and acceptance. On GitHub, a request consisting of `#123`, or containing one issue URL in the configured repository, links that existing open issue and shows its current contents for review. Otherwise the bot creates a new issue. The queue uses the confirmed brief and the existing delivery Blueprint and review gates. If either ticket changes or closes before dispatch, the bot holds the start. When a start is interrupted before a run ID is saved, Caffeine checks the GitHub title and body again. For a queued Linear delivery from an older listener, Caffeine may have no record of an externally linked issue’s original contents. In that case, check both tickets and send a fresh `start delivery` in the original thread to authorize the current version.

## Slack Socket Mode

Provide a private JSON configuration file and set `CAFFEINE_SLACK_CONFIG` to its absolute path. One process can serve several explicitly configured channels:

```json
{
  "stateDir": "/absolute/private/slack-state",
  "deliveryStateDir": "/absolute/private/delivery-state",
  "chats": [
    { "channelId": "C123", "requester": "U123", "githubRepo": "acme/app", "tracker": "github" },
    { "channelId": "C456", "requester": "U456", "githubRepo": "acme/app", "tracker": "linear", "linearTeamId": "linear-team-id", "linearApiKeyEnv": "LINEAR_API_KEY" }
  ]
}
```

Set `SLACK_APP_TOKEN` and `SLACK_BOT_TOKEN` in the host environment, plus the named Linear API key for each Linear chat. Run `caffeine plugin slack listen`. Enable Socket Mode and provide the Slack event subscriptions and token permissions needed for mentions, messages in the chosen channels, and thread replies. The listener uses `@chat-adapter/slack` in socket mode; it does not expose a webhook. Slack intake currently handles text, not file attachments or the model interview. The optional `deliveryStateDir` enables delivery; without it the bot can file tickets but cannot start work.

## Lark with Linear

Keep the existing Lark credentials and group configuration, set `CAFFEINE_GITHUB_REPO` and `CAFFEINE_GITHUB_REQUESTER`, and opt into Linear for that listener:

```sh
export CAFFEINE_LARK_TRACKER=linear
export CAFFEINE_LINEAR_TEAM_ID=your-team-id
# Supply LINEAR_API_KEY through your host's secret mechanism.
caffeine plugin lark listen
```

Set `CAFFEINE_DELIVERY_STATE` to an absolute private directory to enable the delivery queue. Without `CAFFEINE_LARK_TRACKER=linear` or ready-ticket preapproval, the existing Lark intake and GitHub behavior remain in place. The Linear mode uses the shared text brief flow; it does not use Lark's interactive intake cards, attachments or model interview.

## Preapproved ready tickets

By default, ticket status or labels never start delivery. A team may preapprove ready transitions per chat. For Slack, add `"autoStartReady": true` and `"readyStates": ["Ready"]` and/or `"readyLabels": ["ready-for-caffeine"]` to that chat. For Lark with either tracker, set `CAFFEINE_LARK_READY_APPROVED=1` and comma-separated `CAFFEINE_LARK_READY_STATES` and/or `CAFFEINE_LARK_READY_LABELS`. Enabling it selects the shared text brief flow for that Lark listener. Values match exactly. GitHub issue state is `open` or `closed`; choose a specific label if all open issues should not start automatically.

The requester sees the preapproval and its exact states and labels in the brief before confirming. That presented policy is saved with the summary; changing host settings before confirmation cannot change what was approved. Older unconfirmed summaries without a saved policy need a fresh summary before confirmation, and old confirmations without one cannot auto-start; an explicit start remains available. Polling only considers a confirmed ticket already bound to that chat thread, after its ticket link was delivered, and only while the configured ready rules match those at confirmation. It rechecks the ticket before queueing. It does not discover arbitrary ready tickets or create new chat threads.

## Select the delivery host

For a new confirmed start, the shared Slack and Lark queue can use a registered Herdr or Orca checkout. Put `Delivery runtime: herdr` or `Delivery blueprint: NAME` on its own line in the confirmed brief to choose a runtime or delivery Blueprint. Repository and linked defaults also apply. On Paseo, managed tickets use built-in delivery. A host backend needs a clean registered checkout, trusted checks and slots. The queue keeps the original ticket and ready-policy rechecks before starting. A saved run ID keeps its original backend and verification path.

## Select the publication plugin

GitHub handles reviewed PR publication by default. A repository can pin a publisher in its committed `.caffeine/factory.yaml` using `x-caffeine.publication.plugin`. Run the publication command from the reviewed checkout so it can confirm the pinned publisher against that commit. Blueprints have no publisher setting. For a non-default publisher, the operator must add the same plugin ID for the repository in the host's `caffeine/host.json` under `publication.bindings`. Caffeine reads the host configuration directory using `XDG_CONFIG_HOME` or `~/.config`.

Before creating a GitHub PR, push the reviewed commit and have the head repository owner protect and lock the head branch. Disable fork syncing and branch deletion. The publishing account must be able to [read branch protection](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection) on the head repository, including for a fork. Fine-grained tokens need read access to Administration. Caffeine checks the head commit and tree again after reading the lock. Keep the lock in force throughout creation, including for privileged writers. Caffeine never changes branch protection. It can still recover an existing PR without a lock.

The file publisher is for tests. Configure `plugin: file-publication` in the repository and the following host binding for a test repository.

```json
{
  "schemaVersion": 1,
  "publication": {
    "bindings": [{"repo": "example/project", "plugin": "file-publication"}]
  }
}
```

The binding approves the adapter for that repository. The existing delivery and review gate grants publication authority. Test publications produce local records with `publication.test.invalid` URLs and create no GitHub PRs.

Publication reads the binding independently of the linked runtime. If Caffeine cannot read or parse the binding, it stops before contacting the provider and reports the host settings path. Repair the file at that path before retrying.

## Recovery

Before retrying a queued start with no run ID, Caffeine checks the open ticket, confirmed contents, linked GitHub issue and applicable ready policy again. If the ready label was removed, restore it or send `start delivery` on the unchanged open ticket. Switching Lark back to the default listener holds queued plugin starts until the plugin listener returns. After a run ID is saved, recovery follows that run.

If Linear changes while Caffeine is linking GitHub and no job has been queued, reply in the original thread with the revised acceptance checks. Review the new ticket snapshot and confirm again. Caffeine retains the GitHub issue and link. Make sure the issue title and acceptance still match before delivery. In shared Lark mode, `釐清` followed by a Linear URL or identifier opens the configured tracker’s brief.

Ticket creation, GitHub issue creation and Linear linking use durable claims and markers. On an interrupted or ambiguous write, reconciliation searches for the marker; it does not repeat an uncertain external write when no match is visible. The thread remains pending until it can be reconciled. The Slack SDK's automatic retries are disabled. A proven HTTP 429 with an integer Retry-After of 1–86400 seconds is saved and retried after that delay, at most twice, including across restarts. Other delay values stay pending for operator review. Other lost Slack or Lark reply receipts remain pending rather than being sent twice, and a missing summary or ticket-link receipt prevents confirmation or start. Check the remote system and host state before resolving an uncertain operation.

Plugin chats sharing one delivery state directory validate an existing GitHub link before reserving the Linear ticket by its canonical ID, then reserve it before any GitHub issue or Linear link write, and also share durable GitHub-issue claims, so a second plugin thread does not start a second delivery for the same issue. A claim is retained across restarts; the original thread can recover its queued operation. Keep the state directory private and persistent. The existing default Lark queue has its own issue deduplication within its group state.

## Install the listener dependencies

After installing the full runtime, run `npm ci --prefix "$(caffeine where)/runtime/lark"` for the chat SDKs. Neither listener begins until you run the corresponding plugin command. Use separate private directories for individual chat state and one common delivery directory for delivery claims on the host.
