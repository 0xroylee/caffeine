import { render, type MermaidArt } from "lovely-mermaid";
import stringWidth from "string-width";

export type GraphTone = "accent" | "running" | "waiting" | "blocked" | "ready" | "review";
export type GraphNode = { text: string; tone?: GraphTone | undefined };
export type GraphEdge = { from: number; to: number; label: string };
export type GraphRow = { text: string; spans: { text: string; tone?: GraphTone | undefined }[] };

// Compare whole semantic runs, not substrings: "Final pass" cannot satisfy "pass".
function containsAll(expected: string[], actual: string[]) {
  const remaining = [...actual];
  return expected.every((label) => {
    const index = remaining.indexOf(label);
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

export function graphCandidateFits(art: MermaidArt, nodes: GraphNode[], edges: GraphEdge[], width: number): boolean {
  if (art.warnings.length || art.width > width || art.plain.some((s) => stringWidth(s) > width)) return false;
  const spans = art.styled.flat();
  const pairs = new Map<string, string>();
  for (const edge of edges) pairs.set(JSON.stringify([edge.to, edge.label]), edge.label);
  return containsAll(nodes.map((n) => n.text), spans.filter((s) => s.role === "text").map((s) => s.text)) &&
    containsAll([...pairs.values()], spans.filter((s) => s.role === "edgeLabel").map((s) => s.text.trim()));
}

export function renderGraph(nodes: GraphNode[], edges: GraphEdge[], width: number): GraphRow[] | undefined {
  try {
    for (const direction of ["LR", "TD"]) {
      for (const ordered of [[...edges].reverse(), edges]) {
        const source = [
          `flowchart ${direction}`,
          ...nodes.map((node, i) => `n${i}["${node.text}"]${node.tone ? `:::${node.tone}` : ""}`),
          ...ordered.map((edge) => `n${edge.from} -->|"${edge.label}"| n${edge.to}`),
        ].join("\n");
        const art = render(source);
        if (!art || !graphCandidateFits(art, nodes, edges, width)) continue;
        const tones = new Set<GraphTone>(["accent", "running", "waiting", "blocked", "ready", "review"]);
        return art.plain.map((text, i) => ({ text, spans: art.styled[i]!.map((span) => ({
          text: span.text,
          tone: span.classes?.find((name): name is GraphTone => tones.has(name as GraphTone)),
        })) }));
      }
    }
  } catch {
    // A malformed or unsupported drawing leaves the existing table available.
  }
  return undefined;
}
