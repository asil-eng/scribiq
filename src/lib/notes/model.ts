// Data model for the in-portal notebook (a simple GoodNotes replacement).
//
// Everything is stored in page units = PDF points (1/72 inch), with the
// origin at the top-left of the page and y pointing down. Using PDF points
// means exporting to a real PDF needs no unit conversion at all.

export type InkTool = "pen" | "highlighter";
// "laser" is a teaching pointer: a glowing trail that fades by itself and
// is never saved.
export type Tool = InkTool | "eraser" | "laser" | "shape" | "lasso";

// x, y in page units, pressure 0..1
export type Point = [number, number, number];

export interface Stroke {
  id: string;
  tool: InkTool;
  color: string;
  size: number;
  points: Point[];
  // true when drawn with a mouse/trackpad (no real pen pressure), so the
  // stroke shape is computed with simulated pressure instead.
  sim?: boolean;
  // true when snapped to a clean shape ("draw and hold") - drawn with an
  // even width and no smoothing, so corners stay sharp.
  shape?: boolean;
}

export type Pattern = "plain" | "lined" | "grid";
export type Orientation = "portrait" | "landscape";

export type PageBackground =
  | { kind: "blank"; pattern: Pattern; dark?: boolean }
  | { kind: "pdf"; docId: string; pageIndex: number };

// A pasted picture on a page. `blobId` points at the image file stored
// separately (storage.ts); copies of the same picture share it.
export interface PageImage {
  id: string;
  blobId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NotePage {
  id: string;
  width: number;
  height: number;
  background: PageBackground;
  strokes: Stroke[];
  images?: PageImage[];
}

export interface Notebook {
  version: 1;
  pages: NotePage[];
  // Imported PDFs by id -> original file name. The PDF bytes themselves
  // are stored separately (they're big; see storage.ts).
  pdfNames: Record<string, string>;
}

const A4_W = 595.28;
const A4_H = 841.89;

export function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function blankPage(pattern: Pattern, orientation: Orientation, dark = false): NotePage {
  const portrait = orientation === "portrait";
  return {
    id: newId(),
    width: portrait ? A4_W : A4_H,
    height: portrait ? A4_H : A4_W,
    background: { kind: "blank", pattern, ...(dark ? { dark: true } : {}) },
    strokes: [],
  };
}

export function newNotebook(): Notebook {
  return { version: 1, pages: [blankPage("plain", "portrait")], pdfNames: {} };
}
