import { appendFileSync } from "node:fs";
const args = process.argv.slice(2), mode = process.env.FAKE_SCORE_MODE;
const write = () => { appendFileSync(process.env.FAKE_SCORE_LOG!, "WRITE\n"); process.exit(1); };
if (args.some(x => /\bmutation\b/i.test(x))) write();
if ((args[0] === "pr" || args[0] === "repo") && args[1] !== "view") write();
if (!["pr", "repo", "api"].includes(args[0] ?? "")) write();
if (args[0] === "api" && args[1] !== "graphql") {
  for (let i = 2; i < args.length; i++) {
    if (["--method", "-X"].includes(args[i]!) && args[++i] !== "GET") write();
    if (["--input", "-f", "-F", "--raw-field", "--field"].includes(args[i]!)) write();
  }
} else if (args[0] === "api" && args[1] === "graphql") {
  const field = args.find(x => x.startsWith("query="));
  if (!field || !/^query\b/.test(field.slice(6).trimStart())) write();
}
appendFileSync(process.env.FAKE_SCORE_LOG!, `READ ${args.join(" ")}\n`);
if (args[0] === "repo") {
  if (mode === "repo-fail") { console.error("signed out\nplease authenticate"); process.exit(1); }
  if (mode === "repo-offline") { console.error("network unavailable"); process.exit(1); }
  console.log(mode === "repo-invalid" ? "invalid-repo-name" : "demo/repo");
}
else if (args[0] === "pr" && args[1] === "view") {
  if (args[2] === "404") { console.error("HTTP 404"); process.exit(1); }
  const sameRepo = { number: 8, repository: { name: "repo", owner: { login: "demo" } } };
  const otherRepo = { number: 99, repository: { name: "elsewhere", owner: { login: "demo" } } };
  const issues = mode === "no-brief" || mode === "body-code" ? [] : mode === "cross-repo" ? [otherRepo, sameRepo] : mode === "multiple" ? [{ ...sameRepo, number: 9 }, otherRepo, { ...sameRepo, number: 3 }, sameRepo] : [sameRepo];
  console.log(JSON.stringify({ headRefOid: "a".repeat(40), state: "MERGED", closingIssuesReferences: issues }));
} else if (args[0] === "api") {
  const endpoint = args[1]!;
  if (endpoint.includes("pulls/404")) { console.error("HTTP 404"); process.exit(1); }
  if (endpoint.includes("pulls/")) {
    if (args.includes("-H") && mode === "diff-refused") { console.error("HTTP 406"); process.exit(1); }
    if (args.includes("-H")) console.log((mode === "judge-fail-first" || mode?.startsWith("unknown-model-second")) ? `diff PR${endpoint.split("/").at(-1)}` : "diff contents");
    else process.exit(1);
  } else if (endpoint.includes("comments")) console.log("[]");
  else if (/issues\/(?:3|8|9)$/.test(endpoint)) console.log(JSON.stringify({ title: "A task", body: "Make a change" }));
  else if (endpoint === "graphql") console.log('{}');
  else process.exit(1);
} else process.exit(1);
