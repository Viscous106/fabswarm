import sys, os
sys.path.insert(0, sys.argv[1] + "/dg")
from xl2 import S
OUT = os.environ.get("OUT", os.getcwd() + "/out/")  # original: OUT = "/home/viscous/Viscous/OpenSource/mergit/mergit/docs/diagrams/"
def finish(s, name):
    s.save(OUT + name)
    print(name, len(s.els), "elements, width", int(s.width()), "height", int(max(e["y"] + e["height"] for e in s.els)))
