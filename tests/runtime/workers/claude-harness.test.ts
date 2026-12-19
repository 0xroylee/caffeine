import { test, expect } from "bun:test";
import { claudeHarness } from "@caffeine/runtimes/claude-harness";
import type { PiProfile } from "@caffeine/core/jobs/runtime";
import type { SavedJob } from "@caffeine/core/jobs/store";

test("Claude print turns pin the session and restrict reviewer tools", () => {
  const profile: PiProfile = {
    backend:"herdr", enabled:true, session:"fixture", configRoot:"/fixture",provider:"claude", model:"claude-fixture",
    tools:[],startTimeoutMs:5000,harness:"claude",effort:"low",fast:false,delivery:{id:"test",run:"/run",role:"reviewer"},
  };
  const job = { id: "j-12345678123412341234123456789012" } as SavedJob;
  const preflight = claudeHarness.command(profile,job,null,"READY token",true);
  expect(preflight.slice(-2)).toEqual(["--","READY token"]);
  expect(preflight[preflight.indexOf("--tools")+1]).toBe("");
  const retry=claudeHarness.command(profile,job,"saved-id","review",false);
  expect(retry.slice(2,4)).toEqual(["--resume","saved-id"]);
  expect(retry[retry.indexOf("--tools")+1]).toBe("Read,Glob,Grep");
  expect(retry).toContain("--strict-mcp-config");
});
