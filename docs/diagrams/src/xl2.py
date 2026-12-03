"""Layout helpers on top of xl.Scene: zones, nodes, auto-routed arrows, badges, notes, legend."""
import sys
from xl import Scene as Base

KIND = dict(
    req=("#eebefa", "#9c36b5"), entry=("#a5d8ff", "#1971c2"), core=("#ffec99", "#f08c00"),
    exe=("#b2f2bb", "#2f9e44"), store=("#99e9f2", "#0c8599"), ext=("#e9ecef", "#868e96"),
    chain=("#ffd8a8", "#e8590c"), money=("#fcc2d7", "#c2255c"), rep=("#d0bfff", "#6741d9"),
    mfr=("#c3fae8", "#099268"),
)
LEGEND = dict(req="client agent / human", entry="designer agents / agent kit", core="market services (API, indexer, web)",
              exe="verifier + pipeline (reproducible)", store="files / reports (hash-addressed)", chain="Hedera: JobBoard, mirror node",
              money="money (bounty, x402)", rep="ENS on Sepolia", mfr="manufacturer / machine", ext="external / outside our system")
PHASE = {2: ("#e8590c", "#fff4e6"), 3: ("#6741d9", "#f3f0ff"), 4: ("#099268", "#e6fcf5")}   # HLD §1.1 build phases
PHASES = ("Phases (HLD §1.1): phase 1 runs JobBoard, payments and the registry locally (local job board, local ledger, local registry); "
          "PHASE 2 = Hedera, PHASE 3 = ENS, PHASE 4 = real machine.")
ZONE = {"grey": "#adb5bd", "green": "#2f9e44", "orange": "#e8590c", "blue": "#1971c2", "violet": "#6741d9", "red": "#e03131", "cyan": "#0c8599", "yellow": "#f08c00"}

class S(Base):
    def __init__(self, seed=7):
        super().__init__(seed)
        self.nodes = {}
    # ---- text blocks
    def title(self, t, sub=None):
        self.text(20, 22, t, 40)
        if sub: self.text(20, 80, sub, 18, "#868e96")
    def zone(self, x, y, w, h, title, color="grey", note=None, right=False):
        c = ZONE[color]
        z = self._base("rectangle", x, y, w, h, strokeColor=c, backgroundColor="transparent", strokeStyle="dashed",
                       strokeWidth=1, roundness={"type": 3}, opacity=70)
        tw = self.measure(title, 18)[0]
        self.text(x + w - tw - 16 if right else x + 14, y + 8, title, 18, c)
        if note and not right: self.text(x + 14 + len(title) * 10.5 + 16, y + 11, note, 14, "#868e96")
        return z
    def node(self, key, x, y, w, h, label, kind, size=18, dashed=False):
        n = self.box(x, y, w, h, label, *KIND[kind], size=size, dashed=dashed, id=key)
        self.nodes[key] = n
        return n
    def tag(self, key, text, color="#f08c00", fill="#fff3bf", pos="tr"):
        """Small flag on a node, for status like OPEN D9 or PROPOSED."""
        n = self.nodes[key]
        w, h = self.measure(text, 13)
        w += 14; h += 6
        x = n["x"] + n["width"] - w + 6 if pos == "tr" else n["x"] - 6
        y = n["y"] - h / 2 - 2
        self.box(x, y, w, h, text, fill, color, size=13, id=f"tag-{key}")
    def phase(self, key, n, pos="tl", dx=0, dy=0):
        """PHASE n flag (HLD §1.1) on a node; top-left by default so it clears the top-right status tags.
        Same look as tag(), with its own id so a node can carry both."""
        color, fill = PHASE[n]
        nd, text = self.nodes[key], f"PHASE {n}"
        w, h = self.measure(text, 13)
        w += 14; h += 6
        x = (nd["x"] + nd["width"] - w + 6 if pos == "tr" else nd["x"] - 6) + dx
        y = nd["y"] - h / 2 - 2 + dy
        self.box(x, y, w, h, text, fill, color, size=13, id=f"phase-{key}")
    # ---- arrows
    def link(self, a, b, label=None, dashed=False, double=False, route=None, lab=None, width=2, ay=None, by=None, ax=None, bx=None, raw=None):
        A, B = self.nodes[a], self.nodes[b]
        a1, a2, a3, a4 = A["x"], A["y"], A["x"] + A["width"], A["y"] + A["height"]
        b1, b2, b3, b4 = B["x"], B["y"], B["x"] + B["width"], B["y"] + B["height"]
        acx, acy, bcx, bcy = (a1 + a3) / 2, (a2 + a4) / 2, (b1 + b3) / 2, (b2 + b4) / 2
        oy = (max(a2, b2), min(a4, b4)); ox = (max(a1, b1), min(a3, b3))
        if route is None:
            if oy[0] + 8 < oy[1] and (a3 <= b1 or b3 <= a1): route = "h"
            elif ox[0] + 8 < ox[1] and (a4 <= b2 or b4 <= a2): route = "v"
            else: route = "hv" if abs(bcx - acx) >= abs(bcy - acy) else "vh"
        pts = []
        if raw:
            pts = raw; lp = (raw[0][0] + 8, raw[0][1] - 24, "l")
        elif route == "h":
            y = ay if ay is not None else (oy[0] + oy[1]) / 2
            x1, x2 = (a3, b1) if a3 <= b1 else (a1, b3)
            pts = [(x1, y), (x2, y)]
            lp = ((x1 + x2) / 2, y - 24, "c")
        elif route == "v":
            x = ax if ax is not None else (ox[0] + ox[1]) / 2
            y1, y2 = (a4, b2) if a4 <= b2 else (a2, b4)
            pts = [(x, y1), (x, y2)]
            lp = (x + 10, (y1 + y2) / 2 - 10, "l")
        elif route == "hv":   # leave a sideways, enter b vertically
            x1 = a3 if bcx > acx else a1
            y1 = ay if ay is not None else acy
            x2 = bx if bx is not None else bcx
            y2 = b2 if y1 < bcy else b4
            pts = [(x1, y1), (x2, y1), (x2, y2)]
            lp = ((x1 + x2) / 2, y1 - 24, "c")
        else:                 # vh: leave vertically, enter b sideways
            x1 = ax if ax is not None else acx
            y1 = a4 if bcy > acy else a2
            y2 = by if by is not None else bcy
            x2 = b1 if bcx > x1 else b3
            pts = [(x1, y1), (x1, y2), (x2, y2)]
            lp = (x1 + 10, (y1 + y2) / 2 - 10, "l")
        x0, y0 = pts[0]
        rel = [[px - x0, py - y0] for px, py in pts]
        e = self._base("arrow", x0, y0, max(abs(r[0]) for r in rel), max(abs(r[1]) for r in rel), points=rel, lastCommittedPoint=None,
                       startBinding={"elementId": A["id"], "focus": 0, "gap": 6}, endBinding={"elementId": B["id"], "focus": 0, "gap": 6},
                       startArrowhead="arrow" if double else None, endArrowhead="arrow", elbowed=False,
                       strokeStyle="dashed" if dashed else "solid", strokeWidth=width, roundness={"type": 2} if len(pts) == 2 else None)
        A["boundElements"].append({"id": e["id"], "type": "arrow"}); B["boundElements"].append({"id": e["id"], "type": "arrow"})
        if label:
            w, h = self.measure(label, 14)
            x, y, k = lab if lab else lp
            tx = x - w / 2 if k == "c" else x
            self.text(tx, y - (h - 17 if k == "c" else 0), label, 14, "#495057", "center" if k == "c" else "left")
        return e
    def badge(self, n, cx, cy):
        self.box(cx - 19, cy - 19, 38, 38, str(n), "#ffc9c9", "#e03131", size=15, shape="ellipse", id=f"badge{n}")
    # ---- furniture
    def rule(self, y, x1=20, x2=None):
        self.line((x1, y), (x2 or self.width() - 20, y))
    def width(self):
        return max(e["x"] + e["width"] for e in self.els if e["type"] != "arrow") + 40
    def notes(self, x, y, lines, size=16, cols=1, colw=950):
        per = -(-len(lines) // cols)
        for c in range(cols):
            chunk = lines[c * per:(c + 1) * per]
            if chunk: self.text(x + c * colw, y, "\n".join(chunk), size)
        return y + per * size * 1.25
    def legend(self, y, kinds, x=20):
        for k in kinds:
            self._base("rectangle", x, y, 28, 20, backgroundColor=KIND[k][0], strokeColor=KIND[k][1], strokeWidth=2)
            t = self.text(x + 36, y, LEGEND[k], 16)
            x += 36 + t["width"] + 36
        return x
    def footer(self, y, text):
        self.text(20, y, text, 15, "#868e96")
