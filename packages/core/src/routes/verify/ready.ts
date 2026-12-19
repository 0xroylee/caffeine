// One rule for every READY check: workers often end the line with a period (#190).
export function isReadyReply(text: unknown, token: string): boolean {
  if (typeof text !== "string" || !token) return false;
  const reply = text.trim();
  const expected = "READY " + token;
  return reply === expected || reply === expected + ".";
}
