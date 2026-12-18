"""Compare two planning guides on the same frozen brief."""

import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import time


HERE = Path(__file__).resolve().parent
SKILL = Path("skills/deliver-task")
LEGACY_SKILL = Path("skills/run-paseo-workflow")
MODEL = "claude-opus-5-5"
INSTRUCTION = (
    "You are the read-only planner for the confirmed design-only assignment below. "
    "The supplied workflow and planning reference govern your answer. All project "
    "facts needed for this fixture are supplied. Return the actual plan for the "
    "requester in English Markdown, up to 220 words, proportionate to the task."
)


def git(*args):
    return subprocess.check_output(["git", "-C", HERE, *args], text=True)


def skill_at(ref):
    # Git reads historical blobs without following the installed skill links.
    for directory in (SKILL, Path("automation/caffeine/skills/deliver-task"), Path("automation/coffee-bean/skills/deliver-task")):
        if ref == "WORKTREE" or git("ls-tree", "--full-tree", ref, "--", str(directory / "SKILL.md")):
            return directory
    return LEGACY_SKILL


def read_guide(ref, path):
    if ref == "WORKTREE":
        return (HERE.parents[2] / path).read_text()
    return git("show", f"{ref}:{path}")


def load_guides(ref):
    revision = ref if ref == "WORKTREE" else git(
        "rev-parse", "--verify", "--end-of-options", ref + "^{commit}"
    ).strip()
    skill = skill_at(revision)
    return revision, [read_guide(revision, skill / f) for f in ("SKILL.md", "references/plan.md")]


def snapshot(ref, brief):
    revision, guides = load_guides(ref)
    return revision, "\n".join([INSTRUCTION, *guides, "Confirmed brief", brief])


def run(prompt, folder, permission_mode="plan", *, model=MODEL, effort="medium"):
    folder.mkdir()
    command = [
        "claude", "-p", "--model", model, "--effort", effort, "--permission-mode", permission_mode,
        "--tools", "", "--strict-mcp-config", "--setting-sources", "",
        "--no-session-persistence", "--output-format", "json",
    ]
    started = time.monotonic()
    error = None
    with (folder / "response.json").open("w") as stdout, (folder / "stderr.txt").open("w") as stderr:
        try:
            subprocess.run(command, input=prompt, text=True, cwd=folder, stdout=stdout,
                           stderr=stderr, timeout=240, check=True)
            result = json.loads((folder / "response.json").read_text())
            if not isinstance(result, dict) or result.get("is_error"):
                raise ValueError("Claude returned an error or an unexpected response")
            plan = result.get("result")
            if not isinstance(plan, str) or not plan.strip():
                raise ValueError("Claude did not return a plan")
            if model not in result.get("modelUsage", {}):
                raise ValueError(f"Response did not report the requested model {model}")
            (folder / "plan.md").write_text(plan.strip() + "\n")
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            error = str(exc)
    record = {"elapsed_seconds": round(time.monotonic() - started, 2), "error": error}
    (folder / "attempt.json").write_text(json.dumps(record, indent=2) + "\n")
    print(folder.name, error or "ready to score", flush=True)
    return error is None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=sorted(p.stem for p in (HERE / "cases").glob("*.md")))
    parser.add_argument("baseline", help="baseline Git revision")
    parser.add_argument("candidate", help="candidate Git revision or WORKTREE")
    parser.add_argument("--rounds", type=int, default=1, help="matched pairs to run (default 1)")
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error("--rounds must be at least 1")
    brief = (HERE / "cases" / (args.case + ".md")).read_text().strip()
    variants = {"baseline": snapshot(args.baseline, brief), "candidate": snapshot(args.candidate, brief)}
    output = Path(tempfile.mkdtemp(prefix="planning-benchmark-"))
    print(f"Results: {output}", flush=True)
    manifest = {"case": args.case, "rounds": args.rounds, "model": MODEL, "effort": "medium",
                "revisions": {name: rev for name, (rev, _) in variants.items()}}
    (output / "run.json").write_text(json.dumps(manifest, indent=2) + "\n")
    for name, (_, prompt) in variants.items():
        (output / (name + "-prompt.txt")).write_text(prompt)

    complete = True
    for index in range(args.rounds):
        order = list(variants) if index % 2 == 0 else list(reversed(variants))
        for name in order:
            if not run(variants[name][1], output / f"{index + 1}-{name}"):
                complete = False
    return 0 if complete else 1


if __name__ == "__main__":
    raise SystemExit(main())
