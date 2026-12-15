"""Outline tagline into SVG paths so logos render without the font.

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
}
TEXTS = {
    "text": ["Requests in. Reviewed pull requests out."],
}

def outline(font, text, tracking):
    cmap = font.getBestCmap(); gs = font.getGlyphSet(); hmtx = font["hmtx"]
    upm = font["head"].unitsPerEm
    pen = SVGPathPen(gs); bounds = BoundsPen(gs); x = 0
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
json.dump(out, sys.stdout)
