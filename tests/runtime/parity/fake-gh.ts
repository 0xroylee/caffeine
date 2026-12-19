import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const mode = process.env.FAKE_GH_MODE;
const dir = process.env.FAKE_GH_DIR!;
const endpoint = process.argv[3] ?? "";
const fork = mode === "fork";
const headRepo = fork ? "dev/product-fork" : "demo/product";
const sha = "a".repeat(40);
const tree = "b".repeat(40);
const pull = {
  state: mode === "closed" ? "closed" : "open",
  html_url: "https://github.com/demo/product/pull/17",
  base: { ref: "trunk", repo: { full_name: "demo/product" } },
  head: { ref: "delivery/17", sha, repo: { full_name: headRepo } },
};
if (endpoint.endsWith("/protection")) {
  console.log(JSON.stringify({ lock_branch: { enabled: true } }));
} else if (endpoint.includes("/branches/")) {
  console.log(JSON.stringify({ protected: true, commit: {
    sha: mode === "head-mismatch" ? "c".repeat(40) : sha,
    commit: { tree: { sha: mode === "tree-mismatch" ? "d".repeat(40) : tree } },
  } }));
} else if (endpoint.includes("?")) {
  const visible = mode === "existing" || mode === "closed" || existsSync(join(dir, "created"));
  console.log(JSON.stringify(visible ? [pull] : []));
} else if (process.argv.includes("POST")) {
  const payload = JSON.parse(readFileSync(0, "utf8")) as Record<string, string>;
  if (payload.base !== "trunk" || payload.head !== (fork ? "dev:delivery/17" : "delivery/17") ||
      (fork && payload.head_repo !== "product-fork")) process.exit(1);
  if (mode === "pending") process.exit(1);
  writeFileSync(join(dir, "created"), "yes");
  console.log(JSON.stringify(pull));
} else process.exit(1);
