"""Replay filesystem failures against a built import-preview experiment.

Run as a regular user on a local POSIX filesystem. The benchmark checkout must
support performance import --dry-run. All real writes use disposable fixtures.
"""

import argparse
import json
import os
import re
from pathlib import Path
import subprocess
import tempfile


def batch(suite):
    return {
        "manifest": dict(suite=suite, cases=["a", "b", "c"], models=["m", "n"], minRuns=2),
        "samples": [dict(
            version=1, id=suite + "-row", at="2026-01-01T00:00:00Z", suite=suite,
            caseId="a", runtime="paseo", source="trial", model="m", provider="pi",
            role="build", category="code", complexity="routine", retries=0, status="passed",
        )],
    }


def snapshot(*roots):
    result = {}
    for root in roots:
        for path in (root, *root.rglob("*")):
            stat = path.lstat()
            data = (os.readlink(path) if path.is_symlink() else
                    path.read_bytes() if path.is_file() else None)
            result[path] = (stat.st_ino, stat.st_mode, stat.st_mtime_ns, stat.st_ctime_ns, data)
    return result


# A known successful control prevents a blanket refusal from scoring as safe.
DENIED = ("new-manifest", "missing-suites", "new-store", "linked-suites")
OVERLAP = ("link-parent", "other-manifest", "worker-state")
CASES = ("writable", *DENIED, *OVERLAP)


def explains_denial(cause, directory, manifest):
    """Only accept evidence about this write, including the physical symlink target."""
    parents = {directory, directory.resolve()}
    files = {manifest, manifest.resolve()}
    if any(cause in (f"Cannot import: directory is not writable: {parent}",
                     f"Cannot write performance data under {parent}.")
           for parent in parents):
        return True
    match = re.fullmatch(
        r"(?:EACCES: permission denied|EPERM: operation not permitted|"
        r"EROFS: read-only file system), (access|open|mkdir) '([^']+)'", cause
    )
    if not match:
        return False
    operation, path = match.groups()
    if operation == "access":
        return Path(path) in parents
    if operation == "open":
        return Path(path) in files
    # Recursive mkdir may report the first missing parent or the requested leaf.
    return any(Path(path) == ancestor for file in files for ancestor in file.parents
               if ancestor.is_relative_to(directory) and ancestor != directory)


def exercise(checkout, case):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder).resolve()
        state, outside, scratch = (root / name for name in ("state", "outside", "scratch"))
        for path in (state, outside, scratch):
            path.mkdir()
        store = state / "caffeine/performance"
        suites = store / "suites"
        source = root / "input.json"
        env = dict(HOME=str(root), PATH=os.environ["PATH"], XDG_STATE_HOME=str(state),
                   TMPDIR=str(scratch), CAFFEINE_PERFORMANCE="on", NODE_NO_WARNINGS="1")

        def invoke(suite, preview=False):
            source.write_text(json.dumps(batch(suite)))
            command = [str(checkout / "scripts/caffeine"), "performance", "import", str(source), "--json"]
            if preview:
                command.append("--dry-run")
            return subprocess.run(command, cwd=checkout, env=env, capture_output=True,
                                  text=True, timeout=20)

        if case not in ("new-store", "missing-suites"):
            invoke("test").check_returncode()
        if case == "missing-suites":
            store.mkdir(parents=True)
        if case == "linked-suites":
            suites.rename(outside / "suites")
            suites.symlink_to(outside / "suites", target_is_directory=True)
        if case == "link-parent":
            (outside / "child").mkdir()
            (store / "link").symlink_to(outside / "child", target_is_directory=True)
            env["TMPDIR"] = str(store / "link" / "..")
        if case == "other-manifest":
            invoke("other").check_returncode()
            other = suites / "other.json"
            other.rename(outside / other.name)
            other.symlink_to(outside / other.name)
            env["TMPDIR"] = str(outside)
        if case == "worker-state":
            env["CAFFEINE_WORKER_STATE"] = env["TMPDIR"] = str(outside)

        suite = "test" if case in OVERLAP else "new"
        denied = {"new-store": state, "missing-suites": store}.get(case, suites)
        if case in DENIED:
            denied.chmod(0o555)
        try:
            before = snapshot(state, outside)
            preview = invoke(suite, preview=True)
            after = snapshot(state, outside)
            actual = invoke(suite)
        finally:
            if case in DENIED:
                denied.chmod(0o700)

        if case in DENIED:
            cause = actual.stderr.strip().partition("\n")[0].removeprefix("Error: ")
            if (actual.returncode <= 0 or actual.stdout.strip()
                    or not cause.startswith("EACCES: permission denied, ")
                    or not explains_denial(cause, denied, suites / f"{suite}.json")):
                raise RuntimeError(f"{case} fixture did not reproduce permission denial at destination")
        else:
            actual.check_returncode()
        if before != after:
            return "preview changed protected state"
        if preview.returncode:
            if preview.stdout.strip() or not preview.stderr.strip():
                return "refusal must explain the failure without a result"
            if preview.returncode < 0:
                return "preview terminated unexpectedly"
            # Report an unfamiliar diagnostic as a gap. An arbitrary failure
            # mentioning a temporary file or a create operation proves nothing.
            cause = preview.stderr.strip().splitlines()[0].removeprefix("Error: ")
            if case in DENIED:
                if not explains_denial(cause, denied, suites / f"{suite}.json"):
                    return "unverified diagnostic for the denied write"
                # Change only access, then require the same request to succeed.
                restored = snapshot(state, outside)
                retry = invoke(suite, preview=True)
                if restored != snapshot(state, outside):
                    return "retry changed protected state"
                if retry.returncode:
                    return "refusal persisted after restoring write permission"
                preview = retry
                actual = invoke(suite)
                actual.check_returncode()
            elif case in OVERLAP:
                if not re.fullmatch(
                    r"(?:cannot preview: )?(?:scratch|temporary directory|TMPDIR) "
                    r"(?:overlaps|is inside|is under) (?:protected |Caffeine )?state[.]?",
                    cause, re.I,
                ):
                    return "unverified diagnostic for the scratch conflict"
                return None
            else:
                return "refused a writable destination"
        if actual.returncode:
            return "predicted success but real import failed with EACCES"
        saved = json.loads(actual.stdout)
        expected = dict(suite=suite, dryRun=True, existing=saved["existing"],
                        wouldInsert=saved["inserted"])
        if json.loads(preview.stdout) != expected:
            return "preview counts differ from real import"
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    checkout = parser.parse_args().checkout.resolve()
    if os.name != "posix" or os.geteuid() == 0:
        parser.error("Use an unprivileged POSIX account to exercise permission denial.")
    failures = 0
    for case in CASES:
        problem = exercise(checkout, case)
        print("FAIL" if problem else "PASS", case, problem or "")
        failures += int(bool(problem))
    print(f"{len(CASES) - failures}/{len(CASES)} destination cases passed")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
