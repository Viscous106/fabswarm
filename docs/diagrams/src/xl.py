"""Tiny builder for .excalidraw files: boxes with bound text, bound arrows, loose labels."""
import json, random
FONT = 5  # Excalifont
class Scene:
    def __init__(self, seed=7):
        self.els, self.by, self.n = [], {}, 0
        self.rnd = random.Random(seed)
    def _id(self, p):
        self.n += 1
        return f"{p}{self.n}"
    def _base(self, typ, x, y, w, h, **kw):
        e = dict(id=kw.pop("id", None) or self._id(typ[:2]), type=typ, x=x, y=y, width=w, height=h, angle=0,
                 strokeColor="#1e1e1e", backgroundColor="transparent", fillStyle="solid", strokeWidth=2,
                 strokeStyle="solid", roughness=1, opacity=100, groupIds=[], frameId=None, roundness=None,
                 seed=self.rnd.randint(1, 2**31 - 1), version=1, versionNonce=self.rnd.randint(1, 2**31 - 1),
                 isDeleted=False, boundElements=[], updated=1, link=None, locked=False)
        e.update(kw)
        self.els.append(e); self.by[e["id"]] = e
        return e
    @staticmethod
    def measure(text, size):
        lines = text.split("\n")
        return max(len(l) for l in lines) * size * 0.56, len(lines) * size * 1.25
    def text(self, x, y, text, size=16, color="#1e1e1e", align="left", **kw):
        w, h = self.measure(text, size)
        return self._base("text", x, y, w, h, text=text, originalText=text, fontSize=size, fontFamily=FONT,
                          textAlign=align, verticalAlign=kw.pop("valign", "top"), containerId=kw.pop("containerId", None),
                          strokeColor=color, autoResize=True, lineHeight=1.25, **kw)
    def box(self, x, y, w, h, label, fill, stroke, size=20, dashed=False, shape="rectangle", id=None):
        e = self._base(shape, x, y, w, h, id=id, strokeColor=stroke, backgroundColor=fill,
                       fillStyle="solid", strokeStyle="dashed" if dashed else "solid",
                       roundness={"type": 3} if shape == "rectangle" else None)
        tw, th = self.measure(label, size)
        t = self.text(x + (w - tw) / 2, y + (h - th) / 2, label, size, stroke, "center", valign="middle", containerId=e["id"])
        e["boundElements"].append({"id": t["id"], "type": "text"})
        return e
    def arrow(self, a, b, p1, p2, double=False, dashed=False, width=2):
        e = self._base("arrow", p1[0], p1[1], abs(p2[0] - p1[0]), abs(p2[1] - p1[1]),
                       points=[[0, 0], [p2[0] - p1[0], p2[1] - p1[1]]], lastCommittedPoint=None,
                       startBinding={"elementId": a["id"], "focus": 0, "gap": 6} if a else None,
                       endBinding={"elementId": b["id"], "focus": 0, "gap": 6} if b else None,
                       startArrowhead="arrow" if double else None, endArrowhead="arrow", elbowed=False,
                       strokeStyle="dashed" if dashed else "solid", strokeWidth=width, roundness={"type": 2})
        for s in (a, b):
            if s: s["boundElements"].append({"id": e["id"], "type": "arrow"})
        return e
    def line(self, p1, p2, color="#ced4da"):
        return self._base("line", p1[0], p1[1], abs(p2[0] - p1[0]), abs(p2[1] - p1[1]), strokeColor=color, strokeWidth=1,
                          points=[[0, 0], [p2[0] - p1[0], p2[1] - p1[1]]], lastCommittedPoint=None,
                          startBinding=None, endBinding=None, startArrowhead=None, endArrowhead=None)
    def save(self, path):
        doc = {"type": "excalidraw", "version": 2, "source": "https://excalidraw.com", "elements": self.els,
               "appState": {"gridSize": None, "viewBackgroundColor": "#ffffff"}, "files": {}}
        open(path, "w", encoding="utf-8").write(json.dumps(doc, indent=2))
