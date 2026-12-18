export interface Scenario {
  id: string;
  entry: string;
  args: string[];
  setup?: "gate" | "repo" | "lark" | "publish" | "dispatch" | "resources" | "scope-checkout";
  env?: Record<string, string>;
}

const lark = "runtime/lark/cli.mjs";
const scope = "skills/intake-task/scripts/skill-scope.mjs";
const gate = "skills/intake-task/scripts/open-reviewed-pr.mjs";
const dispatch = "skills/intake-task/scripts/dispatch-once.mjs";
const config = "skills/intake-task/scripts/repo-config.mjs";
const tree = "b".repeat(40);

export const scenarios: Scenario[] = [
  { id: "lark-no-args", entry: lark, args: [] },
  { id: "lark-unknown", entry: lark, args: ["unknown"] },
  ...["listen", "list", "reply", "status", "deliver", "reconcile"].map(command => ({
    id: `lark-${command}-wrong-args`,
    entry: lark,
    args: command === "reply" ? [command] : [command, "extra", "extra", "extra", "extra"],
  })),
  { id: "lark-reply-null", entry: lark, setup: "lark", args: ["reply", "ROOT", "EVENT", "text"] },
  { id: "lark-missing-settings", entry: lark, args: ["list"] },
  { id: "repo-usage", entry: config, args: [] },
  { id: "repo-config-missing-git", entry: config, setup: "repo", args: [] },
  ...["silent-failure", "stderr-failure", "bad-object"].map(kind => ({
    id: `repo-config-${kind}`, entry: config, setup: "repo" as const, args: [],
  })),
  ...["stdout-enobufs", "stderr-enobufs", "stderr-no-newline-failure", "signal-failure"]
    .map(kind => ({ id: `repo-config-${kind}`, entry: config, setup: "repo" as const, args: [] })),
  ...["defaults", "legacy-config", "unknown-field", "bad-enum", "non-regular", "parent-file", "merge",
    "pin", "repin", "conflict", "inside", "bad-base"].map(kind => ({
    id: `repo-${kind}`,
    entry: config,
    setup: "repo" as const,
    args: [],
  })),
  ...["list", "status", "deliver-unconfigured", "reconcile-unconfigured"].map(kind => ({
    id: `lark-${kind}`,
    entry: lark,
    setup: "lark" as const,
    args: kind === "list" ? ["list"] : kind === "status" ? ["status", "ROOT"] :
      kind === "deliver-unconfigured" ? ["deliver", "ROOT"] : ["reconcile"],
  })),
  ...["pass", "review-fail", "check-fail", "tree-mismatch", "missing", "unreadable"].map(kind => ({
    id: `gate-${kind}`,
    entry: gate,
    setup: "gate" as const,
    args: ["--check-only", "--tree", tree, "--review", "review.md", "--required-checks", "required.json", "--receipts", "receipts.json"],
  })),
  ...["existing", "create", "head-mismatch", "tree-mismatch", "closed", "pending", "fork"].map(kind => ({
    id: `publish-${kind}`,
    entry: gate,
    setup: "publish" as const,
    args: [],
  })),
  ...["missing-gh", "enobufs"].map(kind => ({
    id: `publish-${kind}`, entry: gate, setup: "publish" as const, args: [],
  })),
  ...["silent-failure", "stderr-failure", "stderr-no-newline-failure", "stderr-enobufs",
    "signal-failure", "timeout"].map(kind => ({
    id: `publish-${kind}`, entry: gate, setup: "publish" as const, args: [],
  })),
  ...["enobufs-stdout", "enobufs-stderr", "missing-binary", "timeout"].map(kind => ({
    id: `dispatch-${kind}`, entry: dispatch, setup: "dispatch" as const, args: [],
  })),
  ...["signal-failure", "stderr-no-newline-failure"].map(kind => ({
    id: `dispatch-${kind}`, entry: dispatch, setup: "dispatch" as const, args: [],
  })),
  ...["owner", "send", "lost-send", "pending", "recovery", "cached", "concurrent", "silent-failure", "stderr-failure"].map(kind => ({
    id: `dispatch-${kind}`,
    entry: dispatch,
    setup: "dispatch" as const,
    args: [],
  })),
  { id: "scope-catalog", entry: scope, args: ["--catalog"] },
  { id: "scope-intake", entry: scope, args: ["intake"] },
  { id: "scope-builder", entry: scope, args: ["builder"] },
  { id: "scope-need", entry: scope, args: ["reviewer", "--need", "capture-screenshot"] },
  { id: "scope-loaded", entry: scope, args: ["builder", "--need", "author-skill", "--loaded", "author-skill"] },
  { id: "scope-from-missing", entry: scope, args: ["intake", "--from", "/missing-skill-root"] },
  { id: "scope-unknown-role", entry: scope, args: ["unknown"] },
  { id: "scope-unknown-need", entry: scope, args: ["reviewer", "--need", "unknown"] },
  { id: "scope-checkout-error", entry: scope, args: ["planner", "--need", "pstack-prototype", "--checkout", "pstack=/missing-checkout"] },
  ...["success", "failure"].map(kind => ({
    id: `scope-checkout-stderr-${kind}`,
    entry: scope,
    setup: "scope-checkout" as const,
    args: [],
  })),
  ...["missing-git", "nonzero"].map(kind => ({
    id: `scope-checkout-${kind}`, entry: scope, setup: "scope-checkout" as const, args: [],
  })),
  ...["stdout-enobufs", "stderr-enobufs", "stderr-no-newline-failure", "signal-failure"]
    .map(kind => ({
      id: `scope-checkout-${kind}`, entry: scope, setup: "scope-checkout" as const, args: [],
    })),
  ...["copy", "symlink"].flatMap(kind => [
    { id: `resources-${kind}-catalog`, entry: scope, setup: "resources" as const, args: ["--catalog"] },
    { id: `resources-${kind}-role`, entry: scope, setup: "resources" as const, args: ["builder"] },
    { id: `resources-${kind}-schema`, entry: config, setup: "resources" as const, args: [] },
  ]),
  { id: "dispatch-invalid-length", entry: dispatch, args: ["--repo", "fixture/product", "--issue", "17", "--revision", "v1", "--route", "implementation-to-pr", "--workspace", "fixture", "--state", "state", "--run-length", "typo"] },
];
