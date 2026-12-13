const criteriaNames = new Set(["how will we know it worked", "how we'll know it worked", "acceptance", "acceptance criteria"]);
const deliveryNames = new Set(["checks for the pr", "checks for the pull request", "routes", "coordinator", "delivery", "authorization", "pointers", "left to the planner"]);
const trimBlank = (s: string) => s.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "");
type Section = { start: number; body: number; end: number; level: number; name: string; inline: string; terminator: string };
export function splitBrief(source: string): { prompt: string; criteria: string | undefined } {
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const sections: Section[] = [];
  let offset = 0, fence = "";
  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, "");
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(bare);
    if (mark) { if (!fence) fence = mark[1]!; else if (mark[1]![0] === fence[0] && mark[1]!.length >= fence.length) fence = ""; offset += line.length; continue; }
    if (!fence) {
      const heading = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(bare);
      const bold = /^\*\*([^*]+)\*\*(.*)$/.exec(bare);
      if (heading || bold) {
        const name = (heading?.[2] ?? bold![1]!).trim().replace(/^\*\*(.*?)\*\*$/, "$1").replace(/[?:]+$/, "").trim().replace(/\s+/g, " ").replace(/’/g, "'").toLowerCase();
        sections.push({ start: offset, body: offset + line.length, end: source.length, level: heading ? heading[1]!.length : 7, name, inline: bold ? bold[2]!.replace(/^[ \t]*/, "") : "", terminator: line.slice(bare.length) });
      }
    }
    offset += line.length;
  }
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]!;
    for (const next of sections.slice(i + 1)) if (s.level === 7 || (next.level !== 7 && next.level <= s.level)) { s.end = next.start; break; }
  }
  const selected = sections.find(s => criteriaNames.has(s.name));
  const removed = sections.filter(s => deliveryNames.has(s.name) || s === selected).sort((a, b) => a.start - b.start);
  let cursor = 0, prompt = "";
  for (const s of removed) { if (s.start < cursor) { cursor = Math.max(cursor, s.end); continue; } prompt += source.slice(cursor, s.start); cursor = s.end; }
  prompt += source.slice(cursor);
  let criteria: string | undefined;
  if (selected) criteria = trimBlank((selected.inline ? selected.inline + selected.terminator : "") + source.slice(selected.body, selected.end));
  return { prompt: trimBlank(prompt), criteria };
}
export { trimBlank };
