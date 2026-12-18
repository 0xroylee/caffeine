const args = process.argv.slice(2);
const command = args.join(" ");
let result: unknown;
if (command === "repo view --json nameWithOwner -q .nameWithOwner") result = "demo/repo";
else if (command === "pr view 12 --json closingIssuesReferences,mergeCommit,state,title") result = { title: "Fix things", state: "MERGED", mergeCommit: { oid: "b".repeat(40) }, closingIssuesReferences: [{ number: 42, repository: { nameWithOwner: "demo/repo" } }] };
else if (command === `api repos/demo/repo/commits/${"b".repeat(40)}`) result = { parents: [{ sha: "a".repeat(40) }] };
else if (command === "api repos/demo/repo/issues/42") result = { title: "Task", body: "Goal: fix it\n\n## Acceptance\n- It works" };
else if (command === "api repos/demo/repo/issues/42/comments?per_page=100&page=1") result = [];
else { console.error(`unexpected GitHub command: ${command}`); process.exit(1); }
console.log(typeof result === "string" ? result : JSON.stringify(result));
