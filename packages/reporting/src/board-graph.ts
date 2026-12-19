import { render, type MermaidArt } from "lovely-mermaid";
import stringWidth from "string-width";

export type GraphTone = "accent" | "muted" | "success" | "warning" | "error";
export type GraphNode = { text: string; tone?: GraphTone | undefined };
export type GraphEdge = { from: number; to: number; label: string };
export type GraphRow = { text: string; spans: { text: string; tone?: GraphTone | undefined }[] };

// Compare whole semantic runs, not substrings: "Final pass" cannot satisfy "pass".
function containsAll(expected: string[], actual: string[]) {
  const remaining = actual.slice();
  return expected.every((label) => {
    const index = remaining.indexOf(label);
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

export function graphCandidateFits(art: MermaidArt, nodes: GraphNode[], edges: GraphEdge[], width: number, cards = false): boolean {
  if (art.warnings.length || art.width > width || art.plain.some((s) => stringWidth(s) > width)) return false;
  const spans = art.styled.flat();
  const labels = spans.filter((s) => s.role === "text").map((s) => s.text);
  const expected = nodes.map((n) => n.text);
  if (cards) {
    const words = (texts: string[]) => texts.join(" ").trim().split(/\s+/u).sort().join(" ");
    return words(expected) === words(labels);
  }
  const pairs = new Map<string, string>();
  for (const edge of edges) pairs.set(JSON.stringify([edge.to, edge.label]), edge.label);
  return containsAll(expected, labels) &&
    containsAll(Array.from(pairs.values()), spans.filter((s) => s.role === "edgeLabel").map((s) => s.text.trim()));
}

export function renderGraph(nodes: GraphNode[], edges: GraphEdge[], width: number, cards = false): GraphRow[] | undefined {
  if (nodes.length >= 1000) return undefined;
  try {
    for (const direction of cards ? ["TD"] : ["LR", "TD"]) {
      for (const ordered of [edges.slice().reverse(), edges]) {
        const sourceLines = [`flowchart ${direction}`];
        for (const [i, node] of nodes.entries()) sourceLines.push(`n${i}["${node.text}"]${node.tone ? `:::${node.tone}` : ""}`);
        const links = ordered.map(edge => cards
          ? `n${edge.from} --> n${edge.to}`
          : `n${edge.from} -->|"${edge.label}"| n${edge.to}`);
        sourceLines.push(...(cards ? new Set(links) : links));
        const source = sourceLines.join("\n");
        const art = render(source);
        if (!art || !graphCandidateFits(art, nodes, edges, width, cards)) continue;
        const tones = new Set<GraphTone>(["accent", "muted", "success", "warning", "error"]);
        return art.plain.map((text, i) => ({ text, spans: art.styled[i]!.map((span) => ({
          text: span.text,
          tone: span.role === "text" ? span.classes?.find((name): name is GraphTone => tones.has(name as GraphTone)) : "muted",
        })) }));
      }
    }
  } catch {
    // A malformed or unsupported drawing leaves the existing table available.
  }
  return undefined;
}
