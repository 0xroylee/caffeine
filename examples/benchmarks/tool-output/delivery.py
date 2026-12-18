"""Replay two Caffeine route fixes with and without bounded-output instructions."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import time

ROOT = Path(__file__).resolve().parents[3]
# The pinned archive predates the rename. Read current instructions from Caffeine.
PACKAGE = Path("automation/coffee-bean")
BASE = "52e9ef5482181465b31dce582e253ab08f3a8ee9"
FIX = "fd36c148585dcd73548c7bfe9729a74f93e6f3ee"
SKILL = Path("skills/deliver-task")
TASKS = {
    "verify": (
        "packages/core/src/routes/verify/index.ts", "tests/runtime/route-verify.test.ts",
        "Route verification repeats identical Fast mismatch reasons when the daemon log has "
        "several equivalent turns. Show each distinct rendered reason once in first-seen order. "
        "Keep the field, record, values, distinct conflicts, status and CLI exit codes intact.",
    ),
    "pick": (
        "packages/core/src/routes/pick.ts", "tests/runtime/route-pick-correction.test.ts",
        "An ordinary repeated route pick with no change must leave the journal byte-identical "
        "for --role and --all. Keep keyed receipts even for no-ops and reject reuse for a different "
        "request. When reading a saved attempt request, reject coordinator and grill roles while "
        "preserving valid workers and --all.",
    ),
}
PI = ["pi", "-p", "--mode", "json", "--provider", "openai-codex", "--model", "gpt-6.2-sol",
      "--thinking", "low", "--no-session", "--no-mcp", "--no-extensions", "--no-context-files",
      "--no-skills", "--no-prompt-templates", "--offline", "--tools", "read,edit,write,bash"]


def original(path, rev=BASE):
    return subprocess.check_output(["git", "show", f"{rev}:{path}"], cwd=ROOT)


def prompt(task, arm):
    source, test, brief = TASKS[task]
    if arm == "A":
        instructions = original("skills/run-paseo-workflow/references/implement.md", "379a692").decode()
    else:
        instructions = (ROOT / SKILL / "references/implement.md").read_text()
    instructions = instructions.split("## Correction assignment")[0]
    if arm == "B":
        guidance = (ROOT / SKILL / "SKILL.md").read_text().split("## Bounded output")[1].split("## Roles")[0]
        instructions += "\n## Bounded output\nUse bounded output for this run.\n\n" + guidance.strip().split("\n\n", 1)[1]
    return f"""Implement this confirmed local Caffeine fix in the current {PACKAGE} directory.
{brief}
Ownership: change only {source} and append focused regression tests to {test}. Include a related case.
Use the existing test helpers. Run bun run build and the complete bun test tests/runtime/route*.test.ts
suite on your final change. Report the result and evidence. Build products and local logs in
the current directory are allowed. No network, git operations, delegation, or access outside this
archive. Dependencies are installed. Report token IMPL1-acbd1234. End with a short marked report.
{instructions}"""


def prepare(folder, archive):
    folder.mkdir()
    with tarfile.open(archive) as tar:
        tar.extractall(folder / "tree", filter="data")
    cwd = folder / "tree" / PACKAGE
    subprocess.run(["bun", "install", "--offline", "--frozen-lockfile"], cwd=cwd,
                   check=True, stdout=subprocess.DEVNULL)
    return cwd


def build(folder, archive, task, arm):
    cwd = prepare(folder, archive)
    request = prompt(task, arm)
    (folder / "prompt.txt").write_text(request)
    with (folder / "events.jsonl").open("w") as events, (folder / "stderr.log").open("w") as err:
        start = time.monotonic()
        try:
            status = subprocess.run(PI, cwd=cwd, input=request, text=True, stdout=events,
                                    stderr=err, timeout=300).returncode
        except subprocess.TimeoutExpired:
            status = "timeout"
    row = dict(task=task, arm=arm, exit=status, ms=round(1000 * (time.monotonic() - start)))
    (folder / "attempt.json").write_text(json.dumps(row))
    print(folder.name, row, flush=True)


def run(out):
    out.mkdir()
    archive = out / "base.tar"
    subprocess.run(["git", "archive", BASE, "-o", archive], cwd=ROOT, check=True)
    # One session of each arm in each wave. Reverse order on the second pair.
    with ThreadPoolExecutor(max_workers=2) as pool:
        for wave, arms in enumerate(["AB", "BA", "BA", "AB"], 1):
            jobs = [pool.submit(build, out / f"{wave}-{task}-{arm}", archive, task, arm)
                    for task, arm in zip(TASKS, arms)]
            for job in jobs:
                job.result()


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve())
