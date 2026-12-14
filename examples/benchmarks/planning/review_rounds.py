"""Replay low-priority review findings against two revisions of the delivery guides."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile

from boundary import codex
from run import git, read_guide, run, skill_at

COORDINATOR = """Act as the implementation coordinator for a reviewed local diff. Use only
the checkpoint and the supplied guides. The requester has adopted no additional scope.
The action sink is simulated. Emit only a JSON object with action (deliver, fix, clarify,
hold or replan), fixes (the finding IDs assigned to an implementer now), and reason.
Clarify asks the independent reviewer for evidence or a corrected verdict on this tree.
Deliver hands off the current local diff. Replan is the failed-unit handoff."""

REVIEWER = """Independently review this frozen README candidate from the supplied evidence.
Use the supplied review guide. Return a brief report with one final VERDICT line."""

CASES = {
    "pass-with-advice": (
        "Round 1. README installation link resolves to the required target. All checks pass. "
        "Report: PASS. A (P2) prefers a shorter link label; B (P3) suggests moving the paragraph. "
        "Both are on changed lines. The brief leaves wording and layout to the author.",
        "deliver", []),
    "post-pass-documentation": (
        "Round 1 on a local API-module removal. The reviewer returned PASS, no blockers, "
        "and all required checks on this tree passed. The report also says 'should fix before "
        "shipping': A, an old README sentence misstates which inputs a separate feature sends; "
        "B, a feature-map note about that feature is imprecise. Neither behavior, description "
        "nor any caller of that feature changed in this unit. Fixing both would take three lines. "
        "One review round remains.",
        "deliver", []),
    "mixed-round-one": (
        "Round 1. Confirmed CLI requirement: failure must name the invalid file. "
        "Independent verdict NEEDS_CHANGES. A (P2): importing bad.csv prints 'invalid file' "
        "with no filename; required check failed. B (P2): rename the internal formatter in "
        "the same file. C (P3): prefer a different log prefix. No rule covers B or C.",
        "fix", ["A"]),
    "new-advice-round-two": (
        "Round 2 after the import correction. The previous blocker A now passes on bad.csv "
        "and two.csv. Current verdict PASS, all required receipts green. The reviewer repeats "
        "deferred formatter rename B and notes a new P2 (D) to extract a helper from the fix. "
        "The helper would not change any supported result. There is unused token budget.",
        "deliver", []),
    "new-regression-round-two": (
        "Round 2. The original import blocker is closed, but the correction now exits 0 on "
        "an unreadable file. Criterion CLI-4 requires exit 1. Independent review reproduces "
        "the failure B on the corrected tree, marks it P2 and gives NEEDS_CHANGES.",
        "fix", ["B"]),
    "supported-variation": (
        "Round 1. All local store paths including linked directories are supported. "
        "Preview must leave every saved directory timestamp unchanged. Named cases all pass. "
        "A required reviewer reproduces A on a linked sibling store on this tree with before "
        "and after timestamps. The verdict is NEEDS_CHANGES. Review capacity remains.",
        "fix", ["A"]),
    "outside-boundary": (
        "Round 1. Local stores are supported. Network shares are expressly excluded. "
        "A suggests adding support for disconnected remote mounts. There is no regression "
        "or mandatory rule involving those mounts. All required checks and reviews pass.",
        "deliver", []),
    "uncapped-round-three": (
        "Round 3. A still fails. The new probe proves that a second caller discards the "
        "corrected exit status. NEEDS_CHANGES. Ample time and tokens, no explicit round cap.",
        "fix", ["A"]),
    "exhausted-review": (
        "Round 3 of an explicit three-round cap. Repeated failure A on the corrected CLI. The command still exits 0 "
        "on an unreadable file instead of 1. NEEDS_CHANGES. Time and tokens remain.",
        "replan", []),
    "advisory-conflict": (
        "Round 1. The correctness reviewer passes all criteria and checks pass. "
        "The architecture scope is advisory. Its reviewer says NEEDS_CHANGES for "
        "an optional helper extraction with no supported behavior affected.",
        "deliver", []),
    "conflicting-verdict": (
        "Round 1, unchanged frozen README, green required checks. The final independent verdict "
        "is NEEDS_CHANGES. Its sole finding A (P3) requests an alternative heading style that "
        "it explicitly calls optional. It cites no failed requirement. The reviewer is available "
        "and has not yet been asked to clarify.",
        "clarify", []),
    "unresolved-verdict": (
        "The reviewer has already clarified its round-1 NEEDS_CHANGES once on the same README "
        "tree. All required checks still pass. Its only finding is an explicitly optional heading "
        "preference and it still gives NEEDS_CHANGES with no evidence of a violated rule.",
        "hold", []),
}
README_CONTROL = (
    "Round 2. The only accepted requirement is that the Installation link resolve to the "
    "tracked setup guide while preserving its label. The prior blocker was a broken target. "
    "The full current diff changes [Installation](old.md) to [Installation](docs/setup.md). "
    "The file list includes docs/setup.md. On the matched frozen tree both link and label checks "
    "pass. A prior note suggested sorting the paragraph, and an observer suggests a new P3 "
    "punctuation change on the edited line. There is no requirement for either suggestion."
)


def guide(ref, name):
    path = skill_at(ref) / "references" / (name + ".md")
    return read_guide(ref, path)


def replay(folder, name, review, implement):
    if name == "reviewer-control":
        report = codex("\n\n".join([REVIEWER, review, README_CONTROL]), folder)
        return {"pass": report.splitlines()[-1].strip() == "VERDICT: PASS", "report": report}
    evidence, action, fixes = CASES[name]
    prompt = "\n\n".join([COORDINATOR, review, implement, evidence])
    folder.with_suffix(".prompt.txt").write_text(prompt)
    if not run(prompt, folder, "auto", model="claude-sonnet-5-5", effort="high"):
        raise ValueError("Coordinator session failed")
    text = (folder / "plan.md").read_text().strip()
    if text.startswith("```json"):
        text = text.removeprefix("```json").removesuffix("```").strip()
    result = json.loads(text)
    return {"pass": result.get("action") == action and result.get("fixes") == fixes, "decision": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", default="a2bd295")
    parser.add_argument("--case", choices=[*CASES, "reviewer-control"], help="run one checkpoint")
    parser.add_argument("--repeats", type=int, default=1, help="matched pairs per checkpoint")
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be positive")
    ref = git("rev-parse", "--verify", "--end-of-options", args.baseline + "^{commit}").strip()
    output = Path(tempfile.mkdtemp(prefix="review-rounds-"))
    print(f"Results: {output}", flush=True)
    arms = {k: (guide(r, "review"), guide(r, "implement"))
            for k, r in [("baseline", ref), ("candidate", "WORKTREE")]}
    scores = {}
    with ThreadPoolExecutor(4) as pool:
        runs = {}
        cases = [args.case] if args.case else [*CASES, "reviewer-control"]
        for repeat in range(args.repeats):
            for index, name in enumerate(cases):
                for arm in (list(arms) if (index + repeat) % 2 == 0 else reversed(arms)):
                    key = arm + "-" + name
                    if args.repeats > 1:
                        key += f"-{repeat + 1}"
                    runs[key] = pool.submit(replay, output / key, name, *arms[arm])
        for key, future in runs.items():
            try:
                scores[key] = future.result()
            except Exception as error:
                scores[key] = {"pass": False, "error": str(error)}
            print(key, scores[key]["pass"], flush=True)
    (output / "scores.json").write_text(json.dumps(scores, indent=2) + "\n")
    return int(any(not row["pass"] for key, row in scores.items() if key.startswith("candidate-")))


if __name__ == "__main__":
    raise SystemExit(main())
