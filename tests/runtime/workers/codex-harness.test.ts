import { test, expect } from "bun:test";
import { codexHarness } from "@caffeine/runtimes/codex-harness";
import type { PiProfile } from "@caffeine/core/jobs/runtime";
import type { SavedJob } from "@caffeine/core/jobs/store";

test("Codex resume pins thread, route and read-only sandbox using resume's config flag", () => {
  const profile: PiProfile = {
    backend:"herdr", enabled:true, session:"fixture", configRoot:"/fixture",provider:"codex", model:"codex-fixture",
    tools:[],startTimeoutMs:5000,harness:"codex",effort:"low",fast:false,delivery:{id:"test",run:"/run",role:"reviewer"},
  };
  const job = {} as SavedJob;
  const retry = codexHarness.command(profile,job,"saved-id","review",false);
  expect(retry.slice(0,3)).toEqual(["codex","exec","resume"]);
  expect(retry.slice(-3)).toEqual(["saved-id","--","review"]);
  expect(retry).toContain('sandbox_mode="read-only"');
  expect(retry).toContain('approval_policy="never"');
  expect(retry).not.toContain("--sandbox");
});
