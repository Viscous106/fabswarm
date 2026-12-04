// Boards written in the exact KiCad 10 syntax (checked against a real KiCad 10.0 board file: properties for the
// reference, stroke blocks, named nets, uuid tokens). Values in mm, as KiCad writes them.

export interface PartSpec {
  ref: string;
  x: number;
  y: number;
  rot?: number;
  w: number; // courtyard size, centred on the footprint origin
  h: number;
  side?: "F" | "B";
  pads?: { n: string; x: number; y: number; drill?: number }[];
}

let n = 0;
const uuid = () => `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`;
const stroke = (w: number) => `(stroke\n\t\t\t\t(width ${w})\n\t\t\t\t(type solid)\n\t\t\t)`;

function footprint(p: PartSpec): string {
  const side = p.side ?? "F";
  const at = p.rot ? `(at ${p.x} ${p.y} ${p.rot})` : `(at ${p.x} ${p.y})`;
  const hw = p.w / 2;
  const hh = p.h / 2;
  const crt = [
    [-hw, -hh, hw, -hh],
    [hw, -hh, hw, hh],
    [hw, hh, -hw, hh],
    [-hw, hh, -hw, -hh],
  ]
    .map(([x1, y1, x2, y2]) => `\t\t(fp_line\n\t\t\t(start ${x1} ${y1})\n\t\t\t(end ${x2} ${y2})\n\t\t\t${stroke(0.05)}\n\t\t\t(layer "${side}.CrtYd")\n\t\t\t(uuid "${uuid()}")\n\t\t)`)
    .join("\n");
  const pads = (p.pads ?? [])
    .map((pad) =>
      pad.drill
        ? `\t\t(pad "${pad.n}" thru_hole circle\n\t\t\t(at ${pad.x} ${pad.y}${p.rot ? ` ${p.rot}` : ""})\n\t\t\t(size 1.6 1.6)\n\t\t\t(drill ${pad.drill})\n\t\t\t(layers "*.Cu" "*.Mask")\n\t\t\t(net "N${pad.n}")\n\t\t\t(uuid "${uuid()}")\n\t\t)`
        : `\t\t(pad "${pad.n}" smd roundrect\n\t\t\t(at ${pad.x} ${pad.y}${p.rot ? ` ${p.rot}` : ""})\n\t\t\t(size 1 1.5)\n\t\t\t(layers "${side}.Cu" "${side}.Mask" "${side}.Paste")\n\t\t\t(roundrect_rratio 0.25)\n\t\t\t(net "N${pad.n}")\n\t\t\t(uuid "${uuid()}")\n\t\t)`,
    )
    .join("\n");
  return `\t(footprint "fabswarm:Part"\n\t\t(layer "${side}.Cu")\n\t\t(uuid "${uuid()}")\n\t\t${at}\n\t\t(property "Reference" "${p.ref}"\n\t\t\t(at 0 -2 0)\n\t\t\t(layer "${side}.SilkS")\n\t\t\t(uuid "${uuid()}")\n\t\t\t(effects\n\t\t\t\t(font\n\t\t\t\t\t(size 1 1)\n\t\t\t\t\t(thickness 0.15)\n\t\t\t\t)\n\t\t\t)\n\t\t)\n\t\t(attr smd)\n${crt}\n${pads}\n\t\t(embedded_fonts no)\n\t)`;
}

export function boardText(opts: {
  w: number;
  h: number;
  parts: PartSpec[];
  tracks?: { x1: number; y1: number; x2: number; y2: number; width: number }[];
  vias?: { x: number; y: number; drill: number }[];
  outline?: "rect" | "lines";
}): string {
  const { w, h } = opts;
  const edge =
    opts.outline === "lines"
      ? [
          [0, 0, w, 0],
          [w, 0, w, h],
          [w, h, 0, h],
          [0, h, 0, 0],
        ]
          .map(([x1, y1, x2, y2]) => `\t(gr_line\n\t\t(start ${x1} ${y1})\n\t\t(end ${x2} ${y2})\n\t\t${stroke(0.1)}\n\t\t(layer "Edge.Cuts")\n\t\t(uuid "${uuid()}")\n\t)`)
          .join("\n")
      : `\t(gr_rect\n\t\t(start 0 0)\n\t\t(end ${w} ${h})\n\t\t${stroke(0.1)}\n\t\t(fill no)\n\t\t(layer "Edge.Cuts")\n\t\t(uuid "${uuid()}")\n\t)`;
  const tracks = (opts.tracks ?? [])
    .map((t) => `\t(segment\n\t\t(start ${t.x1} ${t.y1})\n\t\t(end ${t.x2} ${t.y2})\n\t\t(width ${t.width})\n\t\t(layer "B.Cu")\n\t\t(net "N1")\n\t\t(uuid "${uuid()}")\n\t)`)
    .join("\n");
  const vias = (opts.vias ?? [])
    .map((v) => `\t(via\n\t\t(at ${v.x} ${v.y})\n\t\t(size 1.2)\n\t\t(drill ${v.drill})\n\t\t(layers "F.Cu" "B.Cu")\n\t\t(net "N1")\n\t\t(uuid "${uuid()}")\n\t)`)
    .join("\n");
  return `(kicad_pcb\n\t(version 20260206)\n\t(generator "pcbnew")\n\t(generator_version "10.0")\n\t(general\n\t\t(thickness 1.6)\n\t)\n\t(paper "A4")\n\t(layers\n\t\t(0 "F.Cu" signal)\n\t\t(2 "B.Cu" signal)\n\t\t(25 "Edge.Cuts" user)\n\t)\n\t(net 0 "")\n${opts.parts.map(footprint).join("\n")}\n${edge}\n${tracks}\n${vias}\n)\n`;
}
