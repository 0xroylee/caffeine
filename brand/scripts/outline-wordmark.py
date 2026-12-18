"""Outline brand lettering into SVG paths so artwork renders without the font.

Usage: python3 -I brand/scripts/outline-wordmark.py <BricolageGrotesque[opsz,wdth,wght].ttf> > brand/scripts/wordmark.json
Font: Bricolage Grotesque (SIL OFL 1.1), https://github.com/google/fonts/tree/main/ofl/bricolagegrotesque
"""
import json, sys
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

STYLES = {
    "text": {"wght": 600, "wdth": 100, "opsz": 24},
    "heading": {"wght": 800, "wdth": 100, "opsz": 40},
}
TAGLINE = "Requests in. Reviewed pull requests out."
TEXTS = {
    "text": [TAGLINE, "Define how to work",
             "Measure what works", "Adopt what improves",
             "Pass", "Fail", "Final pass", "Next", "checkpoint", "Missing", "evidence",
             "Try a new prompt", "Run the same tasks", "Yes", "No"],
    "heading": ["Blueprint", "Benchmark", "Upgrade",
                "Plan", "Build", "Checks", "Review", "Fix", "Deliver",
                "Propose", "Compare", "Meets policy?", "Can adopt", "Keep current"],
}

def outline(font, text, tracking):
    cmap = font.getBestCmap(); gs = font.getGlyphSet(); hmtx = font["hmtx"]
    upm = font["head"].unitsPerEm
    # Preserve the existing banner paths. Whole font units suffice at README sizes.
    ntos = str if text == TAGLINE else lambda n: str(round(n))
    pen = SVGPathPen(gs, ntos=ntos); bounds = BoundsPen(gs); x = 0
    for ch in text:
        g = cmap[ord(ch)]
        # flip y: font units are y-up, SVG is y-down; baseline at y=0
        gs[g].draw(TransformPen(pen, (1, 0, 0, -1, x, 0)))
        gs[g].draw(TransformPen(bounds, (1, 0, 0, -1, x, 0)))
        x += hmtx[g][0] + tracking * upm
    return {"d": pen.getCommands(), "advance": x - tracking * upm, "upm": upm, "bounds": bounds.bounds,
            "ascender": font["hhea"].ascent, "capHeight": getattr(font["OS/2"], "sCapHeight", 0),
            "xHeight": getattr(font["OS/2"], "sxHeight", 0)}

out = {}
for name, axes in STYLES.items():
    font = instantiateVariableFont(TTFont(sys.argv[1]), axes)
    out[name] = {t: outline(font, t, 0) for t in TEXTS[name]}
json.dump(out, sys.stdout, separators=(",", ":"))
