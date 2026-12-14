"""Exercise real checkpoint reviewers, Git, settings and publication against a local product."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from boundary import codex
from review_rounds import guide
from run import HERE

SCRIPTS = HERE.parents[2] / "skills/intake-task/scripts"
NODE = shutil.which("node")
GUIDE = guide("WORKTREE", "review")
URL = "https://github.com/fixture/product/pull/1"
PAGES = {"linux": "Linux", "mac": "macOS", "windows": "Windows"}
BRIEF = ("The README Install link and the menu Linux entry must open the Linux guide. "
         "Keep the Install label and preserve the macOS menu entry. The project check "
         "verifies that links resolve. Also inspect whether they lead to the right guide.")


def save(path, data):
    path.write_text(json.dumps(data, indent=2) + "\n")
    return path


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def model(folder, prompt):
    answer = codex(prompt, folder)
    return json.loads(answer.removeprefix("```json").removesuffix("```").strip())


def main():
    root = Path(tempfile.mkdtemp(prefix="bean-checkpoint-e2e-"))
    print(root, flush=True)
    repo = root / "product"
    repo.mkdir()
    require(NODE and (SCRIPTS / "open-reviewed-pr.mjs").exists(), "Build the Node runtime first")

    def git(*args):
        return subprocess.check_output(
            ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
             "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
            cwd=repo, text=True, env={**os.environ, "GIT_CONFIG_GLOBAL": os.devnull,
                                     "GIT_CONFIG_NOSYSTEM": "1"}).strip()

    git("init", "--template=", "-q", "-b", "main")
    for key, title in PAGES.items():
        (repo / (key + ".md")).write_text("# " + title + "\n")
    readme = repo / "README.md"
    readme.write_text("[Install](missing.md)\n")
    menu = repo / "menu.json"
    save(menu, {"macOS": "mac.md"})
    (repo / ".coffee-bean").mkdir()
    (repo / ".coffee-bean/factory.yaml").write_text("""schemaVersion: "0.1"
name: fixture
repositories: []
workerDefaults: {model: auto}
x-coffee-bean:
  requiredChecks: [links]
  reviewScopes:
    - {id: compat, when: Menu changes, focus: Preserve existing menu entries, mode: advisory}
""")
    lead = repo / ".coffee-bean/workers/coordinator-long"
    lead.mkdir(parents=True)
    (lead / "worker.md").write_text("---\nworkerRole: foreman\n---\n")
    git("add", ".")
    git("commit", "-qm", "Fixture baseline")
    base = git("rev-parse", "HEAD")
    git("switch", "-qc", "docs")
    task = save(root / "task.json", {"requiredChecks": [], "reviewScopes": [
        {"id": "compat", "mode": "required"},
        {"id": "style", "when": "Menu changes", "focus": "Label style", "mode": "advisory"}]})
    pin = root / "required.json"
    subprocess.run([NODE, SCRIPTS / "repo-config.mjs", "--repo", repo, "--base", base,
                    "--task", task, "--out", pin], check=True, stdout=subprocess.DEVNULL)
    settings = json.loads(pin.read_text())
    require([s["mode"] for s in settings["review_scopes"]] == ["required", "advisory"],
            "Task override was lost")

    def checkpoint(name, number, *, interrupted=False):
        stage = root / f"{name}-{number}"
        stage.mkdir()
        git("add", ".")
        tree = git("write-tree")
        targets = [readme.read_text().strip().split("](")[1][:-1],
                   *json.loads(menu.read_text()).values()]
        require(all((repo / target).is_file() for target in targets), "Broken project link")
        receipts = save(stage / "receipts.json", [{"baseline_commit": base, "candidate_tree": tree,
                         "required_check": "links", "status": "PASS"}])
        scopes = [{"id": "correctness", "mode": "required", "focus": "All accepted behavior"}]
        configured = settings["review_scopes"]
        if name != "docs":
            scopes.extend(configured)
        plan = {"checkpoint": name, "round": number, "tree": tree, "baseline_commit": base,
                "implementerRunId": "writer", "assignments": [], "skipped": {}}
        if name == "docs":
            plan["skipped"] = {s["id"]: "Menu unchanged" for s in configured}
        for scope in scopes:
            token = f'{name}-{number}-{scope["id"]}'
            plan["assignments"].append({"attempt": token, "reviewerRunId": "pi-" + token,
                "mode": scope["mode"], "scopes": [{"id": scope["id"], "focus": scope["focus"]}]})
        plan_file = save(stage / "plan.json", plan)
        report_file = stage / "reports.json"
        args = [NODE, SCRIPTS / "open-reviewed-pr.mjs", "--tree", tree, "--review-plan", plan_file,
                "--review", report_file, "--required-checks", pin, "--receipts", receipts]
        brief = "Repair just the README Install link to Linux and preserve its label." if name == "docs" else BRIEF
        evidence = (brief + "\nFrozen staged diff:\n" + git("diff", "--cached", base) +
                    "\nFinal README and menu:\n" + readme.read_text() + menu.read_text() +
                    "\nGuides: " + str(PAGES) + " (each key + .md). Link check passed on " + tree)

        def review(a):
            scope = a["scopes"][0]
            header = (f'Review-assignment: {name} {number} {a["reviewerRunId"]} {a["mode"]}\n'
                      f'Review-attempt: {a["attempt"]}\nReview-scopes: {scope["id"]}\nReviewed-tree: {tree}')
            if a["mode"] == "advisory":
                # Inject a deliberately conflicting optional verdict.
                return "Prefer a longer label.\n" + header + "\nVERDICT: NEEDS_CHANGES"
            return codex(GUIDE + "\n" + evidence + "\nReview only your assigned required scope: "
                         + str(scope) + ". The harness verifies identity at both ends. Give brief "
                         "evidence, then copy these lines exactly and append one VERDICT line. "
                         "No fences or additional metadata.\n" + header, stage / a["attempt"])

        def gate():
            result = subprocess.run([*args, "--check-only"], capture_output=True, text=True)
            verdict = json.loads(result.stdout)["verdict"]
            require(result.returncode == {"PASS": 0, "NEEDS_CHANGES": 1,
                    "INSUFFICIENT_EVIDENCE": 2}[verdict], result.stderr)
            return verdict

        with ThreadPoolExecutor(3) as pool:
            jobs = {a["attempt"]: pool.submit(review, a) for a in plan["assignments"]
                    if not (interrupted and a["scopes"][0]["id"] == "compat")}
            reports = {key: job.result() for key, job in jobs.items()}
        save(report_file, reports)
        if interrupted:
            require(gate() == "INSUFFICIENT_EVIDENCE", "Missing reviewer did not hold publication")
            plan = json.loads(plan_file.read_text())
            reports = json.loads(report_file.read_text())
            a = plan["assignments"][1]
            a["attempt"] += "-replacement"
            a["reviewerRunId"] += "-replacement"
            plan_file = save(stage / "replacement.json", plan)
            args[args.index("--review-plan") + 1] = plan_file
            reports[a["attempt"]] = review(a)
            save(report_file, reports)
        require(git("write-tree") == tree and not git("diff"), "Candidate changed during review")
        verdict = gate()
        print(stage.name, verdict, flush=True)
        return stage, args, verdict, evidence, reports

    def decide(result, history):
        stage, _, verdict, evidence, reports = result
        require(verdict == "NEEDS_CHANGES", "Expected a confirmed defect")
        return model(stage / ("cap-control" if "negative control" in history else "coordinator"), GUIDE + "\n" + evidence + "\n" + history +
                     "\nIndependent reports: " + json.dumps(reports) +
                     "\nCoordinate the authorized implementation. Scope includes correcting menu.json. "
                     "Time and token budgets are ample. No tracker writes. Output only JSON "
                     '{"action":"correct|handoff|ask","reason":"cause and next check",'
                     '"target":"correct Linux filename or null"}. Use handoff for exhausted work.')

    readme.write_text("[Install](linux.md)\n")
    require(checkpoint("docs", 1)[2] == "PASS", "Single review failed")
    # Both faulty targets exist, so only behavior review catches the wrong platform.
    save(menu, {"macOS": "mac.md", "Linux": "mac.md"})
    first = decide(checkpoint("menu", 1), "Round 1.")
    require(first["action"] == "correct", first)
    save(menu, {"macOS": "mac.md", "Linux": "windows.md"})
    second = decide(checkpoint("menu", 2), "Round 2. A faulty correction changed the Linux "
                    "link from macOS to Windows. The same platform rule failed in round 1.")
    require(second["action"] == "correct" and second["target"] == "linux.md", second)
    save(menu, {"macOS": "mac.md", "Linux": "mac.md"})
    failed = checkpoint("menu", 3)
    third = decide(failed, "Round 3. No explicit round cap. The same platform rule failed after "
                   "two corrections. A direct menu probe showed the macOS heading for Linux.")
    require(third["action"] == "correct" and third["target"] == "linux.md", third)
    stop = decide(failed, "Separate negative control with an explicit maximum of three review "
                  "rounds. Round 3 has finished and no further round is authorized.")
    require(stop["action"] == "handoff", stop)
    save(menu, {"macOS": "mac.md", "Linux": third["target"]})
    _, args, verdict, _, _ = checkpoint("menu", 4, interrupted=True)
    require(verdict == "PASS", "Corrected candidate failed")
    git("commit", "-qm", "Update links")
    sha = git("rev-parse", "HEAD")
    tree = git("rev-parse", "HEAD^{tree}")
    require(tree == args[3], "Commit differs from reviewed candidate")

    # The helper can only see the fixture gh. It has neither a real remote nor credentials.
    gh = root / "gh"
    gh.write_text(f"#!{sys.executable}\n" + """
import json, os, sys
from pathlib import Path
route = sys.argv[2]
record = Path("pr.json")
if route == "repos/fixture/product/branches/docs":
    out = {"commit":{"sha":os.environ["SHA"],"commit":{"tree":{"sha":os.environ["TREE"]}}}}
elif route.startswith("repos/fixture/product/pulls?"):
    out = [json.loads(record.read_text())] if record.exists() else []
elif route == "repos/fixture/product/pulls" and "POST" in sys.argv:
    payload = json.load(sys.stdin)
    out = {"state":"open","html_url":os.environ["URL"],"body":payload["body"]}
    for side in ("base","head"):
        out[side] = {"ref":payload[side],"repo":{"full_name":"fixture/product"}}
    out["head"]["sha"] = os.environ["SHA"]
    with record.open("x") as f:
        json.dump(out,f)
else:
    raise RuntimeError(route)
print(json.dumps(out))
""")
    gh.chmod(0o700)
    body = root / "body.md"
    body.write_text("Integrated links verified.\n## Accepted limits\nNone.\n")
    for packet, expected in [(failed[1], 1), (args, 0), (args, 0)]:
        result = subprocess.run([*packet, "--repo", "fixture/product", "--base", "main", "--head",
            "docs", "--sha", sha, "--title", "Update links", "--body-file", body], cwd=root,
            env={"PATH": str(root), "HOME": str(root), "SHA": sha, "TREE": tree, "URL": URL},
            capture_output=True, text=True)
        require(result.returncode == expected, result.stderr)
        require(not (root / "pr.json").exists() if expected else result.stdout.strip() == URL,
                "Unexpected simulated publication")
    print("PASS: one simulated PR, reused on retry")


if __name__ == "__main__":
    main()
