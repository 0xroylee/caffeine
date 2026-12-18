import { readFileSync } from "node:fs";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { manifest, saveManifest } from "./manifest.ts";
import { readReportSamples, recommend, summarize } from "./report.ts";
import { saveSample, validateSample, type Sample } from "@caffeine/core/performance/store";

const usage = `Usage: caffeine performance import FILE [--json]
       caffeine performance report [--suite NAME] [--json]
       caffeine board --view performance --snapshot
Import a trusted local JSON file containing a manifest and trial samples. No model is launched. Recommendations never change routing.`;
try {
  const {
    positionals: [command, file, ...rest],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      suite: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || !command) console.log(usage);
  else if (command === "import" && file && !rest.length && values.suite === undefined) {
    const data = JSON.parse(readFileSync(file, "utf8"));
    const suite = manifest(data.manifest);
    if (!Array.isArray(data.samples) || !data.samples.length)
      throw new Error("Supply trial samples.");
    const seen = new Map(readReportSamples().map((x) => [x.id, x]));
    const rows: Sample[] = data.samples.map(validateSample);
    const ids = new Set<string>();
    for (const s of rows) {
      if (
        s.source !== "trial" ||
        s.suite !== suite.suite ||
        !s.caseId ||
        !suite.cases.includes(s.caseId) ||
        !suite.models.includes(s.model) ||
        ids.has(s.id)
      )
        throw new Error("Expected unique trial records bound to this suite, model and case.");
      if (seen.has(s.id) && !isDeepStrictEqual(seen.get(s.id), s))
        throw new Error("Sample ID already has different evidence: " + s.id);
      ids.add(s.id);
    }
    saveManifest(suite);
    let inserted = 0;
    for (const s of rows)
      if (!seen.has(s.id)) {
        if (!saveSample(s))
          throw new Error(
            "Could not save " + s.id + ". Preserve the source file and retry the same import.",
          );
        inserted++;
      }
    console.log(
      values.json
        ? JSON.stringify({ suite: suite.suite, inserted, existing: rows.length - inserted })
        : `Imported ${inserted} samples, ${rows.length - inserted} already saved.`,
    );
  } else if (command === "report" && !file && !rest.length) {
    const rows = readReportSamples().filter((x) => !values.suite || x.suite === values.suite);
    const results = {
      samples: rows.length,
      summary: summarize(rows),
      recommendations: recommend(rows),
    };
    if (values.json) console.log(JSON.stringify(results));
    else {
      console.log(`${rows.length} saved samples`);
      for (const r of results.summary)
        console.log(
          [
            r.suite ?? r.source,
            r.runtime,
            r.role,
            r.model,
            r.category,
            r.complexity,
            r.count + " runs",
            r.firstPass
              ? Math.round(r.firstPass.mean * 100) + "% first pass"
              : "first pass unknown",
            r.freshTokens ? Math.round(r.freshTokens.mean) + " fresh" : "tokens unknown",
            r.durationMs ? Math.round(r.durationMs.mean) + " ms" : "time unknown",
          ].join(" · "),
        );
      console.log(
        results.recommendations.join("\n") ||
          "No qualifying matched advantage. Keep the current routes.",
      );
    }
  } else throw new Error(usage);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
