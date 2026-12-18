---
name: update-readme
description: Update a project's README when its product, first example, setup, or supported workflows change. Use for README edits, including a rewrite for new users.
---

# Update a product README

Help a new reader decide whether the product fits their work, try it, and recognize success. Work in the requested checkout. For a question about setup or a review-only request, answer without editing. A request to fix one command should leave the rest of the page alone.

## Find the first useful result

Read the current README, local instructions, and working diff. Identify the reader, what they have installed, and the first result they can see. Trace the affected path through the project's own installer, entry point, examples, tests, or CI. Check the released version when it differs from the checkout. Preserve local edits, working anchors, and the project's own names and artwork.

## Show the product in use

Use the [e2e README](https://github.com/e2e-inc/e2e#readme) as a structural reference. Its example shows a goal, an action, and a way to check the result. Choose an example readers can try through the project's own interface. The following steps also work offline.

- Lead with what the reader gives the product and what they get back. Show one realistic example and the result to check. A CLI can show input and output, a library can show a call and an assertion, and an assistant can show a request and its proposed check.
- Give the shortest supported start its own copyable block. Say where to paste it, what it changes, which choices need approval, and what to do next. Keep sample output and alternative commands outside that block.
- Put prerequisites, costs, and side effects beside the choice they affect. Use short tables for real choices. Link to the project's guides for advanced setup, recovery, and reference material. Keep only badges and claims backed by this project.
- For a broad rewrite, compare the rendered opening with the original at the same width. Can a reader see what the product does, what to copy, and what happens next? If artwork pushes the first action out of view, try a compact brand asset. Move long command lists and troubleshooting to a linked guide. Keep existing inbound links useful.

## When editing Caffeine

Explain what happens after a developer describes a change, then go straight to the copyable setup prompt. Save review examples for “How it works.” Use a linked issue and merged PR to show what the requester wanted, what review caught, and how the fix was checked. Leave benchmark fixtures and sample diffs in the benchmark docs.

Keep the chat setup prompt identical to the one in `docs/install-workdesk.md`. Show how to approve specific changes, skip all edits, and ask for a first plan. Separate the one-assistant trial from local delivery and a GitHub PR. Explain which actions the user authorizes. Keep Blueprint, Benchmark, and Upgrade tied to tasks readers can perform. Verify commands in `docs/cli-reference.md` against the installer and CLI help.

## Check the result

Check the rendered headings, links, images, and copyable blocks. Follow incoming links to changed headings. Exercise the example in a disposable project when possible. Keep a setup example as text unless running it is authorized. Run the target's documentation checks, including `node --test tests/readme.test.mjs` in Caffeine. Report the changed reader path, checks run, and any steps you could only inspect.

For a redesign, show a before-and-after preview when possible. Say whether the reader is looking at a local edit, a branch, or the published default branch.
