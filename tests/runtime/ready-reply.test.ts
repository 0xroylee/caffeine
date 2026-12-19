import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isReadyReply } from "@caffeine/core/routes/verify/ready";

const cases: [text: unknown, token: string, accepted: boolean][] = [
  ...["READY tok", "READY tok.", " READY tok.\n", "\tREADY tok \r\n", "\u00a0READY tok.\ufeff"]
    .map((text): [string, string, boolean] => [text, "tok", true]),
  ...[
    "READY tok..", "READY  tok", "READY tok .", "READY\ntok", "READY tok\n.",
    "READY tok.\nok", "READY tok2", "READY to", "OK READY tok", "READY tok ok",
    "READY tok!", "READY tok,", "READY tok。", "`READY tok`", "**READY tok**",
    "READY", "READY ", "ready tok", "Ready tok", "READY\u00a0tok", "READY tok\u200b",
    undefined, null, 12, { text: "READY tok" },
  ].map((text): [unknown, string, boolean] => [text, "tok", false]),
  ["READY .", "", false],
  ["READY ", "", false],
  ["READY t.", "t.", true],
  ["READY t..", "t.", true],
  ["READY t", "t.", false],
  ["READY REVIEW1-efb47b80.", "REVIEW1-efb47b80", true],
  ["READY COORD1-11111111-1111-4111-8111-111111111111.", "COORD1-11111111-1111-4111-8111-111111111111", true],
  ["READY j-a1b2c3d4.", "j-a1b2c3d4", true],
  ["READY d:reviewer:0.", "d:reviewer:0", true],
  ["READY a.c+(x)$.", "a.c+(x)$", true],
  ["READY abc", "a.c", false],
];

test.each(cases)("READY reply %p with token %p is accepted: %p", (reply, token, accepted) => {
  expect(isReadyReply(reply, token)).toBe(accepted);
});

test("runtime code delegates READY comparisons to the shared matcher", () => {
  const root = resolve(import.meta.dir, "../..");
  const patterns = [
    /[!=]== ?["'`]READY /,
    /["'`]READY ["'`]? ?\+[^;]{0,80}[!=]==/,
    /[!=]== ?ready\(/,
  ];
  for (const glob of ["{apps,packages,plugins}/*/src/**/*.ts", "runtime/workers/*.ts"]) {
    for (const file of new Bun.Glob(glob).scanSync({ cwd: root })) {
      const source = readFileSync(join(root, file), "utf8").replace(/\s+/g, " ");
      for (const pattern of patterns) {
        expect(source.match(pattern)?.[0], file).toBeUndefined();
      }
    }
  }
});
