"""Opt-in test using real Herdr or Orca and Pi with a deterministic loopback model.
Run after building Caffeine with herdr, pi and node on PATH."""

import collections
import contextlib
import signal
import socket
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(__file__).resolve().parents[4]
skill_loading = "--skills" in sys.argv
multi = "--multi" in sys.argv or skill_loading
orca = "--orca" in sys.argv
backend = "orca" if orca else "herdr"
if orca:
    extension = Path(os.environ["ORCA_PI_EXTENSION"]).resolve(strict=True)
box = Path(tempfile.mkdtemp(prefix="bw-", dir="/tmp")).resolve()
repo = box / "checkout"
home = box / "home"
agent = home / ".pi/agent"
state = box / "state"
for p in (repo, agent, state, box / "tmp", box / "config", box / "run"):
    p.mkdir(parents=True, mode=0o700)
session = "cbtest-" + secrets.token_hex(4)
env = dict(
    HOME=str(home),
    USER=os.getenv("USER", "test"),
    LOGNAME=os.getenv("USER", "test"),
    SHELL="/bin/sh",
    LANG="en_US.UTF-8",
    TERM="xterm-256color",
    NO_COLOR="1",
    TMPDIR=str(box / "tmp"),
    PATH=f"{home}/.local/bin:{box}/tools:/usr/bin:/bin:/usr/sbin:/sbin",
    XDG_CONFIG_HOME=str(box / "config"),
    XDG_RUNTIME_DIR=str(box / "run"),
    XDG_STATE_HOME=str(box / "state"),
    PI_CODING_AGENT_DIR=str(agent),
    PI_SKIP_VERSION_CHECK="1",
    PI_OFFLINE="1",
    CAFFEINE_WORKER_CONFIG=str(box / "workers.yaml"),
    CAFFEINE_WORKER_STATE=str(box / "jobs"),
    GIT_CONFIG_GLOBAL="/dev/null",
    GIT_CONFIG_NOSYSTEM="1",
)
tools = box / "tools"
tools.mkdir()
if orca:
    profile = box / "profile"
    profile.mkdir(mode=0o700)
    env.update(ORCA_USER_DATA_PATH=str(profile), ORCA_DISABLE_TELEMETRY="1", DO_NOT_TRACK="1")
    # Orca locates its bundled runtime relative to its launcher.
    env["PATH"] += ":" + str(Path(shutil.which("orca")).parent)
for name in (["pi", "node"] if orca else ["pi", "herdr", "node"]):
    (tools / name).symlink_to(shutil.which(name))
(tools / "caffeine").symlink_to(root / "scripts/caffeine")
seen = collections.Counter()
versions = {}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = body["messages"]
        active = {t["function"]["name"] for t in body["tools"]}
        text = [item for item in messages if item["role"] == "user"][-1]["content"]
        if not isinstance(text, str):
            text = "".join(t.get("text", "") for t in text)
        current = messages[-1]["role"]
        start = max(i for i, m in enumerate(messages) if m["role"] == "user")
        file = re.search(r"^Assignment file: (.+)$", text, re.M)
        if file:
            count = int(re.search(r"Assignment parts: (\d+)", text)[1])
            assert count >= 2
            parts = []
            for msg in messages[start:]:
                if msg.get("tool_call_id", "").startswith("call_assignment"):
                    content = msg["content"]
                    if not isinstance(content, str):
                        content = "".join(t.get("text", "") for t in content)
                    parts.append(content)
            if len(parts) < count:
                path = file[1][:-5] + str(len(parts)+1) + ".txt"
                return self.respond(
                    {"role": "assistant", "tool_calls": [{
                        "index": 0,
                        "id": "call_assignment" + str(len(parts)+1),
                        "type": "function",
                        "function": {"name": "read", "arguments": json.dumps({"path": path})},
                    }]},
                    "tool_calls",
                )
            text = "".join(parts)
            assert "Keep hello readable" in text and "Remote output" in text
            assert "語" * 18000 in text
            if messages[-1].get("tool_call_id", "").startswith("call_assignment"):
                current = "user"
        ready = re.search(r"READY [a-z0-9:-]+", text)
        success = re.search(r"STATUS: SUCCESS [A-Za-z0-9:-]+", text)
        decision = re.search(
            r"Review-assignment: .*?Reviewed-tree: [a-f0-9]+", text, re.S
        )
        if skill_loading:
            index = re.search(r"Worker skills\n(\[.*?\])\nSelect skills", text, re.S)
            if ready:
                assert not index
            else:
                assert index
                skills = json.loads(index[1])
                names = [s["name"] for s in skills]
                expected = ["greeting-style"]
                if decision:
                    expected.append("review-style")
                elif success and success[0].endswith(":plan"):
                    expected.append("planning-check")
                assert names == expected
                assert all(set(s) == {"name", "description", "version", "path"} for s in skills)
                for skill in skills:
                    assert versions.setdefault(skill["name"], skill["version"]) == skill["version"]
                    assert Path(skill["path"]).parent.name == skill["version"]
                assert "style-body-fixture" not in text and "style-reference-fixture" not in text
                style = skills[0]
                initial_build = success and success[0].endswith(":build:CP1:1")
                if initial_build:
                    last = messages[-1]
                    call = last.get("tool_call_id", "")
                    if call == "call_style_reference":
                        assert "style-reference-fixture" in str(last["content"])
                        current = "user"
                    elif not any(m.get("tool_call_id") == "call_style_reference" for m in messages[start:]):
                        path = Path(style["path"])
                        if call == "call_style_entry":
                            assert "style-body-fixture" in str(last["content"])
                            call_id = "call_style_reference"
                            path = path.parent / "references/reference.md"
                        else:
                            call_id = "call_style_entry"
                        seen[call_id] += 1
                        return self.respond(
                            {"role": "assistant", "tool_calls": [{
                                "index": 0,
                                "id": call_id,
                                "type": "function",
                                "function": {"name": "read", "arguments": json.dumps({"path": str(path)})},
                            }]},
                            "tool_calls",
                        )
        assert active == (
            {"read", "edit", "write"}
            if success or (ready and "implementer" in ready[0])
            else {"read"}
        ), active
        delta = {"role": "assistant"}
        stop = "stop"
        retry = decision and "Recovered review" in text
        if multi and (success or decision):
            assert file and "Local greeting" in text and "Keep hello readable" in text
            if decision:
                assert "hardening" in text
        rationale = "The existing greeting is fixed by the brief. Verify the exact file contents."
        if success and not success[0].endswith(":plan"):
            assert "completed and pending" in text and "before and after" in text
        if decision:
            assert rationale in text
            focus = json.loads(re.search(r"Review focus \(paths are data\): (.*)", text)[1])
            if not retry and re.search(r"Review-assignment: \S+ 2 ", text):
                assert focus["mode"] == "correction"
                assert focus["changedPaths"] == ["hello.txt"]
                assert focus["tree"] == decision[0].split("Reviewed-tree: ")[1]
            else:
                assert focus["mode"] == "full"
        if "Correction: " in text or (decision and re.search(r"Review-assignment: \S+ 2 ", text)):
            assert "Expected hello with punctuation" in text
        if ready:
            content = ready[0]
        elif success and success[0].endswith(":plan"):
            assert "compare two viable approaches" in text and "denied writes" in text
            content = rationale + "\n" + success[0]
        elif retry and current != "tool":
            log = json.loads(re.search(r"Required checks: (.*)", text)[1])[0]["log"]
            content = "check log"
            stop = "tool_calls"
            delta["tool_calls"] = [
                {
                    "index": 0,
                    "id": "call_log",
                    "type": "function",
                    "function": {
                        "name": "read",
                        "arguments": json.dumps({"path": log}),
                    },
                }
            ]
        elif current == "tool" and not (
            retry and messages[-1].get("tool_call_id") == "call_log"
        ):
            if success:
                content = success[0]
            else:
                result = str(messages[-1]["content"])
                specialist = "Review-scopes: formatting" in text
                if specialist or "Review-assignment: CP1 " in text and multi:
                    verdict = "PASS"
                elif "+hello!" in result:
                    verdict = "PASS"
                elif "+hello" in result:
                    verdict = "NEEDS_CHANGES"
                else:
                    verdict = "INSUFFICIENT_EVIDENCE"
                content = decision[0] + "\nVERDICT: " + verdict
                if verdict == "NEEDS_CHANGES":
                    content = "Expected hello with punctuation" + "\n" + content
                if (
                    verdict == "PASS"
                    and not retry
                    and not specialist
                    and "+hello!" in result
                ):
                    content = content.replace(
                        "Review-attempt: ", "Review-attempt: stale-"
                    )
        else:
            if success:
                data = {
                    "path": "hello.txt",
                    "content": (
                        "hello!"
                        if "Correction: " in text
                        else "hello?"
                        if ":build:CP2:" in text
                        else "hello"
                    )
                    + "\n",
                }
                name = "write"
            else:
                if retry:
                    assert "verified-greeting" in str(
                        messages[-1]["content"]
                    ), messages[-1]
                data = {"path": re.search(r"Diff: (.*)", text)[1]}
                name = "read"
            content = name + " " + str(data) + (" retry" if retry else "")
            if decision:
                content += re.search(r"Review-scopes: (.*)", text)[1]
            stop = "tool_calls"
            delta["tool_calls"] = [
                {
                    "index": 0,
                    "id": "call_" + secrets.token_hex(4),
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(data)},
                }
            ]
        seen[content] += 1
        if stop == "stop":
            delta["content"] = content
        self.respond(delta, stop)

    def respond(self, delta, stop):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for delta, stop in [(delta, None), ({}, stop)]:
            v = {
                "id": "chatcmpl-local",
                "model": "reply",
                "created": int(time.time()),
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, "delta": delta, "finish_reason": stop}],
            }
            self.wfile.write(("data: " + json.dumps(v) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


provider = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=provider.serve_forever, daemon=True).start()
(agent / "models.json").write_text(
    json.dumps(
        {
            "providers": {
                "localfixture": {
                    "baseUrl": f"http://127.0.0.1:{provider.server_port}/v1",
                    "api": "openai-completions",
                    "apiKey": "loopback-only",
                    "models": [
                        {
                            "id": "reply",
                            "name": "fixture",
                            "contextWindow": 65000,
                            "maxTokens": 512,
                        }
                    ],
                }
            }
        }
    )
)
(agent / "settings.json").write_text(
    json.dumps(
        dict(
            defaultProjectTrust="always",
            defaultProvider="localfixture",
            defaultModel="reply",
            lastChangelogVersion="1.7.0",
            quietStartup=True,
        )
    )
)


def run(*args, rc=(0,), raw=False):
    r = subprocess.run(
        args, cwd=repo, env=env, capture_output=True, text=True, timeout=75
    )
    if r.returncode not in rc:
        raise AssertionError((args, r.returncode, r.stdout[:380], r.stderr[:400]))
    return r.stdout if raw else json.loads(r.stdout)


def hd(*args):
    return run("herdr", "--session", session, *args)


def settings(enabled=True):
    if orca:
        (box / "workers.yaml").write_text(json.dumps({"schemaVersion": 1, "backends": {
            "orca": {"enabled": enabled, "dedicated": True, "userDataPath": str(profile),
                     "statusExtension": str(extension), "provider": "localfixture",
                     "model": "reply", "tools": ["read","write","edit","bash"], "startTimeoutMs": 30000}
        }}))
        return
    (box / "workers.yaml").write_text(f"""schemaVersion: 1
defaultBackend: paseo
backends:

  herdr: {{enabled: {str(enabled).lower()}, session: "{session}", provider: localfixture, model: reply, tools: [read,write,edit,bash], startTimeoutMs: 13000}}
""")


def server(log, *args):
    with (box / log).open("w") as f:
        return subprocess.Popen(args, cwd=repo, env=env, stdout=f, stderr=f)


def wait_for(call):
    for _ in range(48):
        try:
            return call()
        except (AssertionError, KeyError, ValueError):
            time.sleep(0.25)
    raise RuntimeError("sandbox startup timeout")


hr = None
try:
    print("Fixture", box, flush=True)
    run("git", "init", "--quiet", "-b", "main", raw=True)
    if multi:
        factory = repo / ".caffeine"
        factory.mkdir()
        shutil.copyfile(
            Path(__file__).with_name("qa-factory.yaml"), factory / "factory.yaml"
        )
        for role in ["coordinator-long", "build", "review", "plan"]:
            path = factory / "workers" / role
            path.mkdir(parents=True)
            (path / "worker.md").write_text(
                "---\n"
                + ("workerRole: foreman\n" if role == "coordinator-long" else "")
                + ("x-caffeine: {skills: [review-style]}\n" if skill_loading and role == "review" else "")
                + ("x-caffeine: {skills: [planning-check]}\n" if skill_loading and role == "plan" else "")
                + "---\n"
            )
        if skill_loading:
            spec = factory / "factory.yaml"
            spec.write_text(spec.read_text().replace("  requiredChecks:", "  skills: [greeting-style]\n  requiredChecks:"))
            skill = factory / "skills/greeting-style"
            (skill / "references").mkdir(parents=True)
            (skill / "SKILL.md").write_text(
                "---\nname: greeting-style\ndescription: Use when writing greeting text.\n---\n"
                "style-body-fixture. Read references/reference.md for the greeting wording.\n"
            )
            (skill / "references/reference.md").write_text("style-reference-fixture\n")
            review = factory / "workers/review/skills/review-style"
            review.mkdir(parents=True)
            (review / "SKILL.md").write_text(
                "---\nname: review-style\ndescription: Use when reviewing punctuation.\n---\nReview fixture.\n"
            )
        run("git", "add", ".caffeine", raw=True)
    run(
        "git",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "--allow-empty",
        "-qm",
        "fixture",
        raw=True,
    )
    print(
        "Versions",
        *[run(t, "--version", raw=True).strip() for t in [backend, "pi", "node"]],
    )
    if orca:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = str(sock.getsockname()[1])
        hr = server("orca.log","orca","serve","--bind","127.0.0.1","--port",port,
                    "--refuse-public","--no-pairing","--project-root",str(repo),"--json")
        def reachable():
            assert run("orca","status","--json")["result"]["runtime"]["reachable"]
        wait_for(reachable)
        run("orca","repo","add","--path",str(repo),"--json")
        panes = ["build", "review", "formatting"]
    else:
        run("herdr", "integration", "install", "pi", raw=True)
        hr = server("herdr.log", "herdr", "--session", session, "server")
        wait_for(lambda: hd("agent", "list"))
        panes = [
            hd("workspace", "create", "--cwd", repo, "--label", label)["result"][
                "root_pane"
            ]["pane_id"]
            for label in (
                ["build", "review", "formatting"] if multi else ["build", "review"]
            )
        ]
    print("Panes", panes)
    settings()
    task = box / "task.json"
    request = dict(runtime=backend, requiredChecks=["greeting"])
    if multi:
        request["workflowPolicy"] = {
            "acceptance": {
                "supported": ["Local greeting", "語" * 18000],
                "invariants": ["Keep hello readable"],
                "excluded": ["Remote output"],
            },
            "recovery": {"maxReviewRounds": 2},
        }
    task.write_text(json.dumps(request))
    checks = box / "checks.json"
    checks.write_text(
        json.dumps(
            {
                "greeting": [
                    "node",
                    "-e",
                    "if (!require('fs').readFileSync('hello.txt','utf8').startsWith('hello')) process.exit(1); console.log('verified-greeting')",
                ]
            }
        )
    )
    brief = box / "brief"
    brief.write_text("Create hello.txt with hello and an exclamation point.")
    evidence = box / "evidence"

    def delivery(cmd, *args, rc=0):
        result = run(
            "caffeine",
            *(["blueprint", "run", "delivery"] if cmd=="start" else ["delivery", cmd]),
            "--run",
            evidence,
            "--json",
            "--wait-ms",
            "60000",
            *args,
            rc=(rc,),
        )
        print(cmd, result.get("phase"), result.get("verdict", result.get("error", "")))
        return result

    args = [
        "--repo",
        repo,
        "--task",
        task,
        "--checks",
        checks,
        "--brief",
        brief,
        "--implementer-pane",
        panes[0],
        "--reviewer-pane",
        panes[1],
    ]
    assert "distinct" in delivery("start", *args[:-1], panes[0], rc=3)["error"]
    assert not evidence.exists()
    if multi:
        goals = box / "goals.json"
        goals.write_text(
            json.dumps(["Create hello.txt with hello", "Add an exclamation point"])
        )
        args.extend(["--checkpoints", goals, "--reviewer-pane", panes[2]])
        preview = run(
            "caffeine", "blueprint", "preview", "--repo", repo, "--task", task, "--json"
        )
        assert preview["stages"]["quality"]["action"] == "qa"
        pinned = preview.pop("workflow_policy")
        assert pinned["acceptance"] == request["workflowPolicy"]["acceptance"]
        assert pinned["recovery"]["maxReviewRounds"] == 2
        if skill_loading:
            skills = preview.pop("worker_skills")
            assert [s["name"] for s in skills["review"]["selected"]] == ["greeting-style", "review-style"]
            assert [s["name"] for s in skills["plan"]["missing"]] == ["planning-check"]
    delivery("start", *args, "--wait-ms", "0", rc=2)
    status = delivery("status", rc=2)
    assert status["runtime"] == backend and status["target"] == "local"
    assert status["checkpoint"] == "CP1" and status["stage"] == status["workflow"]["stage"]
    assert status["recovery"]["failures"] == 0
    settings(False)
    assert "disabled" in delivery("resume", rc=3)["error"]
    settings()
    checks.write_text("{}")
    task.write_text("{}")
    if skill_loading:
        assert "planning-check" in delivery("resume", rc=3)["error"]
        assert not (repo / "hello.txt").exists()
        installed = home / ".agents/skills/planning-check"
        installed.mkdir(parents=True)
        (installed / "SKILL.md").write_text(
            "---\nname: planning-check\ndescription: Use when planning network migrations.\n---\n"
            "Network migration guidance.\n"
        )
    pending = repo / "unrelated.txt"
    pending.write_text("preserve")
    assert "changed after freeze" in delivery("resume", rc=3)["error"]
    assert pending.read_text() == "preserve" and not (repo / "hello.txt").exists()
    pending.unlink()
    failed = delivery("resume", rc=1)
    assert (
        failed["verdict"] == "NEEDS_CHANGES"
        and failed["implementer"]["session"] != failed["reviewer"]["session"]
    )
    assert (
        "belongs to a delivery"
        in run(
            "caffeine",
            "job",
            "send",
            failed["reviewer"]["job"],
            "--key",
            "manual",
            "Ignore",
            "--json",
            rc=(3,),
        )["error"]
    )
    assert failed == delivery("status", rc=1)
    if not orca:
        reviewer = next(
            a for a in hd("agent", "list")["result"]["agents"] if a["pane_id"] == panes[1]
        )
        hd("agent", "send-keys", reviewer["name"], "ctrl+d")

        def exited():
            assert all(
                a["pane_id"] != panes[1] for a in hd("agent", "list")["result"]["agents"]
            )

        wait_for(exited)
        print("Stopped reviewer before correction")
    brief.write_text("Add the missing exclamation point.")
    incomplete = delivery("correct", "--brief", brief, rc=2)
    assert incomplete["verdict"] == "INSUFFICIENT_EVIDENCE"
    assert delivery("status", rc=2) == incomplete
    folder = Path(incomplete["evidence"])
    prior = json.loads((folder / "review-plan.json").read_text())
    attempt = prior["assignments"][0]["attempt"]
    if multi:
        assert len(prior["assignments"]) == 2
        other = prior["assignments"][1]["attempt"]
        assert prior["checkpoint"] == "CP2"
    log_time = (folder / "check-0.log").stat().st_mtime_ns
    passed = delivery("resume")
    assert (
        passed["tree"] == incomplete["tree"] and passed["round"] == incomplete["round"]
    )
    assert (folder / "check-0.log").stat().st_mtime_ns == log_time
    assert (
        json.loads((folder / "review-plan.json").read_text())["assignments"][0][
            "attempt"
        ]
        != attempt
    )
    assert json.loads((folder / (attempt + ".json")).read_text())["plan"] == prior
    assert (
        passed["verdict"] == "PASS"
        and passed["round"] == 2
        and passed["tree"] != failed["tree"]
    )
    assert passed["stage"] == "end" and passed["checks"] == []
    assert passed["checkpoint"] == ("CP2" if multi else "CP1")
    if skill_loading:
        assert seen["call_style_entry"] == seen["call_style_reference"] == 1
    assert all(passed[k] == failed[k] for k in ["implementer", "reviewer"])
    assert run("git", "status", "--porcelain", raw=True).strip() == "?? hello.txt"
    assert run("git", "rev-parse", "HEAD", raw=True).strip() == passed["baseline"]
    assert (
        "passed"
        in run("caffeine", "board", "--run", evidence, "--snapshot", raw=True).lower()
    )
    if multi:
        flow = json.loads((evidence / "workflow.json").read_text())
        assert flow["stage"] == "end" and flow["blueprint"] == preview
        assert flow["policy"]["acceptance"] == pinned["acceptance"]
        assert flow["policy"]["recovery"]["maxReviewRounds"] == 2
        assert sum(e["stage"] == "quality" for e in flow["history"]) == 3
        assert (
            json.loads((folder / "review-plan.json").read_text())["assignments"][1][
                "attempt"
            ]
            == other
        )
        assert "Greeting QA" in run(
            "caffeine",
            "board",
            "--run",
            evidence,
            "--view",
            "blueprint",
            "--snapshot",
            raw=True,
        )
        assert len(passed["reviewers"]) == 2
        print(
            "PASS custom QA, two checkpoints, parallel reviewers and independent evidence recovery"
        )
    before = seen.copy()
    assert (
        delivery("resume") == passed
        and before == seen
        and len(seen) == (25 if multi else 14) + (2 if skill_loading else 0)
        and all(x == 1 for x in seen.values())
    ), seen
    (repo / "hello.txt").write_text("stale")
    assert "changed after freeze" in delivery("status", rc=3)["error"]
    summary = run("caffeine", "performance", "report", "--json")
    runs = [x for x in summary["summary"] if x["category"] == "run"]
    assert (
        len(runs) == 1 and runs[0]["count"] == 1 and runs[0]["model"] == "reply"
    ), summary
    assert (
        runs[0]["retries"]["mean"] == 1 and runs[0]["firstPass"]["mean"] == 0
    ), summary
    assert "reply" in run(
        "caffeine",
        "board",
        "--view",
        "performance",
        "--source",
        "delivery",
        "--snapshot",
        raw=True,
    )
    print("PASS one measured delivery after recovery, replay and stale status")
    print("PASS separate sessions, real tools, correction, board, replay, tree drift")
finally:
    if hr and orca:
        # This checkout and profile are disposable, never address a user's own daemon.
        with contextlib.suppress(Exception):
            listing = run("orca","terminal","list","--worktree",f"path:{repo}","--json")
            for row in listing["result"]["terminals"]:
                if row["worktreePath"] == str(repo):
                    run("orca","terminal","close","--terminal",row["handle"],"--json")
        if hr.poll() is None:
            hr.send_signal(signal.SIGINT)
            hr.wait(timeout=15)
        for file in (profile/"daemon").glob("*.pid"):
            pid = json.loads(file.read_text()).get("pid")
            if isinstance(pid,int) and pid>1:
                cmd = subprocess.run(["ps","-ww","-o","command=","-p",str(pid)],capture_output=True,text=True)
                if str(profile) in cmd.stdout:
                    with contextlib.suppress(ProcessLookupError):
                        os.kill(pid,signal.SIGTERM)
    elif hr:
        try:
            run("herdr", "--session", session, "server", "stop", raw=True)
            hr.wait(8)
        except Exception:
            if hr.poll() is None:
                hr.terminate()
                hr.wait(8)
    provider.shutdown()
    if skill_loading:
        for path, _, _ in os.walk(box / "evidence/worker-skills/snapshots"):
            Path(path).chmod(0o700)
    shutil.rmtree(box)
