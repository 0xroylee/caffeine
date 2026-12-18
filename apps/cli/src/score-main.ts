import { resolve } from "node:path";
import { statSync } from "node:fs";
import { parseArgs } from "node:util";
import task from "../../../scorers/task-compliance/scorer.md" with { type: "text" };
import quality from "../../../scorers/review-quality/scorer.md" with { type: "text" };
import { readScorer } from "@caffeine/core/bench/eval-files";
import { Gh } from "@caffeine/core/score/github";
import { Claude, JudgeModelUnsupported } from "@caffeine/core/score/judge";
import { report } from "@caffeine/core/score/report";
import { score, type Scorer } from "@caffeine/core/score/run";
import { root, stateInsideRepo } from "@caffeine/core/score/store";
const usage = "Usage: caffeine score --pr N [--pr N ...] [--scorer SLUG] [--repo DIR] [--brief FILE] [--fresh] [--max-chars N]\n       caffeine score report [--repo DIR] [--json]";
function main() {
  let args: ReturnType<typeof parseArgs>;
  try { args = parseArgs({ allowPositionals: true, strict: true, options: { pr: { type: "string", multiple: true }, scorer: { type: "string" }, repo: { type: "string" }, brief: { type: "string" }, fresh: { type: "boolean" }, "max-chars": { type: "string" }, json: { type: "boolean" }, help: { type: "boolean" } } }); }
  catch { console.error(usage); return 2; }
  const v = args.values, isReport = args.positionals.length === 1 && args.positionals[0] === "report";
  if (v.help && !args.positionals.length && !v.pr) { console.log(usage); return 0; }
  const prs = (v.pr ?? []) as string[], slug = (v.scorer ?? "task-compliance") as string;
  const maxString = (v["max-chars"] ?? "400000") as string;
  if ((args.positionals.length && !isReport) || v.help || (isReport && (prs.length || v.scorer || v.brief || v.fresh || v["max-chars"])) || (!isReport && (v.json || !prs.length || prs.some(n => !/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n))) || !/^[a-z0-9][a-z0-9-]*$/.test(slug) || !/^[1-9]\d*$/.test(maxString) || !Number.isSafeInteger(Number(maxString)) || (v.brief && prs.length !== 1)))) { console.error(usage); return 2; }
  const dir = resolve((v.repo as string | undefined) ?? ".");
  try { if (!statSync(dir).isDirectory()) throw new Error(); } catch { console.error(`caffeine score: repo is not an existing directory: ${dir}`); return 2; }
  let scorer: Scorer | undefined;
  if (!isReport) {
    let selected;
    try { selected = readScorer(dir, slug, ({ "task-compliance": task, "review-quality": quality } as Record<string, string>)[slug]); }
    catch (e) { console.error((e as Error).message.replace(/[\r\n]+/g, " ")); return 2; }
    if (selected.problems.length) { for (const p of selected.problems) console.error(p); return 2; }
    if (!selected.exists) { console.error(`${slug}: scorer not found`); return 2; }
    const parsed = selected.parsed;
    if (!parsed) { console.error(`${slug}: invalid scorer`); return 2; }
    const value = parsed.value;
    if (value.scopeMode !== "task") { console.error(`${slug}: workers scorers not supported yet`); return 2; }
    const model = (value.model as string | undefined) ?? "claude-haiku-5-5";
    if (!/^(?:claude-[a-z0-9][a-z0-9.-]*|haiku|sonnet|opus)$/.test(model)) { console.error(`${slug}: judge model not supported`); return 2; }
    scorer = { slug, name: value.name as string, body: parsed.body, labels: value.labels as Scorer["labels"], passingScore: value.passingScore as number, model, hash: selected.hash!, builtin: selected.builtin };
  }
  const state = root();
  try {
    if (stateInsideRepo(state, dir)) { console.error(`caffeine score: the state directory ${state} is inside the repo ${dir}; set XDG_STATE_HOME elsewhere`); return 2; }
  } catch (e) {
    const cause = `cannot resolve state directory: ${(e as Error).message.replace(/[\r\n]+/g, " ")}`;
    if (isReport) console.error(`caffeine score report: ${cause}`);
    else for (const pr of new Set(prs.map(Number))) console.log(`#${pr}  ${slug}  failed: ${cause}`);
    return 1;
  }
  const github = new Gh(dir);
  let repo: string;
  try { repo = github.repo(dir); if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("invalid repo name"); }
  catch (e) {
    const cause = `cannot find the GitHub repo for ${dir} (${(e as Error).message.replace(/[\r\n]+/g, " ")})`;
    if (isReport) console.error(`caffeine score report: ${cause}`);
    else for (const pr of new Set(prs.map(Number))) console.log(`#${pr}  ${slug}  failed: ${cause}`);
    return 1;
  }
  if (isReport) { try { console.log(report(state, repo, !!v.json, message => console.error(message))); return 0; } catch (e) { console.error(`caffeine score report: ${(e as Error).message.replace(/[\r\n]+/g, " ")}`); return 1; } }
  let exit = 0;
  for (const pr of new Set(prs.map(Number))) {
    try {
      const { record, reused } = score({ repo, pr, scorer: scorer!, briefFile: v.brief ? resolve(v.brief as string) : undefined, maxChars: Number(maxString), fresh: !!v.fresh, state }, github, new Claude());
      const marker = `${record.builtin ? " built-in scorer" : ""}${reused ? " reused" : ""}`;
      if (record.notScored) console.log(`#${pr}  ${slug}  not scored: ${record.notScored}${marker ? ` (${marker.trim()})` : ""}`);
      else console.log(`#${pr}  ${slug}  ${record.label}  ${record.score!.toFixed(2)}  ${record.pass ? "pass" : "fail"}  (${record.judgeModel}, ${record.tokens!.total.toLocaleString("en-US")} tokens${marker ? `, ${marker.trim()}` : ""})`);
    } catch (e) { if (e instanceof JudgeModelUnsupported) { console.error(`caffeine score: judge model not supported: ${scorer!.model}`); return 2; } console.log(`#${pr}  ${slug}  failed: ${(e as Error).message.replace(/[\r\n]+/g, " ")}`); exit = 1; }
  }
  return exit;
}
try { process.exitCode = main(); } catch (e) { console.error(`caffeine score: ${(e as Error).message.replace(/[\r\n]+/g, " ")}`); process.exitCode = 1; }
