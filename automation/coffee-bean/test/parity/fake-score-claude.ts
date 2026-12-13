import { appendFileSync, readFileSync, readdirSync } from "node:fs";
const args = process.argv.slice(2);
if (!args.includes("-p") || args[args.indexOf("--tools") + 1] !== "" || args[args.indexOf("--setting-sources") + 1] !== "" || !args.includes("--no-session-persistence") || !args.includes("--disable-slash-commands") || !args.includes("--strict-mcp-config") || args[args.indexOf("--output-format") + 1] !== "json" || readdirSync(process.cwd()).length) { console.error("unexpected judge isolation settings"); process.exit(1); }
const prompt = readFileSync(0, "utf8");
appendFileSync(process.env.FAKE_SCORE_LOG!, `JUDGE ${prompt.length}\n`);
if ((process.env.FAKE_SCORE_MODE === "judge-fail" || (process.env.FAKE_SCORE_MODE === "judge-fail-first" && prompt.includes("diff PR17")))) { console.error("judge unavailable"); process.exit(1); }
if (process.env.FAKE_SCORE_MODE === "unknown-model") { console.log(JSON.stringify({ is_error: true, result: "unknown model" })); process.exit(0); }
if (process.env.FAKE_SCORE_MODE === "bad-json") { console.log("not JSON"); process.exit(0); }
if (process.env.FAKE_SCORE_MODE === "invalid-label") { console.log(JSON.stringify({ result: "LABEL: unknown\nREASON: wrong", usage: {} })); process.exit(0); }
console.log(JSON.stringify({ result: process.env.FAKE_SCORE_MODE === "partial" ? "LABEL: partial\nREASON: Incomplete." : "LABEL: compliant\nREASON: Complete.", usage: { input_tokens: 4, output_tokens: 2 } }));
