import { appendFileSync, readFileSync, readdirSync } from "node:fs";
const args = process.argv.slice(2);
if (!args.includes("-p") || args[args.indexOf("--tools") + 1] !== "" || args[args.indexOf("--setting-sources") + 1] !== "" || !args.includes("--no-session-persistence") || !args.includes("--disable-slash-commands") || !args.includes("--strict-mcp-config") || args[args.indexOf("--output-format") + 1] !== "json" || readdirSync(process.cwd()).length) { console.error("unexpected judge isolation settings"); process.exit(1); }
const prompt = readFileSync(0, "utf8");
appendFileSync(process.env.FAKE_SCORE_LOG!, `JUDGE ${prompt.length}\n`);
if ((process.env.FAKE_SCORE_MODE === "judge-fail" || (process.env.FAKE_SCORE_MODE === "judge-fail-first" && prompt.includes("diff PR17")))) { console.error("judge unavailable"); process.exit(1); }
const mode = process.env.FAKE_SCORE_MODE ?? "";
const rejected = mode === "unknown-model" || mode === "unknown-model-json" || mode === "unknown-model-marker" || (mode.startsWith("unknown-model-second") && prompt.includes("diff PR18"));
if (rejected) {
  const model = args[args.indexOf("--model") + 1];
  if (mode !== "unknown-model-json" && mode !== "unknown-model-second-json") console.error(`[claude-code:unrecognized_model] ${JSON.stringify({ model, query_source: "sdk" })}`);
  console.log(JSON.stringify(mode === "unknown-model-marker" ? { is_error: true, result: "rejected" } : { is_error: true, api_error_status: 404, result: `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.` }));
  process.exit(1);
}
const otherErrors: Record<string, [number, string]> = { "judge-rate-limit": [429, "model rate limited"], "judge-server-error": [503, "model service unavailable"], "judge-signed-out": [401, "signed out"], "judge-timeout": [408, "judge timeout"], "judge-other-404": [404, "resource not found"] };
if (otherErrors[mode]) { const [status, reason] = otherErrors[mode]; console.error(reason); console.log(JSON.stringify({ is_error: true, api_error_status: status, result: reason })); process.exit(1); }
if (process.env.FAKE_SCORE_MODE === "bad-json") { console.log("not JSON"); process.exit(0); }
if (process.env.FAKE_SCORE_MODE === "invalid-label") { console.log(JSON.stringify({ result: "LABEL: unknown\nREASON: wrong", usage: {} })); process.exit(0); }
console.log(JSON.stringify({ result: process.env.FAKE_SCORE_MODE === "partial" ? "LABEL: partial\nREASON: Incomplete." : "LABEL: compliant\nREASON: Complete.", usage: { input_tokens: 4, output_tokens: 2 } }));
