# Slack listener

## Ownership

The [Socket Mode listener](src/slack.ts) translates Slack events and posts replies. Pass the configured channel’s thread to the [shared flow](../../packages/messaging/src/flow.ts) for confirmation, tracker selection and delivery.

## Local rules

- Accept unedited messages from the [configured requester](../../docs/plugins.md#slack-socket-mode) in an allowed channel. Ignore bot and system events. Preserve the thread root, message ID and reply parent when removing the bot mention.
- Keep SDK retries disabled. The [outbound transport](../../packages/messaging/src/outbound.ts) persists ambiguous sends and schedules retries for proven rate limits. A newer summary supersedes a delayed one.
- Keep listener dependency versions aligned with the [Node installation](../../runtime/lark/package.json), which serves both transports.

## Verification

- For routing, SDK attempts and delivery receipts, run `bun test ./tests/runtime/plugins/slack.test.ts ./tests/runtime/plugins/outbound.test.ts`.
- For dependency changes, run `bun test ./tests/runtime/lark/dependency-parity.test.ts`.
