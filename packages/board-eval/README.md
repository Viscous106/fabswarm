# @fabswarm/board-eval: rank the designers' boards

Reads `.kicad_pcb` files directly (no KiCad, no Docker) and ranks designer submissions by size, placement tightness
and routing. Anyone can run it on the layouts revealed on a job, so a ranking can be checked without trusting us.

```sh
pnpm eval -- --job 1 --api http://localhost:8787     # every layout revealed on job 1, fetched by hash and re-hashed
pnpm eval -- a.kicad_pcb b.kicad_pcb                 # files on disk
pnpm eval -- --json --job 1                          # machine-readable
```

## What it measures (integer units: hundredths of a mm, whole mm2, per-mille)

| Metric | Meaning |
|---|---|
| area, WxH | the Edge.Cuts outline: what wins the bounty and what the client pays for |
| tightness (utilization) | sum of the parts' courtyard areas / board area. Higher is tighter |
| placement box | the box around every courtyard / board area. Below 100% is unused margin; above means parts overhang the edge |
| mean gap | average distance from each part's courtyard to its nearest neighbour (0 when they touch) |
| overlaps | pairs of courtyards on top of each other |
| tracks, vias, holes | total routed length, via count, drilled pads + vias |
| min track, min drill | the finest feature on the board, for checking against a fab's capabilities |

## How it ranks

1. Boards that passed the verifier (unknown counts as passing; failed next; unreadable files last).
2. Smallest area (the job board's own rule).
3. Shortest total track length, then fewest vias.
4. Earliest reveal.

Within one job every board holds the same parts, so a smaller board is always a tighter one: utilization and mean gap
explain the ranking and compare designers across jobs; they are not a separate vote. Track length and vias break
ties the job board would otherwise settle by reveal order.

The rotation convention was checked against a real KiCad 10 board: rotated pads land on the ends of the tracks routed
to them. Arcs count along their chord through the midpoint.
