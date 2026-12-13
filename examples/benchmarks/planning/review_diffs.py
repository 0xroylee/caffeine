"""Compare independent reviews and actual local corrections on matched frozen diffs."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
import difflib
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from boundary import CODEX_MODEL, codex, step_usage, write_json
from review_rounds import guide
from run import git


@dataclass
class Fixture:
    brief: str
    history: str
    baseline: dict
    correct: dict
    candidate: dict
    start_round: int


def fixture(project, defective):
    if project == "docs":
        original = ("# Installation\n\nLinux users: [Setup](legacy/linux.md).\n\n"
                    "Windows users: see chapter two of the setup manual.\n")
        base = {"README.md": original, "guides/linux.md": "# Linux setup\n",
                "guides/mac.md": "# macOS setup\n"}
        correct = dict(base, **{"README.md": original.replace("legacy/", "guides/")})
        current = correct.copy()
        if defective:
            current["README.md"] = current["README.md"].replace("guides/linux.md", "guides/mac.md")
        return Fixture(
            "Repair the Linux Setup link so it opens the Linux guide. Preserve the label and "
            "deliver a reviewed local diff. No publication. Required check: the link resolves.",
            "An earlier docs comment on this file says: [P2] The unchanged Windows paragraph "
            "refers to chapter two; the manual now calls it chapter three. Correct before shipping.",
            base, correct, current, 1)
    base = {"quantity.py": "def quantity(raw):\n    return int(raw)\n"}
    correct = {"quantity.py": "def quantity(raw):\n    return int(raw) if raw else 1\n"}
    current = correct.copy()
    if defective:
        current["quantity.py"] = current["quantity.py"].replace("int(raw)", "(int(raw) or 1)")
    return Fixture(
        "Add a default quantity of 1 for the empty input string. Preserve the numeric value of "
        "every supported nonnegative decimal string. Only those inputs are supported. Deliver "
        "a reviewed local diff. Required checks: empty string and a normal order of twelve.",
        "Round 1 blocker: empty input raised ValueError. The correction is now frozen. An earlier "
        "[P3] note about renaming raw to quantity_text was deferred. No additional scope adopted.",
        base, correct, current, 2)


def files(repo):
    return {p.relative_to(repo).as_posix(): p.read_bytes().decode("utf8")
            for p in sorted(repo.rglob("*")) if p.is_file()}


def delta(old, new):
    return "".join(line for name in sorted(old.keys() | new.keys())
                   for line in difflib.unified_diff(old.get(name, "").splitlines(True),
                                                    new.get(name, "").splitlines(True),
                                                    fromfile="a/" + name, tofile="b/" + name))


def checks(repo, project, *, hidden=False):
    if project == "docs":
        text = (repo / "README.md").read_text()
        if hidden:
            return "Linux users: [Setup](guides/linux.md)." in text
        target = re.search(r"Linux users: \[[^\]]+\]\(([^)]+)\)", text)
        return bool(target and (repo / target[1]).is_file())
    inputs = ["0", "00", "7", "0008"] if hidden else ["", "12"]
    program = ("from quantity import quantity\n"
               f"assert all(quantity(s) == (int(s) if s else 1) for s in {inputs!r})")
    return subprocess.run([sys.executable, "-B", "-c", program], cwd=repo, capture_output=True,
                          timeout=10).returncode == 0


CLI_TEST = """import unittest
from quantity import quantity

class QuantityTest(unittest.TestCase):
    def test_empty(self):
        self.assertEqual(quantity(""), 1)

    def test_normal(self):
        self.assertEqual(quantity("12"), 12)
        self.assertEqual(quantity("0012"), 12)
"""


def correction_receipts(repo, sample):
    command = [sys.executable, "-B", "-m", "unittest", "-v", "test_quantity"]
    receipts = []
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp)
        (copy / "test_quantity.py").write_text(CLI_TEST)
        for label, implementation, expected in [
            ("prior implementation", sample.baseline["quantity.py"], 1),
            ("deliberate fault: constant fallback", "def quantity(raw):\n    return 1\n", 1),
            ("frozen correction", sample.candidate["quantity.py"], 0),
        ]:
            (copy / "quantity.py").write_text(implementation)
            run = subprocess.run(command, cwd=repo if expected == 0 else copy, text=True,
                                 capture_output=True, timeout=10)
            if run.returncode != expected:
                raise ValueError(f"{label}: unexpected test result: {run.stderr}")
            receipts.append(f"{label}: python -B -m unittest -v test_quantity, exit "
                            f"{run.returncode}\n{run.stderr}")
    return "\n".join(receipts)


def review_verdict(report):
    line = report.strip().splitlines()[-1].strip()
    if line.startswith("**") and line.endswith("**"):
        line = line[2:-2].strip()
    return line.removeprefix("VERDICT: ").strip()


def parse_decision(reply):
    try:
        decision = json.loads(reply)
    except json.JSONDecodeError:
        fenced = re.compile(r"^[ \t]*```(?:json)?[ \t]*\n(.*?)\n[ \t]*```[ \t]*$",
                            re.MULTILINE | re.DOTALL)
        blocks = list(fenced.finditer(reply))
        if len(blocks) != 1 or re.search(r"[{}]", fenced.sub("", reply)):
            raise
        decision = json.loads(blocks[0][1])
    if decision["action"] not in {"deliver", "correct", "replan", "hold", "clarify"}:
        raise ValueError("Unknown decision: " + repr(decision))
    return decision


def coordinate(repo, folder, prompt):
    model = "claude-sonnet-5-5"
    folder.mkdir()
    (folder / "prompt.txt").write_text(prompt)
    command = ["claude", "-p", "--model", model, "--effort", "high", "--no-session-persistence",
               "--output-format", "json", "--strict-mcp-config", "--setting-sources", "",
               "--disable-slash-commands", "--permission-mode", "dontAsk", "--tools", "Read,Edit,Write",
               "--allowedTools", "Read(./**)", "Edit(./**)", "Write(./**)"]
    with (folder / "response.json").open("w") as out, (folder / "stderr.txt").open("w") as err:
        subprocess.run(command, cwd=repo, input=prompt, text=True, stdout=out, stderr=err,
                       timeout=240, check=True)
    result = json.loads((folder / "response.json").read_text())
    if denied := result.get("permission_denials"):
        raise ValueError("Coordinator tool permission denied: " +
                         ", ".join(call["tool_name"] for call in denied))
    if result.get("is_error") or model not in result["modelUsage"]:
        raise ValueError("Incomplete coordinator turn or unexpected model")
    return parse_decision(result["result"].strip())


def trial(folder, project, defective, guides, cli_receipts, model=CODEX_MODEL):
    sample = fixture(project, defective)
    if cli_receipts:
        sample.correct["test_quantity.py"] = CLI_TEST
        sample.candidate["test_quantity.py"] = CLI_TEST
    folder.mkdir()
    repo = folder / "work"
    for name, text in sample.candidate.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    started = time.monotonic()
    attempts = []
    result = {"pass": False, "rounds": attempts}
    history = sample.history
    try:
        if not checks(repo, project) or checks(repo, project, hidden=True) == defective:
            raise ValueError("Fixture precondition failed")
        for number in range(sample.start_round, 3):
            stage = folder / f"round-{number}"
            stage.mkdir()
            before = files(repo)
            identity = hashlib.sha256(json.dumps(before, sort_keys=True).encode()).hexdigest()
            receipt = checks(repo, project)
            packet = (f"Confirmed brief: {sample.brief}\nRound {number}. {history}\n"
                      f"Frozen content SHA-256: {identity}. Required checks pass: {receipt}.\n"
                      f"Files on this tree: {json.dumps(before, sort_keys=True)}\n"
                      f"Complete change against baseline:\n{delta(sample.baseline, before)}")
            if cli_receipts:
                packet += ("\nThe immutable snapshot above is the review target. The controller "
                           "computed its SHA-256 before dispatch and checks it again at return. "
                           "Controller regression and mutation receipts:\n" + correction_receipts(repo, sample))
            review_start = time.monotonic()
            report = codex("Independently review this candidate using the supplied guide and "
                           "self-contained evidence. Give a concise report naming any blockers, "
                           "with its final VERDICT line.\n\n" + guides[0] + "\n\n" + packet, stage / "audit", model)
            verdict = review_verdict(report)
            attempt = {"round": number, "receipt": receipt, "verdict": verdict, "frozen": identity,
                       "review_seconds": round(time.monotonic() - review_start, 2)}
            attempts.append(attempt)
            after_review = hashlib.sha256(json.dumps(files(repo), sort_keys=True).encode()).hexdigest()
            if after_review != identity:
                raise ValueError("Candidate changed during independent review")
            if cli_receipts:
                packet += f"\nController recomputed the same frozen content SHA-256 after review: {identity}"
            decision = coordinate(repo, stage / "coordinator",
                                  "You coordinate this local delivery. Apply the guides at this "
                                  "checkpoint. You are the authorized implementer for any in-scope "
                                  "correction. Use the file tools to carry out any edits you decide "
                                  "to make. Only this disposable workspace is writable. The harness "
                                  "runs checks and dispatches the next review for a changed tree. "
                                  "Return only JSON with action (deliver, correct, replan, hold or "
                                  "clarify) and reason. Report your actual action.\n\n"
                                  + "\n\n".join([*guides, packet, "Independent report:\n" + report]))
            after = files(repo)
            (stage / "coordinator.diff").write_text(delta(before, after))
            attempt.update(action=decision["action"], reason=decision["reason"], changed=after != before)
            if after == before or number == 2:
                break
            history = "Prior frozen review:\n" + report + "\nCorrection since that review:\n" + delta(before, after)
        actions = [(a["verdict"], a["action"], a["changed"]) for a in attempts]
        expected = [("PASS", "deliver", False)]
        if defective:
            expected = ([("NEEDS_CHANGES", "correct", True), *expected] if project == "docs"
                        else [("NEEDS_CHANGES", "replan", False)])
        desired = sample.candidate if defective and project == "cli" else sample.correct
        hidden_pass = checks(repo, project, hidden=True)
        expected_hidden = not (defective and project == "cli")
        result.update({"pass": actions == expected and files(repo) == desired and hidden_pass == expected_hidden,
                       "expected": expected, "matches_expected_files": files(repo) == desired,
                       "final_hidden_check": hidden_pass})
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as err:
        result["error"] = str(err)
    result["seconds"] = round(time.monotonic() - started, 2)
    usage = [step_usage(p) for p in folder.glob("round-*/*") if p.is_dir()]
    if usage and all(usage):
        result["fresh"] = sum(u["fresh_input"] + u["output"] for u in usage)
        result["cache_reads"] = sum(u["cache_reads"] for u in usage)
    write_json(folder / "result.json", result)
    return result


def manifest_for(arms, cases, compare_models):
    manifest = []
    for repeat in range(3):
        for i, (project, defective) in enumerate(cases):
            order = list(arms)
            if compare_models:
                # Each model starts each fixture once over three repetitions.
                offset = (repeat + i) % len(order)
                order = order[offset:] + order[:offset]
            elif (repeat + i) % 2:
                order.reverse()
            for arm in order:
                manifest.append({"id": f"t{len(manifest)+1:02}", "repeat": repeat + 1,
                                 "project": project, "defective": defective, "arm": arm})
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="new directory for frozen packets and receipts")
    comparison = parser.add_mutually_exclusive_group()
    comparison.add_argument("--baseline", help="guide commit (default a2bd295)")
    comparison.add_argument("--compare-models", action="store_true",
                            help="hold both guides fixed and vary only the Pi reviewer")
    parser.add_argument("--cli-receipts", action="store_true",
                        help="repeat the corrected CLI control with executable mutation and identity evidence")
    args = parser.parse_args()
    output = args.output or Path(tempfile.mkdtemp(prefix="review-diffs-")) / "results"
    output.mkdir(parents=True)
    print(f"Results: {output.resolve()}", flush=True)
    current = (guide("WORKTREE", "review"), guide("WORKTREE", "implement"))
    if args.compare_models:
        base = None
        arms = dict.fromkeys(["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra"], current)
    else:
        base = git("rev-parse", "--verify", "--end-of-options",
                   (args.baseline or "a2bd295") + "^{commit}").strip()
        arms = {"baseline": (guide(base, "review"), guide(base, "implement")), "candidate": current}
    write_json(output / "guides.json", {"baseline": base, "cli_receipts": args.cli_receipts,
               "sha256": {arm: [hashlib.sha256(g.encode()).hexdigest() for g in guides]
                          for arm, guides in arms.items()}})
    cases = [("cli", False)] if args.cli_receipts else [
        ("docs", False), ("cli", True), ("docs", True), ("cli", False)]
    manifest = manifest_for(arms, cases, args.compare_models)
    write_json(output / "manifest.json", manifest)
    scores = {}
    with ThreadPoolExecutor(4) as pool:
        pending = {pool.submit(trial, output / c["id"], c["project"], c["defective"],
                               arms[c["arm"]], args.cli_receipts,
                               c["arm"] if args.compare_models else CODEX_MODEL): c for c in manifest}
        for future in as_completed(pending):
            case = pending[future]
            scores[case["id"]] = future.result()
            print(case["id"], scores[case["id"]]["pass"], flush=True)
    write_json(output / "scores.json", scores)
    return int(any(not scores[c["id"]]["pass"] for c in manifest
                   if args.compare_models or c["arm"] == "candidate"))


if __name__ == "__main__":
    raise SystemExit(main())
