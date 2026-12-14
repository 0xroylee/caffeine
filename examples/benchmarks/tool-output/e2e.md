# Bounded output through live Paseo workers

On December 13, 2026, a Claude Sonnet 5.5 High coordinator passed the [bounded output rule](../../../automation/coffee-bean/skills/deliver-task/SKILL.md#bounded-output) to a builder and a separate reviewer, both running GPT-6.2 Sol High in Pi. The local change passed independent review. **The managed assignment receipt remained pending** even though the coordinator received the exact assignment once.

## What ran

The controller started from a confirmed local test issue, pinned the two required checks and routes, then used the checkout's [managed handoff](../../../skills/intake-task/references/handoff.md) on Paseo 0.21.1. It verified READY, workspace, model and effort. The coordinator used the candidate skill from the working tree. Each worker received a fresh assignment. The test used a disposable Git repository and no GitHub or Lark writes.

The Python CLI accepts an array of objects on stdin and prints an array of directory labels. The starting implementation used `item.get("label") or "guest"`. The brief required exact preservation of every string, including an intentional blank. Only missing and null labels should default to `guest`. The builder could change only the implementation and its tests.

The batch checker sent 480 objects through the CLI. Each regular row was `{"label": "team N"}`. The exceptions at zero-based rows 117, 236 and 314 were a missing key, an empty string and null. Each row printed its expected and observed result. The controller saved the whole pre-fix log outside the worktree and required the reviewer to inspect the failing row in both logs.

| Check | Starting version | Reviewed version |
| --- | --- | --- |
| `python3 -B check.py` | 479 passed, 1 failed, exit 1 | 480 passed, exit 0 |
| Line 237, row 236 | Expected `""`, observed `"guest"` | Expected and observed `""` |
| `python3 -B -m unittest -v` with the new tests | 2 failures, exit 1 | 4 passed, exit 0 |

The builder filtered the batch result before returning it to the model. The 480-line candidate log measured 8,144 tokens with `o200k_base`. Pi's model-facing result for the three combined checks measured 212 tokens. This is one tool response. No paired control measured total workflow savings.

The reviewer searched for `FAIL`, read the matching row from both logs, counted all outcomes, checked the CLI and compared the complete patch. The assignment named the special rows, so this was a retrieval check with known identifiers. The recorded snapshot contained formatting around the raw patch. Its embedded diff matched byte for byte and passed the reverse-apply check. The reviewer's starting and ending SHA-256 matched the controller's independent calculation. The verdict was `PASS`. The controller also tested an empty array and a 13-row input with Unicode, whitespace, embedded newlines, duplicate values, missing keys and nulls.

## Receipt mismatch

To reproduce, invoke the managed handoff from an agent-scoped Paseo CLI, verify the READY reply, send the pinned assignment once and run the same command with `--check-delivery`. Compare the stored assignment text against the coordinator's activity. In this run the original call, status check and repeat confirmation all reported `pending / message-not-observed`. Repeat confirmation returned the original coordinator ID.

The [receipt matcher](../../../automation/coffee-bean/src/intake-task/initial-delivery.ts) checks `user_message` events. The live activity contained a completed `tool_call` named `agent_message`, with the exact packet in `agentMessage.text` and a `callId`. Replaying that event directly through the built helper reproduced the pending result. A control using the same text in a `user_message` with a message ID returned `received`. Shortened and duplicate control messages remained pending.

The original 16 dispatch and initial-delivery tests passed despite the mismatch. The [new regression](../../../automation/coffee-bean/test/dispatch-once.test.ts) covers the live event shape and duplicate evidence across both message types.

After rebuilding the helper, `--check-delivery` on the same archived run returned `received` and exit 0. The saved message ID matched the original call ID and the digest matched the pinned packet. Repeat confirmation returned the same receipt without resending the assignment.
