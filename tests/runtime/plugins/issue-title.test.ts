import { expect, test } from "bun:test";
import { issueTitle } from "../../../packages/messaging/src/github.ts";

test("the live handbook request gets a concise title without losing file extensions or identifiers", () => {
  const subject = "Add a short Lark-to-reviewed-PR example to the delivery handbook";
  const request =
    subject +
    ". In docs/delivery-handbook.md under “Start from Lark”, show a concrete request, how to confirm the GitHub issue and start delivery, and where the reviewed link appears.";
  expect(issueTitle(request)).toBe(subject);
  expect(issueTitle("Update docs/install.md for Node.js 24. Check all links.")).toBe(
    "Update docs/install.md for Node.js 24",
  );
  expect(issueTitle("   \n  Fix  ABC-123 on v1.2.3\nAcceptance: it works")).toBe(
    "Fix ABC-123 on v1.2.3",
  );
  expect(issueTitle("修正發票下載。請保留目前的檔案名稱。")).toBe("修正發票下載");
});

test("long requests end on a clean boundary even without punctuation or spaces", () => {
  const title = issueTitle("Improve delivery logs " + "across failing workers ".repeat(9));
  expect(title.length).toBeLessThanOrEqual(80);
  expect(title).toMatch(/^Improve delivery logs .*(across|failing|workers)…$/);
  const emoji = issueTitle("🧑‍💻".repeat(100));
  expect(emoji.endsWith("🧑‍💻…")).toBe(true);
  expect(issueTitle("Fix the dashboard")).toBe("Fix the dashboard");
});
