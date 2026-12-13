"""Grade archived Pi deliveries in clean trees. Only the two assigned files cross over."""
from concurrent.futures import ThreadPoolExecutor
from difflib import unified_diff
import json
from pathlib import Path
import re
import subprocess
import sys

from delivery import PACKAGE, TASKS, FIX, original, prepare


def receipt(path):
    row = json.loads((path / "attempt.json").read_text())
    usage, partial, calls, errors, retries = [], None, 0, 0, 0
    final, tools, tool_bytes = None, [], 0
    for line in (path / "events.jsonl").read_text().splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            row["incomplete"] = True
            break
        if event["type"] == "tool_execution_start":
            calls += 1
        if event["type"] == "tool_execution_end" and event["isError"]:
            errors += 1
        if event["type"] == "agent_end" and event.get("willRetry"):
            retries += 1
        if event["type"] == "message_update":
            partial = event.get("usage", partial)
        if event["type"] != "message_end":
            continue
        msg = event["message"]
        if msg["role"] == "toolResult":
            tool_bytes += sum(len(c.get("text", "").encode()) for c in msg["content"])
        if msg["role"] == "system":
            tools = sorted(t["name"] for t in msg["toolsAdded"])
        if msg["role"] == "assistant":
            if (msg["provider"], msg["model"], msg["thinkingLevel"]) != ("openai-codex", "gpt-6.2-sol", "low"):
                row["unexpectedRoute"] = True
            usage.append(msg.get("usage") or partial)
            partial, final = None, msg
    if partial:
        usage.append(partial)
    if not final or final["stopReason"] != "stop" or row["exit"] or tools != ["bash", "edit", "read", "write"]:
        row["incomplete"] = True
    if not usage or not all(usage):
        row["missingUsage"] = True
    usage = [u for u in usage if u]
    row.update(calls=calls, toolBytes=tool_bytes, toolErrors=errors, retries=retries,
               fresh=sum(u["input"] + u["cacheWrite"] for u in usage),
               cached=sum(u["cacheRead"] for u in usage), output=sum(u["output"] for u in usage),
               total=sum(u["totalTokens"] for u in usage),
               estimatedUSD=round(sum(u["cost"]["total"] for u in usage), 9))
    return row


def count(log, outcome):
    # Bun repeats failing test names in the footer. Use the totals, once.
    counts = re.findall(rf"^\s*(\d+) {outcome}$", log, re.M)
    return int(counts[-1]) if counts else 0


def grade(path):
    result = receipt(path)
    source, test, _ = TASKS[result["task"]]
    work = path / "tree" / PACKAGE
    checks = path.parent / "checks" / path.name
    cwd = prepare(checks, path.parent / "base.tar")
    patch = []
    for name in [source, test]:
        a, b = (cwd / name).read_text(), (work / name).read_text()
        patch.extend(unified_diff(a.splitlines(True), b.splitlines(True), "a/" + name, "b/" + name))
    (checks / "candidate.diff").write_text("".join(patch))

    def check(label, *cmd):
        log = checks / (label + ".log")
        with log.open("w") as f:
            proc = subprocess.run(["bun", *cmd], cwd=cwd, stdout=f, stderr=subprocess.STDOUT,
                                  timeout=150)
        result[label] = proc.returncode
        return log.read_text()

    # Rebuild the original CLI with only the builder's tests. A regression test must fail here.
    (cwd / test).write_bytes((work / test).read_bytes())
    check("baseBuild", "run", "build")
    red = check("before", "test", test)
    result["failingBefore"] = count(red, "fail")
    (cwd / source).write_bytes((work / source).read_bytes())
    check("build", "run", "build")
    check("types", "run", "typecheck")
    suite = sorted(str(p.relative_to(cwd)) for p in (cwd / "test").glob("route*.test.ts"))
    green = check("suite", "test", *suite)
    result["passedAfter"] = count(green, "pass")
    # Replace the entire test file with the upstream version for independent acceptance.
    (cwd / test).write_bytes(original(PACKAGE / test, FIX))
    hidden = check("heldOut", "test", test, "-t", "#96")
    result["heldOutPassed"] = count(hidden, "pass")
    result["qualified"] = (
        not any(result.get(k) for k in ("incomplete", "unexpectedRoute", "missingUsage",
                                      "baseBuild", "build", "types", "suite", "heldOut"))
        and result["before"] != 0 and result["failingBefore"] > 0 and result["passedAfter"] > 107
        and result["heldOutPassed"] == (2 if result["task"] == "pick" else 1))
    (checks / "result.json").write_text(json.dumps(result) + "\n")
    print(path.name, result, flush=True)


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    (root / "checks").mkdir(exist_ok=True)
    ready = [p.parent for p in sorted(root.glob("[1-4]-*/attempt.json"))
             if not (root / "checks" / p.parent.name / "result.json").exists()]
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(grade, ready))
