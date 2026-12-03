"""Render the simple .excalidraw diagrams (rectangles, text, arrows) to an SVG string.
Usage: python3 render.py in.excalidraw out.svg"""
import json, sys
from html import escape

FONT = "DejaVu Sans, Verdana, sans-serif"
PAD = 20


def _style(e):
    dash = ' stroke-dasharray="8 6"' if e.get("strokeStyle") == "dashed" else ""
    return dash


def render(path):
    d = json.load(open(path))
    els = [e for e in d["elements"] if not e.get("isDeleted")]
    maxx = maxy = 0
    for e in els:
        if e["type"] == "arrow":
            for px, py in e["points"]:
                maxx = max(maxx, e["x"] + px); maxy = max(maxy, e["y"] + py)
        elif e["type"] == "text":
            maxx = max(maxx, e["x"] + e["width"]); maxy = max(maxy, e["y"] + e["height"])
        else:
            maxx = max(maxx, e["x"] + e["width"]); maxy = max(maxy, e["y"] + e["height"])
    w, h = maxx + PAD, maxy + PAD
    bg = d.get("appState", {}).get("viewBackgroundColor", "#ffffff")
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.0f}" height="{h:.0f}" viewBox="0 0 {w:.0f} {h:.0f}" font-family="{FONT}">',
           '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse">'
           '<path d="M0 0L10 5L0 10z" fill="#1e1e1e"/></marker></defs>',
           f'<rect width="100%" height="100%" fill="{bg}"/>']
    for e in els:
        t = e["type"]
        if t == "rectangle":
            fill = e.get("backgroundColor", "transparent")
            op = e.get("opacity", 100) / 100
            rx = 10 if e.get("roundness") else 0
            out.append(f'<rect x="{e["x"]}" y="{e["y"]}" width="{e["width"]}" height="{e["height"]}" rx="{rx}" '
                       f'fill="{fill}" fill-opacity="{op}" stroke="{e["strokeColor"]}" stroke-width="{e.get("strokeWidth", 2)}"{_style(e)}/>')
        elif t == "ellipse":
            fill = e.get("backgroundColor", "transparent")
            rx, ry = e["width"] / 2, e["height"] / 2
            out.append(f'<ellipse cx="{e["x"] + rx}" cy="{e["y"] + ry}" rx="{rx}" ry="{ry}" fill="{fill}" '
                       f'stroke="{e["strokeColor"]}" stroke-width="{e.get("strokeWidth", 2)}"{_style(e)}/>')
        elif t == "arrow":
            pts =" ".join(f'{e["x"] + px:.1f},{e["y"] + py:.1f}' for px, py in e["points"])
            mk = (' marker-end="url(#ah)"' if e.get("endArrowhead") else "") + (' marker-start="url(#ah)"' if e.get("startArrowhead") else "")
            out.append(f'<polyline points="{pts}" fill="none" stroke="{e["strokeColor"]}" stroke-width="{e.get("strokeWidth", 2)}"{_style(e)}{mk}/>')
        elif t == "text":
            fs, lh = e["fontSize"], e.get("lineHeight", 1.25)
            center = e.get("textAlign") == "center"
            x = e["x"] + (e["width"] / 2 if center else 0)
            anchor = ' text-anchor="middle"' if center else ""
            lines = e["text"].split("\n")
            tspans = "".join(f'<tspan x="{x:.1f}" y="{e["y"] + fs * lh * i + fs * 0.95:.1f}">{escape(l) or " "}</tspan>' for i, l in enumerate(lines))
            out.append(f'<text font-size="{fs}" fill="{e["strokeColor"]}"{anchor} xml:space="preserve">{tspans}</text>')
    out.append("</svg>")
    return "\n".join(out)


if __name__ == "__main__":
    open(sys.argv[2], "w").write(render(sys.argv[1]))
