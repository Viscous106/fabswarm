"""Structural check used after every regeneration (from the 2026-10-26 session).
usage: python3 validate.py file.excalidraw [...]"""
import json, sys
for f in sys.argv[1:]:
    d = json.load(open(f)); els = d["elements"]; ids = [e["id"] for e in els]
    byid = {e["id"]: e for e in els}; errs = []
    if len(ids) != len(set(ids)): errs.append("dup ids")
    for e in els:
        for b in e.get("boundElements") or []:
            if b["id"] not in byid: errs.append("dangling bound " + b["id"])
        if e["type"] == "text" and e.get("containerId") and e["containerId"] not in byid: errs.append("bad container")
        if e["type"] == "arrow":
            for k in ("startBinding", "endBinding"):
                if e[k] and e[k]["elementId"] not in byid: errs.append("bad binding")
    print(f.split("/")[-1], len(els), "OK" if not errs else errs)
