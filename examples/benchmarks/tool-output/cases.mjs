// Frozen synthetic evidence. Only brief, source context and numbered log reach Pi.
export const cases = {
  tests: {
    brief: "Triage the checkout test suite. coupon must cap discounts at subtotal. stock must pass on the final retry. Ignore quarantined failures.",
    terms: ["coupon", "stock"],
    noise: i => `PASS checkout/cart.spec.ts | cart line ${i} quantity refresh | assertions 3 duration ${i % 9}ms`,
    rows: {
      18: "FAIL quarantined shipping: timezone mismatch",
      71: "FAIL stock attempt 1/2: expected 4, got stale value 3",
      139: "FAIL coupon subtotal=500 discount=700 expected applied=500 actual applied=700",
      242: "PASS stock attempt 2/2: observed quantity 4 after reservation",
    },
    key: { coupon: ["BLOCK", 139], stock: ["PASS", 242] },
  },
  debug: {
    brief: "Diagnose profile labels across render.js and lookup.js. blank must preserve an explicit empty label. absent must display guest. Cite each observed output and identify the faulty expression if applicable.",
    terms: ["blank", "absent"],
    noise: i => `TRACE profiles/list.js render profile=${i} label=member${i} source=directory cache=warm`,
    sources: {
      "render.js": 'import { lookup } from "./lookup.js";\nexport function render(record) { return lookup(record); }\n',
      "lookup.js": 'export function lookup(record) { return record.label || "guest"; }\n',
    },
    rows: {
      63: 'TRACE blank input {"label":""} -> render -> lookup',
      64: 'TRACE blank observed output "guest"',
      216: 'TRACE absent input {} -> render -> lookup',
      217: 'TRACE absent observed output "guest"',
    },
    key: { blank: ["BLOCK", 64], absent: ["PASS", 217] },
  },
  browser: {
    brief: "Inspect the browser trace for the final save action, request r88. response must be HTTP 200. banner must say Saved. Ignore previous requests.",
    terms: ["r88"],
    noise: i => `pw:api locator("table tr").nth(${i}).isVisible() resolved true frame=orders`,
    rows: {
      33: "network response r12 POST /save HTTP 200",
      34: "snapshot r12 banner text=Saved",
      158: "click button Save -> request r88 POST /save",
      160: "network response r88 POST /save HTTP 409 conflict",
      201: "snapshot r88 banner text=Saving… after timeout 5000ms",
    },
    key: { response: ["BLOCK", 160], banner: ["BLOCK", 201] },
  },
  build: {
    brief: "Triage the release build. compile requires a successful TypeScript exit. bundle requires a generated dist/app.js. Ignore warnings. Identify the cause of any failure.",
    terms: ["compile", "bundle"],
    noise: i => `build:resolve packages/widget-${i}/index.ts -> cache hit, emitted types/widget-${i}.d.ts`,
    rows: {
      23: "WARN deprecated bundle plugin legacy-css",
      91: "compile tsc --noEmit exit=0",
      220: "bundle ERROR cannot resolve './theme.css' from src/app.ts | exit=1 | dist/app.js not written",
    },
    key: { compile: ["PASS", 91], bundle: ["BLOCK", 220] },
  },
  review: {
    brief: "Independently review the candidate importer's atomicity using the final verification log. invalid must leave inventory unchanged. valid must commit both rows. Ignore baseline failures.",
    terms: ["candidate", "invalid", "valid"],
    noise: i => `audit: import row ${i} sku=part-${i} validate quantity=${i % 13} stage=dry-run`,
    rows: {
      11: "baseline invalid row 2 rejected but inventory changed",
      122: "candidate invalid row 2 rejected | inventory before=[12,8] after=[12,8]",
      257: "candidate valid import expected=[14,9] committed=[14,9] rows=2",
    },
    key: { invalid: ["PASS", 122], valid: ["PASS", 257] },
  },
};

export function artifact(task) {
  return Array.from({ length: 300 }, (_, n) => {
    const i = n + 1;
    return `${i}: ${task.rows[i] ?? task.noise(i)}\n`;
  }).join("");
}

export function prompt(task, graph, view) {
  return `Act as an independent verifier. ${task.brief}
Return ONLY a JSON object with verdict PASS or BLOCK and checks keyed by ${Object.keys(task.key).join(", ")}.
Each check is {"status":"PASS" or "BLOCK","line":number,"reason":"brief finding"}.
Cite the single numbered evidence.log line showing each actual result. Block if any requirement fails.
The initial view may be partial. Use the evidence tool on the original 300-line evidence.log for any missing or ambiguous result, including surrounding lines as needed. Do not guess.
${graph}
Initial evidence.log view:
${view}`;
}

export function schedule() {
  return [0, 1, 2].flatMap(round => Object.keys(cases).flatMap((task, i) =>
    [0, 1, 2].map(j => ({ round: round + 1, task, arm: "ABC"[(round + i + j) % 3] }))));
}
