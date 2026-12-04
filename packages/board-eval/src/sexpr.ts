// A small reader for KiCad's S-expression files (.kicad_pcb). It keeps every atom as a string (quoted or not), so the
// board reader decides what is a number. No evaluation, no includes: a file is only data.

export type Atom = string;
export type SNode = Atom | SNode[];

export class SExprError extends Error {
  constructor(message: string) {
    super(`not a readable KiCad file: ${message}`);
    this.name = "SExprError";
  }
}

const MAX_DEPTH = 256; // KiCad nests about 10 deep; this only stops a hostile file from blowing the stack

export function parseSExpr(text: string): SNode[] {
  let i = 0;
  const n = text.length;
  const root: SNode[] = [];
  const stack: SNode[][] = [root];

  while (i < n) {
    const c = text[i]!;
    if (c === "(") {
      if (stack.length > MAX_DEPTH) throw new SExprError(`nested deeper than ${MAX_DEPTH}`);
      const list: SNode[] = [];
      stack.at(-1)!.push(list);
      stack.push(list);
      i++;
    } else if (c === ")") {
      if (stack.length === 1) throw new SExprError(`unbalanced ")" at ${i}`);
      stack.pop();
      i++;
    } else if (c === '"') {
      let s = "";
      i++;
      while (i < n && text[i] !== '"') {
        if (text[i] === "\\" && i + 1 < n) {
          const e = text[i + 1]!;
          s += e === "n" ? "\n" : e === "t" ? "\t" : e;
          i += 2;
        } else s += text[i++];
      }
      if (i >= n) throw new SExprError("unterminated string");
      i++; // closing quote
      stack.at(-1)!.push(s);
    } else if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else {
      let j = i;
      while (j < n && !" \t\r\n()\"".includes(text[j]!)) j++;
      stack.at(-1)!.push(text.slice(i, j));
      i = j;
    }
  }
  if (stack.length !== 1) throw new SExprError("unbalanced \"(\"");
  return root;
}

// Helpers over parsed lists: `(head ...)` children by head name.
export const isList = (x: SNode | undefined): x is SNode[] => Array.isArray(x);
export const head = (x: SNode): string | null => (isList(x) && typeof x[0] === "string" ? x[0] : null);
export const children = (x: SNode[], name: string): SNode[][] => x.filter((c): c is SNode[] => isList(c) && c[0] === name);
export const child = (x: SNode[], name: string): SNode[] | undefined => children(x, name)[0];
