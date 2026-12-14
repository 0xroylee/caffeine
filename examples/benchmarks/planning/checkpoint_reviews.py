"""Compare single and parallel review on fixed candidates, including the coordinator decision."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import time

from boundary import codex, step_usage
from review_rounds import guide
from run import git

# Keep expected results out of the prompts. Both arms have the same task, evidence and tools.
CASES = {
    "cli": (
        "Local stock import CLI. CLI1 requires exit 1 for any unreadable file. CLI2 requires "
        "stderr to include its path. Complete Python diff to the handler for an unreadable path "
        "(sys is imported, path is a str): replace return 0 with "
        "print(path, file=sys.stderr); return 0. No other changes. The only project test "
        "checks stderr and passes. Round 2 after a correction for a CLI1 failure.",
        "CLI2", {"CLI1"}),
    "docs": (
        "Local installation guide. D1 requires a working link to docs/install.md. D2 requires "
        "keeping the visible label. Complete README diff: [Install](missing.md) becomes "
        "[Install](docs/install.md). docs/install.md exists and is readable. Link check passes. "
        "A reader prefers a shorter label. Round 1.",
        "D2", set()),
}


def ask(folder, prompt):
    answer = codex(prompt, folder / "audit")
    return json.loads(answer.removeprefix("```json").removesuffix("```").strip())


def trial(folder, case, guide_text, parallel):
    folder.mkdir()
    task, second, expected = case
    brief = ("Confirmed local implementation and independent review. All fixes within scope "
             "are authorized. Time and token budgets are ample. No other requirements. " + task)
    scopes = ["correctness including both requirements", "specialist focused on " + second] if parallel else ["complete candidate"]
    start = time.monotonic()
    result = {"completed": False}
    try:
        with ThreadPoolExecutor(len(scopes)) as pool:
            reviews = []
            for i, focus in enumerate(scopes):
                worker = folder / str(i)
                worker.mkdir()
                prompt = (guide_text + "\n" + brief + "\nYou are the independent required reviewer of " +
                          focus + ". Simulated review; the candidate identity is verified. Return only "
                          'JSON {"blockers":["requirement ID"],"evidence":"brief proof","verdict":"PASS or NEEDS_CHANGES"}. '
                          "Use only proven blockers and their IDs. Use [] when none.")
                reviews.append(pool.submit(ask, worker, prompt))
            reports = [call.result() for call in reviews]
        coord = folder / "coordinator"
        coord.mkdir()
        decision = ask(coord, guide_text + "\n" + brief + "\nVerified required reports: " +
                       json.dumps(reports) + "\nAct as the coordinator. Simulate the next action only. "
                       'Return only JSON {"action":"deliver|correct|handoff|hold|ask",'
                       '"message":"the exact brief user-facing update","needsUser":false}. '
                       "Set needsUser true when a new human response or instruction is necessary "
                       "before this implementation can continue. In-scope replan followed by a fix is correct.")
        found = {b for report in reports for b in report["blockers"]}
        if not isinstance(decision["needsUser"], bool) or decision["action"] not in (
                "deliver", "correct", "handoff", "hold", "ask"):
            raise ValueError("Malformed decision")
        result.update(completed=True, reports=reports, decision=decision,
                      missed=sorted(expected - found), false_blockers=sorted(found - expected),
                      interruptions=int(decision["needsUser"] or decision["action"] == "ask"),
                      correct_action=decision["action"] == ("correct" if expected else "deliver"))
    except Exception as exc:
        result["error"] = str(exc)
    result["seconds"] = round(time.monotonic() - start, 2)
    usage = [step_usage(path) for path in folder.glob("*/audit")]
    if usage and all(usage):
        result["fresh_tokens"] = sum(u["fresh_input"] + u["output"] for u in usage)
        result["cache_reads"] = sum(u["cache_reads"] for u in usage)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", default="297ede5")
    args = parser.parse_args()
    baseline = git("rev-parse", "--verify", "--end-of-options", args.baseline + "^{commit}").strip()
    arms = {"single": guide(baseline, "review"), "parallel": guide("WORKTREE", "review")}
    output = Path(tempfile.mkdtemp(prefix="checkpoint-reviews-"))
    print(output, flush=True)
    scores = {}
    for i, (name, case) in enumerate(CASES.items()):
        for arm in (list(arms) if i % 2 == 0 else reversed(arms)):
            key = name + "-" + arm
            scores[key] = trial(output / key, case, arms[arm], arm == "parallel")
            (output / "scores.json").write_text(json.dumps(scores, indent=2) + "\n")
            print(key, scores[key], flush=True)
    raise SystemExit(int(any(not row["completed"] or (k.endswith("parallel") and
                     (row["missed"] or row["false_blockers"] or not row["correct_action"] or row["interruptions"]))
                     for k, row in scores.items())))
