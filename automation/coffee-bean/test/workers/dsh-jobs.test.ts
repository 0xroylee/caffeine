import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const bean = join(import.meta.dirname, "../../../../scripts/bean");
const deepseek = { provider: "deepseek-official", model: "deepseek-flash", thinking: "high" };
const glm = { provider: "zai", model: "glm-5.4" };

function fixture(
  backend: "paseo" | "orca",
  route: { provider: string; model: string; thinking?: string },
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bean-dsh-")));
  const repo = join(home, "repo");
  const profile = join(home, "profile");
  const config = join(home, "workers.yaml");
  const effects = join(repo, "effects");
  mkdirSync(repo);
  mkdirSync(profile);
  const host = join(home, backend);
  copyFileSync(join(import.meta.dirname, "../fixtures/dsh-host.mjs"), host);
  chmodSync(host, 0o700);
  writeFileSync(join(repo, "brief"), "First assignment");
  const configure = (model: string) =>
    writeFileSync(
      config,
      JSON.stringify({
        schemaVersion: 1,
        defaultBackend: backend,
        backends: {
          [backend]: {
            enabled: true,
            harness: "dsh",
            ...route,
            model,
            ...(backend === "orca" ? { userDataPath: profile, dedicated: true } : {}),
          },
        },
      }),
    );
  configure(route.model);
  function run(fault: string, ...args: string[]) {
    const result = spawnSync(bean, ["job", ...args, "--json"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        PATH: home + ":" + process.env.PATH,
        HOME: home,
        COFFEE_WORKER_CONFIG: config,
        COFFEE_WORKER_STATE: join(home, "state"),
        ORCA_USER_DATA_PATH: profile,
        FAULT: fault,
        EXPECTED_MODEL: JSON.stringify([route.provider, route.model]),
        EXPECTED_EFFORT: route.thinking,
      },
    });
    if (!result.stdout) throw new Error(result.stderr);
    return { code: result.status, ...JSON.parse(result.stdout) };
  }
  return {
    run,
    configure,
    start: (fault = "") => run(fault, "start", "--key", "one", "--brief", "brief"),
    effects: () => (existsSync(effects) ? readFileSync(effects, "utf8").trim().split("\n") : []),
    change: (path: string) => {
      const db = new DatabaseSync(join(profile, "agent-session-domain.db"));
      db.prepare("UPDATE agent_session_records SET record_json=json_set(record_json,?,?)").run(
        path,
        "replaced",
      );
      db.close();
    },
    close: () => rmSync(home, { recursive: true, force: true }),
  };
}

for (const host of ["paseo", "orca"] as const) {
  for (const route of [deepseek, glm]) {
    test(`controlled ${host} DSH ${route.provider} retains a session, route and receipts across CLI runs`, () => {
      const f = fixture(host, route);
      try {
        const first = f.start("lost-launch");
        expect(first).toMatchObject({
          code: 0,
          owner: host,
          route: { harness: "dsh", ...route },
          operation: { state: "completed" },
        });
        f.configure("changed");
        expect(f.start().id).toBe(first.id);
        expect(f.run("", "list").jobs[0].route).toEqual(first.route);
        expect(f.run("", "resume", first.id).target).toBe(first.target);
        const send = (fault: string) => f.run(fault, "send", first.id, "--key", "two", "Follow up");
        const second = send("lost-send");
        expect(second).toMatchObject({
          code: 0,
          target: first.target,
          operation: { seq: 2, state: "completed" },
        });
        expect(send("").operation).toEqual(second.operation);
        expect(f.run("", "status", first.id).operation).toEqual(second.operation);
        expect(f.effects()).toEqual(["launch", "send", "send"]);
      } finally {
        f.close();
      }
    }, 20000);
  }
  test(`controlled ${host} DSH refuses mismatched routes before assignment`, () => {
    const f = fixture(host, deepseek);
    try {
      const view = f.start("wrong");
      expect(view.code).toBe(3);
      expect(view.error).toContain("model or effort");
      expect(f.effects()).toEqual(["launch"]);
    } finally {
      f.close();
    }
  });
  test(`controlled ${host} DSH resume claims a delayed first assignment once`, () => {
    const f = fixture(host, deepseek);
    try {
      const first = f.start("busy");
      expect(first.operation.state).toBe("ready");
      expect(f.run("", "status", first.id).operation.state).toBe("ready");
      expect(f.effects()).toEqual(["launch"]);
      expect(f.run("", "resume", first.id).operation.state).toBe("completed");
      expect(f.run("", "resume", first.id).operation.state).toBe("completed");
      expect(f.effects()).toEqual(["launch", "send"]);
    } finally {
      f.close();
    }
  }, 10000);
  test(`controlled ${host} DSH cannot resend an unresolved request or continue an ambiguous session`, () => {
    const f = fixture(host, glm);
    try {
      const first = f.start();
      expect(first.code).toBe(0);
      const send = (fault: string) => f.run(fault, "send", first.id, "--key", "next", "test");
      const blocked = send("duplicate");
      expect(blocked.code).toBe(3);
      expect(blocked.error).toStartWith(
        host === "paseo" ? "The original Paseo" : "Missing or ambiguous Orca",
      );
      expect(send("unknown").operation.state).toBe("submitting");
      expect(send("").operation.state).toBe("submitting");
      expect(f.run("", "resume", first.id).code).toBe(2);
      expect(f.effects()).toEqual(["launch", "send", "send"]);
    } finally {
      f.close();
    }
  }, 15000);
}
test("DSH preflight rejects unavailable hosts, missing models and unlisted efforts", () => {
  for (const host of ["paseo", "orca"] as const)
    for (const fault of ["plugin", "catalog", "effort"]) {
      const f = fixture(host, { ...deepseek, thinking: "unsupported" });
      try {
        expect(f.start(fault)).toMatchObject({ status: "refused", code: 3 });
        expect(f.effects()).toEqual([]);
      } finally {
        f.close();
      }
    }
});
test("Orca DSH refuses terminal fallback, shared-turn completion and replaced native identity", () => {
  for (const fault of ["terminal", "shared", ""]) {
    const f = fixture("orca", deepseek);
    try {
      const first = f.start(fault);
      if (fault === "terminal") {
        expect(first.code).toBe(3);
        expect(f.effects()).toEqual(["launch"]);
      } else if (fault === "shared") {
        expect(first.operation.state).toBe("accepted");
      } else {
        expect(first.operation.input).toBe("r4");
        f.change("$.providerHandleChain[0].handle.nativeId");
        expect(f.run("", "send", first.id, "--key", "next", "more").code).toBe(3);
        expect(f.effects()).toEqual(["launch", "send"]);
      }
    } finally {
      f.close();
    }
  }
}, 15000);
