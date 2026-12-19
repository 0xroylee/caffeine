# Safety and boundary rules

This file is the single source for every boundary statement in this workflow. Give the worker the relevant section by readable path and heading. If the source is inaccessible, include the exact section once. The text follows `ste-rules.md`.

## Glossary

| Term | Meaning |
| --- | --- |
| user | the person who invoked the workflow and owns the repository decisions |
| coordinator | the agent responsible for the run and its evidence |
| worker | a planner, an implementer or a reviewer started by the coordinator |
| candidate | the files or artifact under review, compared with the unit's recorded baseline |
| frozen candidate | a candidate with a recorded content identity, under review |
| unit | one bounded piece of work with an isolated workspace, budget and owner |
| run record | the file `run-record.md` in the run directory |
| shared branch | `integration`, `develop`, `main`, or any branch that other people build on |
| live system | production, staging, a payment provider, an email provider, a database that is not disposable |

## 1. Authorization

1. The user's words set what the coordinator can do. The run record quotes those words.
2. The coordinator can implement, commit, push and open a pull request only if the user named that action.
3. WARNING: Do not merge into a shared branch. Do not deploy. Do not call a live system. These actions need the user's separate and explicit words, each time. "ok" is not such a word.
   Exception (the owner's decision of 2026-12-03): the coordinator can merge a pull request into the integration branch without the user's words if all these conditions are true:
   - The pull request is not a draft, has no conflict and has no `hold` label.
   - The required checks of the head are green.
   - The repository's review bot reviewed the current head: the review is complete, has no P0 or P1 finding, and gives a confidence of 4 out of 5 or more.
   - The priority label is P1 or P2. The pull request has no P0 label and no `risk/` label (money, stock, email, access, deletion, migration or workflow).
   Merge with `gh pr merge --match-head-commit <head sha>`. Do not use `--admin` or `--auto`. Record the conditions, the head and the merge commit in the run record.
   Exception (the owner's decision of 2026-12-11): the coordinator can merge a pull request that the run published. All these conditions must be true:
   - The run record quotes the user's words that authorize a merge after review.
   - The base branch is the base branch in the run record.
   - The independent review of the current attempt gave `PASS` for a tree.
   - The head of the pull request has the tree that got `PASS`.
   - The pull request is not a draft, has no conflict and has no `hold` label.
   - The required checks of the head are green.
   - If the repository has no required checks, the checks of the brief passed on the reviewed tree.
   Merge with the repository's merge method and `--match-head-commit <reviewed head sha>`. Do not use `--admin` or `--auto`. Record the conditions, the head and the merge commit in the run record.
   Every other merge, a promotion, a deployment and a live system call still need the user's words.
4. The coordinator can create and link the failure sub-issue and record its replan. Honor the user's restrictions on tracker writes. Other issue or pull request writes require the user's authorization.
5. A plan that the planner accepted does not add authorization. A review that passed does not add authorization, except as the exceptions in item 3 state.

## 2. The coordinator

1. The coordinator can implement an authorized change within the unit's ownership and budget. Apply the implementer limits in §3 to candidate edits.
2. Record the writer and checks for the current candidate. A writer cannot give its own work an independent verdict.
3. If a worker owns the unit, reconcile that assignment before changing writers.
4. The coordinator runs outside the sandbox only the commands listed at kickoff. If a new command is needed, ask the user first.
5. CAUTION: Do not send an assignment to a worker before its route is verified. Do not send a second assignment to a worker that has not finished.
6. Do not read a file that matches `.env*`, except `.env.sample`. Do not print a secret.
7. The coordinator answers the permission prompts of the workers that it started. Follow "Wait" in `launch-gate.md`. Allow an input only if the assignment or a standing rule authorizes the input. Deny every other input. Do not leave a permission prompt for the user.
8. Stop only the agents and servers that this run started. Do not delete a workspace, an unrelated agent, or the daemon.

## 3. The implementer

1. Change only the files that the assignment lists under Ownership.
2. Do not run a git command that writes (`commit`, `push`, `stash`, `checkout`, `reset`, `merge`, `rebase`).
3. Do not use the network. If a step needs the network, skip the step, finish the rest, and say so in the report.
4. Do not open a local port.
5. Do not write outside the worktree.
6. Do not start another agent.
7. Do not read a file that matches `.env*`, except `.env.sample`.
8. Do not change runtime behaviour unless the assignment names the behaviour change. Keep idempotency keys, transaction boundaries, lock order and error modes as they are.
9. If the project has a shrink-only baseline, do not add entries. Report a new violation with `STATUS: FAILURE`.
10. End the final message with the report between the markers and the status line. The status line names the attempt token.

## 4. The reviewer

1. Review only. Do not change the candidate. Do not create a file inside the repository.
2. Do not commit, stash, push, or edit the project's issue or code review records.
3. Do not start another agent.
4. Write only the checkpoint file and the report file named in the assignment. Both are outside the repository.
5. Recompute the identity of the frozen candidate at the start and before the verdict. If a value differs, stop and report `VERDICT: INSUFFICIENT_EVIDENCE`.
6. Run only the commands that the assignment lists. Read-only commands are always permitted.
7. WARNING: Do not run a deployment. Do not call a live system.
8. Use a disposable copy for generated output unless the assignment permits a specific ignored build directory. Preserve the frozen identity.
9. For experiments, copy files to a directory outside the repository.
10. Give exactly one verdict line at the end of the report.

## 5. The candidate

1. A candidate has one writer at a time.
2. CAUTION: A candidate that changes after its freeze loses its verdict. Apply the budget rules in §6 before another review.
3. Before a commit, recompute the identity and compare the commit with the frozen copy byte for byte.
4. Keep edits that the user made and that do not belong to the unit. Do not revert them. Do not commit them.
5. Do not delete or overwrite a file that the unit does not own.

## 6. Budgets

1. Every unit has a budget line in the run record before its first implementer starts.
2. Count uncached input and output against the token budget. Exclude cache reads. Use the [checkpoint review rules](review.md#continue-the-checkpoint). Count usage across all reviewers and checkpoints against the original unit.
3. CAUTION: At resource exhaustion, check the [one-extension rule](kickoff.md#budgets-and-the-exhaustion-action-set-before-the-first-implementer-starts) before dispatch. Apply the required token increase once per eligible unit to intake's estimate. Only the requester can raise the requester's hard cap. Do not ask the requester for more tokens. If the unit cannot continue, apply the recorded exhaustion action or the applicable sub-issue handoff.
4. A recurring failure triggers [diagnosis and automatic in-scope replanning](review.md#continue-the-checkpoint). Preserve all limits. Never waive a blocker or start dependent work without a pass.

## 7. Publication

1. A commit message and a pull request body are in English. They end with the attribution lines that the user's instructions require.
2. A pull request body states the review verdict as it is. Every publication, including a draft under exhaustion action A, requires passing checks and an integrated pass for every mandatory review scope.
3. A pull request body says which checks ran, who ran them, and what nobody verified.
4. WARNING: Do not push to a shared branch. Push only to the unit's own branch.
5. Do not rerun a CI job more than once for the same cause.
