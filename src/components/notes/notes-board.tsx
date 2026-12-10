"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  Circle,
  LassoSelect,
  Copy as CopyIcon,
  Scissors,
  Trash,
  Minus,
  Moon,
  Sun,
  MoveUpRight,
  Shapes,
  Square,
  Triangle,
  Ellipsis,
  Eraser,
  FilePlus,
  FileUp,
  Highlighter,
  PanelLeft,
  PenLine,
  Redo2,
  Share,
  Trash2,
  Undo2,
  Wand,
} from "lucide-react";
import {
  blankPage,
  newId,
  newNotebook,
  type InkTool,
  type Notebook,
  type NotePage,
  type PageBackground,
  type PageImage,
  type Pattern,
  type Point,
  type Stroke,
  type Tool,
} from "@/lib/notes/model";
import {
  PAPER_DARK,
  PAPER_LIGHT,
  distToSegment,
  drawLiveStroke,
  drawPattern,
  drawStrokes,
  inkColorFor,
  isDarkPage,
  pointInPolygon,
  strokeBounds,
  strokesHitByEraser,
} from "@/lib/notes/ink";
import { openPdf, pdfPageSizes, renderPdfPage } from "@/lib/notes/pdf-source";
import {
  loadImageBlob,
  loadNotebook,
  loadPdfBytes,
  saveImageBlob,
  saveNotebook,
  savePdfBytes,
  type StoredImage,
} from "@/lib/notes/storage";
import { exportNotebookPdf } from "@/lib/notes/export-pdf";
import { ExportDialog, ensureFolderAccess, type ExportChoice } from "@/components/notes/export-dialog";
import { ColorPicker } from "@/components/notes/color-picker";
import { PerfMeter, pinchStats } from "@/components/notes/perf-meter";
import {
  lineShape,
  makeShape,
  recognizeShape,
  shapeCenter,
  type DrawShapeKind,
  type ShapeKind,
} from "@/lib/notes/shapes";

// A simple handwriting notebook (GoodNotes-style) for teaching with a pen
// tablet. Built for low latency: the page you're writing on is three
// stacked canvases - background (paper / PDF page), finished ink, and the
// stroke currently being drawn - so each pen movement only redraws the one
// live stroke, never the whole page. Pen input uses every raw sample the
// tablet reports (coalesced events) plus the browser's predicted next
// points, so fast writing stays smooth and the ink keeps up with the pen.

type UndoEntry =
  | { kind: "add"; pageId: string; stroke: Stroke }
  | { kind: "addMany"; pageId: string; strokes: Stroke[] }
  | { kind: "erase"; pageId: string; removed: Array<{ stroke: Stroke; index: number }> }
  | { kind: "insertPages"; index: number; pages: NotePage[] }
  | { kind: "deletePage"; index: number; page: NotePage }
  | { kind: "background"; changes: Array<{ pageId: string; before: PageBackground; after: PageBackground }> }
  // Lasso moves/resizes, deletes, cuts and pastes: the page's strokes and
  // pictures before and after.
  | { kind: "items"; pageId: string; before: PageItems; after: PageItems };

type PageItems = { strokes: Stroke[]; images: PageImage[] };

// What the lasso has selected (on one page).
type Selection = { pageId: string; strokeIds: Set<string>; imageIds: Set<string> };
// A move/resize in progress: (x, y) -> (ax + (x - ax) * k + dx, ay + (y - ay) * k + dy).
type ItemTransform = { ax: number; ay: number; k: number; dx: number; dy: number };

const pdfSharpenTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Decoded pasted pictures, shared with the sidebar thumbnails.
const imageCache = new Map<string, ImageBitmap>();

function drawImages(ctx: CanvasRenderingContext2D, images: PageImage[] | undefined, skip?: Set<string>) {
  for (const im of images ?? []) {
    if (skip?.has(im.id)) continue;
    const bmp = imageCache.get(im.blobId);
    if (bmp) ctx.drawImage(bmp, im.x, im.y, im.w, im.h);
  }
}

function transformStroke(st: Stroke, t: ItemTransform): Stroke {
  return {
    ...st,
    id: st.id,
    size: st.size * t.k,
    points: st.points.map(([x, y, pr]) => [t.ax + (x - t.ax) * t.k + t.dx, t.ay + (y - t.ay) * t.k + t.dy, pr] as Point),
  };
}

function transformImage(im: PageImage, t: ItemTransform): PageImage {
  return { ...im, x: t.ax + (im.x - t.ax) * t.k + t.dx, y: t.ay + (im.y - t.ay) * t.k + t.dy, w: im.w * t.k, h: im.h * t.k };
}

const PEN_COLORS = ["#111111", "#1d4ed8", "#dc2626", "#15803d", "#7c3aed"];
const HL_COLORS = ["#facc15", "#4ade80", "#f472b6", "#60a5fa"];
// The last colour of each palette is a "slot" you can set to any colour
// with the colour picker; these are its starting colours.
const COLOR_PREFS_KEY = "notes-color-prefs-v2";
type ColorPrefs = { penSlot: string; hlSlot: string; custom: string[]; history: string[] };
const DEFAULT_COLOR_PREFS: ColorPrefs = {
  penSlot: PEN_COLORS[PEN_COLORS.length - 1],
  hlSlot: HL_COLORS[HL_COLORS.length - 1],
  custom: [],
  history: [],
};
const PEN_SIZES = [1.6, 2.6, 4.2];
const HL_SIZES = [10, 16, 24];
const ERASER_RADIUS = 9;
// Laser pointer, two kinds (neither is ever saved or exported):
//  - "fade": stays visible while you keep pointing (pen down, or picked
//    back up within LASER_HOLD_MS), then fades out quickly - a presenter's
//    laser, not a pen.
//  - "blink": stays on its page, pulsing, until you erase it (eraser tool
//    over it, or Esc clears all of them on the page).
const LASER_HOLD_MS = 350;
const LASER_FADEOUT_MS = 300;
const LASER_BLINK_PERIOD_MS = 750;
type LaserMode = "fade" | "blink";
// Space around the page: a small margin at the sides only - top and bottom
// the page runs right up to the toolbar and the window edge.
const PAD_X = 20;
const PAD_Y = 0;
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
// "Draw and hold": keep the pen still (still pressed) this long at the end
// of a stroke and it snaps to a clean shape.
const SHAPE_HOLD_MS = 500;
const SHAPE_STILL_RADIUS = 2.5;

type Slot = { page: NotePage; i: number; S: number; pw: number; ph: number; slotX: number; slotW: number };

type PointerState = {
  mode: "ink" | "erase" | "laser" | "shape" | "lasso" | "move" | "scale";
  pointerId: number;
  points: Point[];
  predicted: Point[];
  sim: boolean;
  tool: InkTool;
  color: string;
  size: number;
  eraserLast: [number, number];
  laserSeg: Array<[number, number]> | null;
  laserKind: LaserMode;
  snapped: boolean;
  holdAnchor: [number, number];
  holdTimer: ReturnType<typeof setTimeout> | null;
  // After snapping, while the pen stays down: the clean shape as snapped,
  // its centre, and where the pen was - moving away from the centre grows
  // the shape, moving towards it shrinks it (a line's end follows the pen).
  shapeBase: Array<[number, number]> | null;
  shapeKind: ShapeKind | null;
  shapeCenter: [number, number];
  shapeAnchor: [number, number];
  // Shapes tool: where the drag started, and the shape so far.
  dragStart: [number, number];
  dragPolys: Array<Array<[number, number]>>;
  // Lasso: the loop being drawn, or the move/resize being dragged.
  lasso: Array<[number, number]>;
  xf: ItemTransform | null;
  scaleFrom: [number, number];
  erased: Array<{ stroke: Stroke; index: number }>;
};

export function NotesBoard({
  storageKey,
  title,
  onBack,
  onSaved,
  onRename,
}: {
  storageKey: string;
  title: string;
  // Scribiq: back to the notebook library, tell it when the notebook was
  // saved (so "last edited" and page counts stay right), rename it.
  onBack?: () => void;
  onSaved?: (nb: Notebook) => void;
  onRename?: () => void;
}) {
  // The notebook is mutated in place while writing (fast - no copying of
  // every stroke on each pen lift); `notebook` state only changes when a
  // whole new notebook is loaded, and `rerender` refreshes the UI after
  // in-place edits. Event handlers read it through nbRef.
  const nbRef = useRef<Notebook | null>(null);
  const [notebook, setNotebook] = useState<Notebook | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((t) => t + 1), []);

  const [tool, setTool] = useState<Tool>("pen");
  const [penColor, setPenColor] = useState(PEN_COLORS[0]);
  const [penSize, setPenSize] = useState(PEN_SIZES[1]);
  const [hlColor, setHlColor] = useState(HL_COLORS[0]);
  const [hlSize, setHlSize] = useState(HL_SIZES[1]);
  const [newPattern, setNewPattern] = useState<Pattern>("plain");
  const [newDark, setNewDark] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [thumbVersions, setThumbVersions] = useState<Record<string, number>>({});
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  const [busy, setBusy] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [dpr, setDpr] = useState(1);
  const [menu, setMenu] = useState<"paper" | "more" | null>(null);
  const [laserMode, setLaserMode] = useState<LaserMode>("fade");
  const [shapeKind, setShapeKind] = useState<DrawShapeKind>("line");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Dark theme for the notebook's own UI (toolbar, sidebar, menus and the
  // area around the page). Separate from the paper colour, and remembered.
  const [uiDark, setUiDark] = useState(false);
  const selectionRef = useRef<Selection | null>(null);
  const [showPerf, setShowPerf] = useState(false);
  const canvasPixels = useCallback(() => {
    const c = inkRef.current;
    return c ? c.width * c.height * 3 : 0; // three stacked canvases
  }, []);
  const clipboardRef = useRef<PageItems | null>(null);
  // Last place the pen/mouse was over the current page (page units) -
  // pasted things go there.
  const lastPointerRef = useRef<{ pageId: string; x: number; y: number } | null>(null);
  // Where the Cut/Copy/Delete bar sits (CSS px), or null when nothing's selected.
  const [selBar, setSelBar] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    try {
      if (localStorage.getItem("notes-ui-theme") === "dark") setUiDark(true);
    } catch {}
  }, []);
  const toggleUiDark = () =>
    setUiDark((d) => {
      try {
        localStorage.setItem("notes-ui-theme", d ? "light" : "dark");
      } catch {}
      return !d;
    });
  const [colorPrefs, setColorPrefsState] = useState<ColorPrefs>(DEFAULT_COLOR_PREFS);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLOR_PREFS_KEY);
      if (saved) {
        setColorPrefsState({ ...DEFAULT_COLOR_PREFS, ...JSON.parse(saved) });
      } else {
        // Carry over saved/recent colours from the earlier 4th-slot version,
        // but start the (now last) slot on its own default colour.
        const old = localStorage.getItem("notes-color-prefs");
        if (old) {
          const o = JSON.parse(old) as Partial<ColorPrefs>;
          setColorPrefsState({ ...DEFAULT_COLOR_PREFS, custom: o.custom ?? [], history: o.history ?? [] });
        }
      }
    } catch {}
  }, []);
  const setColorPrefs = (update: (p: ColorPrefs) => ColorPrefs) =>
    setColorPrefsState((prev) => {
      const next = update(prev);
      try {
        localStorage.setItem(COLOR_PREFS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });

  const undoRef = useRef<UndoEntry[]>([]);
  const redoRef = useRef<UndoEntry[]>([]);
  const pdfBytesRef = useRef(new Map<string, Uint8Array>());
  const stageRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pointerRef = useRef<PointerState | null>(null);
  const hoverRef = useRef<[number, number] | null>(null);
  const laserRef = useRef<{
    fade: Array<Array<[number, number]>>;
    fadeAt: number | null;
    blink: Map<string, Array<Array<[number, number]>>>;
  }>({ fade: [], fadeAt: null, blink: new Map() });
  const liveFrameRef = useRef<number | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const thumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyThumbsRef = useRef(new Set<string>());
  // Zoom & pan: page drawn at (fit scale x zoom), with its top-left corner
  // at (ox, oy) CSS px inside the writing area. Kept in a ref so pinching
  // and scrolling redraw straight away without re-rendering React.
  const viewRef = useRef({ zoom: 1 });
  // Pages sit side by side in a real horizontally scrolling strip that
  // Chrome scrolls and snaps natively (so swipes follow the fingers exactly,
  // with the system's own momentum and finger-lift detection). The canvases
  // stay pinned over the visible area and draw whatever the strip shows.
  const contentRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<{ slots: Slot[]; totalW: number; totalH: number }>({ slots: [], totalW: 0, totalH: 0 });
  const lastScrollAtRef = useRef(0);
  // The strip only ever holds the current page and its two neighbours, so a
  // swipe (however hard) can only reach the next or previous page. It's
  // rebuilt around the new page once a swipe has settled.
  const windowCenterRef = useRef(0);
  const redrawFrameRef = useRef<number | null>(null);
  const pdfImagesRef = useRef(new Map<string, { img: HTMLCanvasElement; scale: number }>());

  const pages = notebook?.pages ?? [];
  const safeIndex = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const page: NotePage | undefined = pages[safeIndex];

  const scale = page
    ? Math.max(
        0.1,
        Math.min(
          (stageSize.w - PAD_X * 2) / page.width,
          (stageSize.h - PAD_Y * 2) / page.height
        )
      )
    : 1;

  // Latest values for the native pointer handlers (attached once).
  // `scale` above is the "fit the whole page" scale; zoom multiplies it.
  const stageW = stageSize.w;
  const stageH = stageSize.h;
  const index = safeIndex;
  const live = useRef({ page, pages, index, scale, dpr, tool, penColor, penSize, hlColor, hlSize, laserMode, shapeKind, stageW, stageH, uiDark });
  useLayoutEffect(() => {
    live.current = { page, pages, index, scale, dpr, tool, penColor, penSize, hlColor, hlSize, laserMode, shapeKind, stageW, stageH, uiDark };
  });



  // Each page's slot in the strip: as wide as the writing area, or wider
  // when the page is zoomed past it (then you scroll around inside it).
  const computeLayout = useCallback((zoom: number) => {
    const { pages: all, stageW: W, stageH: H } = live.current;
    const center = Math.max(0, Math.min(all.length - 1, windowCenterRef.current));
    const lo = Math.max(0, center - 1);
    const nearby = all.slice(lo, Math.min(all.length, center + 2));
    let x = 0;
    let totalH = H;
    const slots: Slot[] = nearby.map((pg, k) => {
      const i = lo + k;
      const fit = Math.max(0.1, Math.min((W - PAD_X * 2) / pg.width, (H - PAD_Y * 2) / pg.height));
      const S = fit * zoom;
      const pw = pg.width * S;
      const ph = pg.height * S;
      const slotW = Math.max(W, pw + PAD_X * 2);
      const slot = { page: pg, i, S, pw, ph, slotX: x, slotW };
      x += slotW;
      totalH = Math.max(totalH, ph + PAD_Y * 2);
      return slot;
    });
    return { slots, totalW: x, totalH };
  }, []);

  // Applies the layout to the scrolling strip: its size and one snap point
  // per page.
  const syncStrip = useCallback(() => {
    const content = contentRef.current;
    if (!content) return;
    const layout = computeLayout(viewRef.current.zoom);
    layoutRef.current = layout;
    content.style.width = `${layout.totalW}px`;
    content.style.height = `${layout.totalH}px`;
    const holder = content.querySelector<HTMLDivElement>("[data-snaps]");
    if (!holder) return;
    while (holder.children.length > layout.slots.length) holder.lastChild!.remove();
    while (holder.children.length < layout.slots.length) {
      const d = document.createElement("div");
      d.style.position = "absolute";
      d.style.top = "0";
      d.style.height = "1px";
      d.style.scrollSnapAlign = "start";
      d.style.scrollSnapStop = "always";
      holder.appendChild(d);
    }
    layout.slots.forEach((sl, i) => {
      const d = holder.children[i] as HTMLDivElement;
      d.style.left = `${sl.slotX}px`;
      d.style.width = `${sl.slotW}px`;
    });
  }, [computeLayout]);

  const slotOf = useCallback((i: number) => layoutRef.current.slots.find((sl) => sl.i === i), []);

  // Free pinch-zoom: while a pinch is in progress the current page is placed
  // here - anchored under the fingers - instead of by the scrolling strip
  // (whose snapping and edge limits made pinching jumpy). When the pinch
  // pauses it settles into the strip.
  const pinchRef = useRef<{ ox: number; oy: number; S: number } | null>(null);

  // Where a page is on screen right now (CSS px), given the strip's scroll.
  const placementOf = useCallback((slot: Slot) => {
    if (pinchRef.current && slot.i === live.current.index) return pinchRef.current;
    const el = stageRef.current;
    const { stageH: H } = live.current;
    const sl = el?.scrollLeft ?? 0;
    const st = el?.scrollTop ?? 0;
    const ox = slot.slotX - sl + (slot.slotW - slot.pw) / 2;
    const oy =
      slot.ph + PAD_Y * 2 <= H
        ? (H - slot.ph) / 2
        : PAD_Y - Math.min(st, slot.ph + PAD_Y * 2 - H);
    return { ox, oy, S: slot.S };
  }, []);

  const currentPlacement = useCallback(() => {
    const slot = slotOf(live.current.index);
    return slot ? placementOf(slot) : { ox: 0, oy: 0, S: 1 };
  }, [placementOf, slotOf]);

  const applyView = useCallback(
    (ctx: CanvasRenderingContext2D) => {
      const { dpr: d } = live.current;
      const { ox, oy, S } = currentPlacement();
      ctx.setTransform(S * d, 0, 0, S * d, ox * d, oy * d);
    },
    [currentPlacement]
  );

  // Pages currently (even partly) on screen.
  const visiblePages = useCallback((): Array<{ page: NotePage; ox: number; oy: number; S: number }> => {
    const el = stageRef.current;
    const W = live.current.stageW;
    const sl = el?.scrollLeft ?? 0;
    const out: Array<{ page: NotePage; ox: number; oy: number; S: number }> = [];
    if (pinchRef.current) {
      const cur = layoutRef.current.slots.find((x) => x.i === live.current.index);
      return cur ? [{ page: cur.page, ...pinchRef.current }] : out;
    }
    for (const slot of layoutRef.current.slots) {
      if (slot.slotX + slot.slotW <= sl || slot.slotX >= sl + W) continue;
      out.push({ page: slot.page, ...placementOf(slot) });
    }
    return out;
  }, [placementOf]);

  // Which page is in the middle of the screen.
  const indexFromScroll = useCallback(() => {
    const el = stageRef.current;
    const mid = (el?.scrollLeft ?? 0) + live.current.stageW / 2;
    const slots = layoutRef.current.slots;
    const found = slots.find((sl) => mid >= sl.slotX && mid < sl.slotX + sl.slotW) ?? slots[slots.length - 1];
    return found ? found.i : 0;
  }, []);

  // ---------- loading & saving ----------

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let nb: Notebook | undefined;
      try {
        nb = await loadNotebook(storageKey);
      } catch {
        nb = undefined;
      }
      nb ??= newNotebook();
      for (const docId of Object.keys(nb.pdfNames)) {
        const bytes = await loadPdfBytes(docId).catch(() => undefined);
        if (bytes) {
          pdfBytesRef.current.set(docId, bytes);
          void openPdf(docId, bytes);
        }
      }
      if (cancelled) return;
      nbRef.current = nb;
      setNotebook(nb);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  const onSavedRef = useRef(onSaved);
  useLayoutEffect(() => {
    onSavedRef.current = onSaved;
  });
  const saveNow = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const nb = nbRef.current;
    if (!nb) return;
    saveNotebook(storageKey, nb)
      .then(() => {
        setSaveState("saved");
        onSavedRef.current?.(nb);
      })
      .catch(() => setSaveState("error"));
  }, [storageKey]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSaveState("saving");
    saveTimerRef.current = setTimeout(saveNow, 400);
  }, [saveNow]);

  // Closing, refreshing or switching away from the tab: save straight away
  // instead of waiting for the short delay, so the last stroke isn't lost.
  useEffect(() => {
    const flush = () => {
      if (saveTimerRef.current) saveNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [saveNow]);

  const markChanged = useCallback(
    (pageId?: string) => {
      if (pageId) dirtyThumbsRef.current.add(pageId);
      if (thumbTimerRef.current) clearTimeout(thumbTimerRef.current);
      thumbTimerRef.current = setTimeout(() => {
        const ids = [...dirtyThumbsRef.current];
        dirtyThumbsRef.current.clear();
        setThumbVersions((v) => {
          const next = { ...v };
          for (const id of ids) next[id] = (next[id] ?? 0) + 1;
          return next;
        });
      }, 350);
      scheduleSave();
    },
    [scheduleSave]
  );

  // ---------- sizing ----------

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setStageSize({ w: entry.contentRect.width, h: entry.contentRect.height });
      setDpr(window.devicePixelRatio || 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [loaded]);

  // ---------- rendering ----------

  const renderInk = useCallback(() => {
    const canvas = inkRef.current;
    if (!canvas) return;
    const { dpr: d } = live.current;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const { page: p, ox, oy, S } of visiblePages()) {
      ctx.setTransform(S * d, 0, 0, S * d, ox * d, oy * d);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, p.width, p.height);
      ctx.clip();
      const sel = selectionRef.current;
      const dragging = pointerRef.current?.xf && sel?.pageId === p.id ? sel : null;
      drawImages(ctx, p.images, dragging?.imageIds);
      drawStrokes(ctx, dragging ? p.strokes.filter((st) => !dragging.strokeIds.has(st.id)) : p.strokes, isDarkPage(p));
      ctx.restore();
    }
  }, [visiblePages]);

  const bgRepaintRef = useRef(() => {});
  const renderBg = useCallback(() => {
    const canvas = bgRef.current;
    if (!canvas) return;
    const { dpr: d } = live.current;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const { page: p, ox, oy, S } of visiblePages()) {
      ctx.setTransform(S * d, 0, 0, S * d, ox * d, oy * d);
      // Paper with a thin edge. (A blurred shadow looked similar but is
      // slow to redraw on every frame of a swipe.)
      ctx.fillStyle = isDarkPage(p) ? PAPER_DARK : PAPER_LIGHT;
      ctx.fillRect(0, 0, p.width, p.height);
      ctx.lineWidth = 1 / S;
      ctx.strokeStyle = live.current.uiDark ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.14)";
      ctx.strokeRect(0, 0, p.width, p.height);
      if (p.background.kind === "blank") {
        drawPattern(ctx, p);
        continue;
      }
      // Imported PDF page: draw the sharpest render we already have right
      // away, and if zooming in needs a sharper one, render it and repaint.
      const { docId, pageIndex: idx } = p.background;
      const key = `${docId}:${idx}`;
      const want = Math.min(5, Math.ceil(S * d * 2) / 2);
      const have = pdfImagesRef.current.get(key);
      if (have) ctx.drawImage(have.img, 0, 0, p.width, p.height);
      if (!have || have.scale < want) {
        const sharpen = () =>
          renderPdfPage(docId, idx, want)
            ?.then((img) => {
              const cur = pdfImagesRef.current.get(key);
              if (!cur || cur.scale < want) {
                pdfImagesRef.current.set(key, { img, scale: want });
                bgRepaintRef.current();
              }
            })
            .catch(() => {});
        // Nothing to show yet: render now. Already showing a softer
        // version (mid-zoom): only re-render sharply once zooming has
        // paused - rendering a big PDF page on every zoom step is slow.
        if (!have) void sharpen();
        else {
          const t = pdfSharpenTimers.get(key);
          if (t) clearTimeout(t);
          pdfSharpenTimers.set(
            key,
            setTimeout(() => {
              pdfSharpenTimers.delete(key);
              void sharpen();
            }, 220)
          );
        }
      }
    }
  }, [visiblePages]);
  useLayoutEffect(() => {
    bgRepaintRef.current = renderBg;
  });

  // Box around the selection (page units), optionally as moved/resized.
  const selectionBoundsRef = useRef(
    (pg: NotePage, sel: Selection, xf: ItemTransform | null): [number, number, number, number] | null => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const st of pg.strokes) {
        if (!sel.strokeIds.has(st.id)) continue;
        const [a, b, c, d] = strokeBounds(st);
        minX = Math.min(minX, a);
        minY = Math.min(minY, b);
        maxX = Math.max(maxX, c);
        maxY = Math.max(maxY, d);
      }
      for (const im of pg.images ?? []) {
        if (!sel.imageIds.has(im.id)) continue;
        minX = Math.min(minX, im.x);
        minY = Math.min(minY, im.y);
        maxX = Math.max(maxX, im.x + im.w);
        maxY = Math.max(maxY, im.y + im.h);
      }
      if (!isFinite(minX)) return null;
      const pad = 4;
      const box: [number, number, number, number] = [minX - pad, minY - pad, maxX + pad, maxY + pad];
      if (!xf) return box;
      const f = (x: number, y: number) => [xf.ax + (x - xf.ax) * xf.k + xf.dx, xf.ay + (y - xf.ay) * xf.k + xf.dy];
      const [x0, y0] = f(box[0], box[1]);
      const [x1, y1] = f(box[2], box[3]);
      return [x0, y0, x1, y1];
    }
  );

  const drawLive = useCallback(function frame() {
    liveFrameRef.current = null;
    const canvas = liveRef.current;
    const { dpr: d, tool: t, page: curPage } = live.current;
    if (!canvas) return;
    const s = live.current.scale * viewRef.current.zoom;
    const dark = curPage ? isDarkPage(curPage) : false;
    const ctx = canvas.getContext("2d", { desynchronized: true })!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    applyView(ctx);
    const ps = pointerRef.current;
    if (ps?.mode === "ink") {
      const c = inkColorFor(ps.color, dark);
      if (ps.snapped) drawLiveStroke(ctx, ps.points, ps.tool, c, ps.size, false, true);
      else drawLiveStroke(ctx, ps.points.concat(ps.predicted), ps.tool, c, ps.size, ps.sim);
    }
    if (ps?.mode === "shape") {
      for (const poly of ps.dragPolys) {
        drawLiveStroke(ctx, poly.map(([x, y]) => [x, y, 0.5] as Point), "pen", inkColorFor(ps.color, dark), ps.size, false, true);
      }
    }
    // Lasso: the loop being drawn, then the selection's box and handles
    // (and the selected items themselves while they're being dragged).
    if (ps?.mode === "lasso" && ps.lasso.length > 1) {
      ctx.save();
      ctx.lineWidth = 1.5 / s;
      ctx.setLineDash([6 / s, 4 / s]);
      ctx.strokeStyle = "#3b82f6";
      ctx.fillStyle = "rgba(59, 130, 246, 0.06)";
      ctx.beginPath();
      ps.lasso.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    const sel = selectionRef.current;
    if (sel && curPage && sel.pageId === curPage.id) {
      const xf = ps?.xf ?? null;
      if (xf) {
        ctx.save();
        ctx.transform(xf.k, 0, 0, xf.k, xf.ax - xf.ax * xf.k + xf.dx, xf.ay - xf.ay * xf.k + xf.dy);
        drawImages(ctx, (curPage.images ?? []).filter((im) => sel.imageIds.has(im.id)));
        drawStrokes(ctx, curPage.strokes.filter((st) => sel.strokeIds.has(st.id)), dark);
        ctx.restore();
      }
      const b = selectionBoundsRef.current(curPage, sel, xf);
      if (b) {
        ctx.save();
        ctx.lineWidth = 1.5 / s;
        ctx.setLineDash([6 / s, 4 / s]);
        ctx.strokeStyle = "#3b82f6";
        ctx.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        ctx.setLineDash([]);
        const hs = 9 / s;
        ctx.fillStyle = "#ffffff";
        for (const [hx, hy] of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) {
          ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
          ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
        }
        ctx.restore();
      }
    }

    const hover = hoverRef.current;
    if (hover && (ps?.mode === "erase" || (!ps && t === "eraser"))) {
      ctx.lineWidth = 1 / s;
      ctx.strokeStyle = dark ? "#aaa" : "#555";
      ctx.beginPath();
      ctx.arc(hover[0], hover[1], ERASER_RADIUS / viewRef.current.zoom, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Laser pointer: a neon tube - wide red glow, red line, bright core.
    const laser = laserRef.current;
    const now = performance.now();
    let fadeAlpha = 1;
    if (!(ps?.mode === "laser" && ps.laserKind === "fade") && laser.fadeAt !== null && now > laser.fadeAt) {
      fadeAlpha = 1 - (now - laser.fadeAt) / LASER_FADEOUT_MS;
      if (fadeAlpha <= 0) {
        laser.fade = [];
        laser.fadeAt = null;
      }
    }
    if (laser.fade.length > 0) drawNeon(ctx, laserPath(laser.fade), fadeAlpha, d);
    const blinking = live.current.page ? laser.blink.get(live.current.page.id) : undefined;
    if (blinking && blinking.length > 0) {
      drawNeon(ctx, laserPath(blinking), 0.6 + 0.4 * Math.cos((2 * Math.PI * now) / LASER_BLINK_PERIOD_MS), d);
    }
    if (hover && (ps?.mode === "laser" || (!ps && t === "laser"))) {
      const dot = new Path2D();
      dot.arc(hover[0], hover[1], 3.4, 0, Math.PI * 2);
      ctx.save();
      ctx.shadowColor = "rgba(255, 40, 40, 1)";
      ctx.shadowBlur = 14 * d;
      ctx.fillStyle = "rgb(255, 60, 60)";
      ctx.fill(dot);
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgb(255, 235, 235)";
      ctx.beginPath();
      ctx.arc(hover[0], hover[1], 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (laser.fade.length > 0 || (blinking && blinking.length > 0)) {
      liveFrameRef.current = requestAnimationFrame(frame);
    }
  }, [applyView]);

  const scheduleLive = useCallback(() => {
    if (liveFrameRef.current == null) liveFrameRef.current = requestAnimationFrame(drawLive);
  }, [drawLive]);

  const pageId = page?.id;
  const pdfBgKey = page?.background.kind === "pdf" ? `${page.background.docId}:${page.background.pageIndex}` : "";

  const redrawAll = useCallback(() => {
    if (redrawFrameRef.current != null) return;
    redrawFrameRef.current = requestAnimationFrame(() => {
      redrawFrameRef.current = null;
      renderBg();
      renderInk();
      scheduleLive();
    });
  }, [renderBg, renderInk, scheduleLive]);

  const updateSelBar = useCallback(() => {
    const sel = selectionRef.current;
    const pg = live.current.page;
    const b = sel && pg && sel.pageId === pg.id && !pointerRef.current?.xf ? selectionBoundsRef.current(pg, sel, null) : null;
    if (!b) {
      setSelBar((prev) => (prev ? null : prev));
      return;
    }
    const { ox, oy, S } = currentPlacement();
    const x = Math.round(ox + ((b[0] + b[2]) / 2) * S);
    const y = Math.round(Math.max(8, oy + b[1] * S - 46));
    setSelBar((prev) => (prev && prev.x === x && prev.y === y ? prev : { x, y }));
  }, [currentPlacement]);

  const renderAll = useCallback(() => {
    renderBg();
    renderInk();
    if (liveFrameRef.current != null) cancelAnimationFrame(liveFrameRef.current);
    drawLive();
    updateSelBar();
  }, [renderBg, renderInk, drawLive, updateSelBar]);

  const scrollToPage = useCallback(
    (i: number, smooth = false) => {
      const el = stageRef.current;
      if (!el) return;
      // Not next to the current page (e.g. picked in the sidebar): rebuild
      // the strip around it and jump straight there.
      if (!slotOf(i)) {
        windowCenterRef.current = i;
        syncStrip();
        smooth = false;
      }
      const slot = slotOf(i);
      if (!slot) return;
      el.scrollTo({ left: slot.slotX, behavior: smooth ? "smooth" : "instant" });
    },
    [slotOf, syncStrip]
  );

  // After a swipe settles on a new page, re-centre the strip on it (same
  // spot on screen, so nothing visibly moves).
  const recenterStrip = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const i = indexFromScroll();
    if (i === windowCenterRef.current) return;
    const before = slotOf(i);
    const within = before ? el.scrollLeft - before.slotX : 0;
    windowCenterRef.current = i;
    syncStrip();
    const after = slotOf(i);
    if (after) el.scrollLeft = after.slotX + within;
  }, [indexFromScroll, slotOf, syncStrip]);

  // Canvases always cover the visible writing area; the strip is resized
  // whenever the window or any page's size changes.
  const sizesKey = pages.map((p) => `${p.id}:${Math.round(p.width)}x${Math.round(p.height)}`).join(",");
  useLayoutEffect(() => {
    for (const c of [bgRef.current, inkRef.current, liveRef.current]) {
      if (!c) continue;
      c.width = Math.max(1, Math.round(stageW * dpr));
      c.height = Math.max(1, Math.round(stageH * dpr));
      c.style.width = `${stageW}px`;
      c.style.height = `${stageH}px`;
    }
    windowCenterRef.current = live.current.index;
    syncStrip();
    scrollToPage(live.current.index);
    renderAll();
  }, [stageW, stageH, dpr, sizesKey, syncStrip, scrollToPage, renderAll]);

  // Page chosen some other way (sidebar, new page, undo...): jump there.
  // Zoom stays the same, so flipping through pages feels continuous.
  useLayoutEffect(() => {
    if (!pageId) return;
    if (indexFromScroll() !== safeIndex) scrollToPage(safeIndex);
    renderAll();
  }, [pageId, safeIndex, pdfBgKey, indexFromScroll, scrollToPage, renderAll]);

  // Zoom by `factor` keeping the point (mx, my) - CSS px in the writing
  // area - fixed under the cursor/pen.
  const zoomLabelFrameRef = useRef<number | null>(null);
  const pinchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinchSettlingRef = useRef(false);

  // Pinch paused: lay the strip out for the new zoom, scroll it so the page
  // stays where the pinch left it, and - only if that's past the page's
  // edges - slide it gently into place.
  const settlePinch = useCallback(() => {
    if (pinchTimerRef.current) clearTimeout(pinchTimerRef.current);
    pinchTimerRef.current = null;
    const el = stageRef.current;
    const from = pinchRef.current;
    if (!el || !from || pinchSettlingRef.current) return;
    pinchSettlingRef.current = true;
    const i = live.current.index;
    const { stageW: W, stageH: H } = live.current;
    pinchStats.settles++;
    syncStrip();
    const slot = slotOf(i);
    if (slot) {
      const left = slot.slotX + (slot.slotW - slot.pw) / 2 - from.ox;
      el.scrollLeft = Math.max(slot.slotX, Math.min(slot.slotX + slot.slotW - W, left));
      el.scrollTop = slot.ph + PAD_Y * 2 <= H ? 0 : Math.max(0, Math.min(slot.ph + PAD_Y * 2 - H, PAD_Y - from.oy));
    }
    pinchRef.current = null;
    const to = slot ? placementOf(slot) : from;
    const finish = () => {
      pinchRef.current = null;
      pinchSettlingRef.current = false;
      renderAll();
    };
    if (Math.abs(to.ox - from.ox) + Math.abs(to.oy - from.oy) < 0.5) {
      finish();
      return;
    }
    const t0 = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / 180);
      const e = 1 - (1 - t) ** 3;
      pinchRef.current = { ox: from.ox + (to.ox - from.ox) * e, oy: from.oy + (to.oy - from.oy) * e, S: to.S };
      renderAll();
      if (t < 1) requestAnimationFrame(step);
      else finish();
    };
    pinchRef.current = from;
    requestAnimationFrame(step);
  }, [placementOf, renderAll, slotOf, syncStrip]);

  // Zoom by `factor` keeping the point (mx, my) - CSS px in the writing
  // area - exactly under the fingers/cursor.
  const zoomAt = useCallback(
    (mx: number, my: number, factor: number) => {
      const i = live.current.index;
      const slot = slotOf(i);
      if (!slot) return;
      if (pinchSettlingRef.current) {
        // A settle slide was running: finish it instantly and carry on.
        pinchSettlingRef.current = false;
      }
      const cur = placementOf(slot);
      const px = (mx - cur.ox) / cur.S;
      const py = (my - cur.oy) / cur.S;
      const oldZoom = viewRef.current.zoom;
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldZoom * factor));
      viewRef.current.zoom = zoom;
      const S = (cur.S / oldZoom) * zoom;
      // Follow the fingers, but within the same limits scrolling has: a page
      // narrower/shorter than the screen stays centred that way, a bigger
      // one can't be pulled past its edges. Then nothing has to slide back
      // when the pinch ends (that slide-back looked like the zoom jumping).
      const { stageW: W, stageH: H } = live.current;
      const pw = slot.page.width * S;
      const ph = slot.page.height * S;
      const ox = pw + PAD_X * 2 <= W ? (W - pw) / 2 : Math.min(PAD_X, Math.max(W - pw - PAD_X, mx - px * S));
      const oy = ph + PAD_Y * 2 <= H ? (H - ph) / 2 : Math.min(PAD_Y, Math.max(H - ph - PAD_Y, my - py * S));
      pinchRef.current = { ox, oy, S };
      // The % label in the toolbar is React state: update it at most once
      // per frame so pinching doesn't re-render the whole notebook UI on
      // every tiny zoom step.
      if (zoomLabelFrameRef.current == null) {
        zoomLabelFrameRef.current = requestAnimationFrame(() => {
          zoomLabelFrameRef.current = null;
          setZoomPct(Math.round(viewRef.current.zoom * 100));
        });
      }
      renderAll();
      if (pinchTimerRef.current) clearTimeout(pinchTimerRef.current);
      // Settle only once the pinch has really stopped. Settling re-lays-out
      // the scrolling strip, and doing that at every tiny pause made Chrome
      // hold back (bundle) the pinch events that followed - ~2 a second on a
      // real Mac trackpad, so the zoom jumped.
      pinchTimerRef.current = setTimeout(settlePinch, 400);
    },
    [placementOf, renderAll, slotOf, settlePinch]
  );

  // Page edge colour depends on the theme.
  useEffect(() => {
    renderAll();
  }, [uiDark, renderAll]);

  const resetZoom = useCallback(() => {
    if (pinchTimerRef.current) clearTimeout(pinchTimerRef.current);
    pinchTimerRef.current = null;
    pinchRef.current = null;
    viewRef.current.zoom = 1;
    syncStrip();
    const el = stageRef.current;
    if (el) el.scrollTop = 0;
    scrollToPage(live.current.index);
    setZoomPct(100);
    renderAll();
  }, [syncStrip, scrollToPage, renderAll]);

  const flipPageRef = useRef<(dir: 1 | -1) => void>(() => {});

  // Chrome treats a sideways two-finger swipe as "go back/forward a page";
  // switch that off while the notebook is open.
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prev = [html.style.overscrollBehaviorX, body.style.overscrollBehaviorX];
    html.style.overscrollBehaviorX = "none";
    body.style.overscrollBehaviorX = "none";
    return () => {
      html.style.overscrollBehaviorX = prev[0];
      body.style.overscrollBehaviorX = prev[1];
    };
  }, []);

  // The strip scrolled (swipe, momentum, snapping, panning a zoomed page):
  // redraw once per frame and track which page is now in the middle.
  const scrollFrameRef = useRef<number | null>(null);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const hasScrollEnd = "onscrollend" in window;
    // When zoomed in, pages are wider than the screen and the strip can
    // stop straddling two pages. Never leave it there: slide to whichever
    // page fills more of the screen (its edge lined up with the screen's).
    const alignToOnePage = () => {
      const W = live.current.stageW;
      const sl = el.scrollLeft;
      for (const slot of layoutRef.current.slots) {
        const end = slot.slotX + slot.slotW;
        if (end > sl + 1 && end < sl + W - 1) {
          const target = end - sl > W / 2 ? end - W : end;
          el.scrollTo({ left: target, behavior: "smooth" });
          return true;
        }
      }
      return false;
    };
    const onSettled = () => {
      if (alignToOnePage()) return; // settles again once that slide ends
      recenterStrip();
      renderAll();
    };
    const onScroll = () => {
      lastScrollAtRef.current = performance.now();
      pinchStats.scrolls++;
      // Started scrolling straight after pinching: settle the zoom first.
      if (pinchRef.current && !pinchSettlingRef.current) settlePinch();
      if (!hasScrollEnd) {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(onSettled, 200);
      }
      if (scrollFrameRef.current != null) return;
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        renderAll();
        const i = indexFromScroll();
        if (i !== live.current.index) setPageIndex(i);
      });
    };
    // Pinch (ctrl+wheel in Chrome) zooms the page, never the browser. Any
    // other scrolling is left to Chrome's native, finger-accurate scrolling.
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const now = performance.now();
      if (pinchStats.lastAt) pinchStats.maxGapMs = Math.max(pinchStats.maxGapMs, Math.min(now - pinchStats.lastAt, 999));
      pinchStats.lastAt = now;
      pinchStats.events++;
      pinchStats.totalDelta += e.deltaY;
      const rect = el.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
    };
    const stopGesture = (e: Event) => e.preventDefault(); // Safari pinch
    el.addEventListener("scroll", onScroll, { passive: true });
    if (hasScrollEnd) el.addEventListener("scrollend", onSettled);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", stopGesture);
    el.addEventListener("gesturechange", stopGesture);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("scrollend", onSettled);
      if (settleTimer) clearTimeout(settleTimer);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", stopGesture);
      el.removeEventListener("gesturechange", stopGesture);
    };
  }, [loaded, zoomAt, renderAll, indexFromScroll, recenterStrip, settlePinch]);

  // ---------- pen input ----------

  useEffect(() => {
    const canvas = liveRef.current;
    // Pen/mouse input arrives on the (invisible) scrolling layer that sits
    // on top of the canvases; positions are measured against the canvas,
    // which covers exactly the same area.
    const target = stageRef.current;
    if (!canvas || !target) return;

    const toPage = (e: PointerEvent): Point => {
      const rect = canvas.getBoundingClientRect();
      const { ox, oy, S: s } = currentPlacement();
      let pressure = e.pressure;
      if (e.pointerType !== "pen" || pressure === 0) pressure = 0.5;
      return [(e.clientX - rect.left - ox) / s, (e.clientY - rect.top - oy) / s, pressure];
    };

    const eraseBetween = (ps: PointerState, a: [number, number], b: [number, number]) => {
      const p = live.current.page;
      if (!p) return;
      // Blinking laser drawings on this page are erased like ink.
      const blinking = laserRef.current.blink.get(p.id);
      if (blinking?.length) {
        const kept = blinking.filter(
          (seg) => !seg.some(([x, y]) => distToSegment(x, y, a[0], a[1], b[0], b[1]) <= ERASER_RADIUS / viewRef.current.zoom + 2)
        );
        if (kept.length !== blinking.length) {
          laserRef.current.blink.set(p.id, kept);
          scheduleLive();
        }
      }
      const hits = strokesHitByEraser(p.strokes, a, b, ERASER_RADIUS / viewRef.current.zoom);
      if (hits.size === 0) return;
      for (let i = p.strokes.length - 1; i >= 0; i--) {
        if (hits.has(p.strokes[i].id)) {
          ps.erased.push({ stroke: p.strokes[i], index: i });
          p.strokes.splice(i, 1);
        }
      }
      renderInk();
    };

    // Restarts the "held still" countdown; when it runs out with the pen
    // still down, the stroke is replaced by the recognised clean shape.
    const armShapeHold = (ps: PointerState) => {
      if (ps.holdTimer) clearTimeout(ps.holdTimer);
      ps.holdTimer = setTimeout(() => {
        ps.holdTimer = null;
        if (pointerRef.current !== ps || ps.snapped || ps.points.length < 6) return;
        const shape = recognizeShape(ps.points);
        if (!shape) return;
        ps.points = shape.points.map(([x, y]) => [x, y, 0.5] as Point);
        ps.predicted = [];
        ps.snapped = true;
        ps.shapeBase = shape.points;
        ps.shapeKind = shape.kind;
        ps.shapeCenter = shapeCenter(shape.points);
        ps.shapeAnchor = [...ps.holdAnchor];
        scheduleLive();
      }, SHAPE_HOLD_MS);
    };

    const resizeSnapped = (ps: PointerState, pt: Point) => {
      const base = ps.shapeBase!;
      if (ps.shapeKind === "line") {
        ps.points = lineShape(base[0], [pt[0], pt[1]]).map(([x, y]) => [x, y, 0.5] as Point);
        return;
      }
      const [cx, cy] = ps.shapeCenter;
      const from = Math.hypot(ps.shapeAnchor[0] - cx, ps.shapeAnchor[1] - cy);
      const to = Math.hypot(pt[0] - cx, pt[1] - cy);
      const k = from < 4 ? 1 : Math.max(0.05, to / from);
      ps.points = base.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k, 0.5] as Point);
    };

    const onDown = (e: PointerEvent) => {
      if (pointerRef.current) return;
      // Pages still sliding from a swipe: don't start a stroke mid-motion.
      if (performance.now() - lastScrollAtRef.current < 120) return;
      const isEraserEnd = e.pointerType === "pen" && (e.button === 5 || (e.buttons & 32) !== 0);
      if (e.button !== 0 && !isEraserEnd) return;
      const { tool: t, penColor: pc, penSize: psz, hlColor: hc, hlSize: hsz, page: p } = live.current;
      if (!p) return;
      e.preventDefault();
      target.setPointerCapture(e.pointerId);
      const pt = toPage(e);
      const erase = isEraserEnd || t === "eraser";
      // Lasso tool: grab a corner to resize, inside the box to move,
      // anywhere else to draw a new loop.
      let lassoMode: "lasso" | "move" | "scale" | null = null;
      let scaleFrom: [number, number] = [0, 0];
      let anchor: [number, number] = [0, 0];
      if (!erase && t === "lasso") {
        lassoMode = "lasso";
        const sel = selectionRef.current;
        const b = sel && sel.pageId === p.id ? selectionBoundsRef.current(p, sel, null) : null;
        if (b) {
          const s = currentPlacement().S;
          const grab = 12 / s;
          const corners: Array<[number, number]> = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
          const ci = corners.findIndex(([cx, cy]) => Math.abs(pt[0] - cx) < grab && Math.abs(pt[1] - cy) < grab);
          if (ci >= 0) {
            lassoMode = "scale";
            scaleFrom = corners[ci];
            anchor = corners[(ci + 2) % 4];
          } else if (pt[0] >= b[0] && pt[0] <= b[2] && pt[1] >= b[1] && pt[1] <= b[3]) {
            lassoMode = "move";
          } else {
            selectionRef.current = null;
            updateSelBar();
          }
        }
      }
      const laser = !erase && t === "laser";
      const shapeTool = !erase && t === "shape";
      const inkTool: InkTool = t === "highlighter" ? "highlighter" : "pen";
      const laserKind = live.current.laserMode;
      let laserSeg: Array<[number, number]> | null = null;
      if (laser) {
        const l = laserRef.current;
        laserSeg = [[pt[0], pt[1]]];
        if (laserKind === "blink") {
          const list = l.blink.get(p.id) ?? [];
          list.push(laserSeg);
          l.blink.set(p.id, list);
        } else {
          // Starting again after the previous drawing already began fading?
          // Begin a fresh one; otherwise keep adding to what's on screen.
          if (l.fadeAt !== null && performance.now() > l.fadeAt) l.fade = [];
          l.fadeAt = null;
          l.fade.push(laserSeg);
        }
      }
      const ps: PointerState = {
        mode: erase ? "erase" : lassoMode ?? (laser ? "laser" : shapeTool ? "shape" : "ink"),
        pointerId: e.pointerId,
        points: [pt],
        predicted: [],
        sim: e.pointerType !== "pen",
        tool: inkTool,
        color: inkTool === "highlighter" ? hc : pc,
        size: inkTool === "highlighter" ? hsz : psz,
        eraserLast: [pt[0], pt[1]],
        erased: [],
        laserSeg,
        laserKind,
        snapped: false,
        holdAnchor: [pt[0], pt[1]],
        holdTimer: null,
        shapeBase: null,
        shapeKind: null,
        shapeCenter: [0, 0],
        shapeAnchor: [0, 0],
        dragStart: [pt[0], pt[1]],
        dragPolys: [],
        lasso: [[pt[0], pt[1]]],
        xf:
          lassoMode === "move" || lassoMode === "scale"
            ? { ax: anchor[0], ay: anchor[1], k: 1, dx: 0, dy: 0 }
            : null,
        scaleFrom,
      };
      pointerRef.current = ps;
      if (ps.xf) {
        renderInk(); // selected items now drawn on the live layer while dragged
        updateSelBar();
      }
      if (ps.mode === "ink") armShapeHold(ps);
      hoverRef.current = [pt[0], pt[1]];
      if (erase) eraseBetween(ps, ps.eraserLast, ps.eraserLast);
      scheduleLive();
    };

    const onMove = (e: PointerEvent) => {
      const ps = pointerRef.current;
      const here = live.current.page;
      if (here) {
        const q = toPage(e);
        lastPointerRef.current = { pageId: here.id, x: q[0], y: q[1] };
      }
      if (!ps) {
        if (live.current.tool === "eraser" || live.current.tool === "laser") {
          const pt = toPage(e);
          hoverRef.current = [pt[0], pt[1]];
          scheduleLive();
        }
        return;
      }
      if (e.pointerId !== ps.pointerId) return;
      const events = e.getCoalescedEvents?.() ?? [];
      const samples = events.length > 0 ? events : [e];
      for (const ev of samples) {
        const pt = toPage(ev);
        if (ps.mode === "erase") {
          eraseBetween(ps, ps.eraserLast, [pt[0], pt[1]]);
          ps.eraserLast = [pt[0], pt[1]];
        } else if (ps.mode === "laser") {
          const seg = ps.laserSeg;
          const last = seg?.[seg.length - 1];
          if (seg && last && (pt[0] - last[0]) ** 2 + (pt[1] - last[1]) ** 2 > 0.04) seg.push([pt[0], pt[1]]);
        } else if (ps.mode === "lasso") {
          const last = ps.lasso[ps.lasso.length - 1];
          if ((pt[0] - last[0]) ** 2 + (pt[1] - last[1]) ** 2 > 1) ps.lasso.push([pt[0], pt[1]]);
        } else if (ps.mode === "move" && ps.xf) {
          ps.xf.dx = pt[0] - ps.dragStart[0];
          ps.xf.dy = pt[1] - ps.dragStart[1];
        } else if (ps.mode === "scale" && ps.xf) {
          const from = Math.hypot(ps.scaleFrom[0] - ps.xf.ax, ps.scaleFrom[1] - ps.xf.ay);
          const to = Math.hypot(pt[0] - ps.xf.ax, pt[1] - ps.xf.ay);
          ps.xf.k = from > 1 ? Math.max(0.05, to / from) : 1;
        } else if (ps.mode === "shape") {
          ps.dragPolys = makeShape(live.current.shapeKind, ps.dragStart, [pt[0], pt[1]], ev.shiftKey, ps.size);
        } else if (ps.snapped && ps.shapeBase) {
          resizeSnapped(ps, pt);
        } else if (!ps.snapped) {
          const last = ps.points[ps.points.length - 1];
          const dx = pt[0] - last[0];
          const dy = pt[1] - last[1];
          if (dx * dx + dy * dy > 0.04) ps.points.push(pt);
          // Moved noticeably? Then the pen isn't being held still yet.
          if (Math.hypot(pt[0] - ps.holdAnchor[0], pt[1] - ps.holdAnchor[1]) > SHAPE_STILL_RADIUS) {
            ps.holdAnchor = [pt[0], pt[1]];
            armShapeHold(ps);
          }
        }
        hoverRef.current = [pt[0], pt[1]];
      }
      if (ps.mode === "ink" && !ps.snapped) {
        ps.predicted = (e.getPredictedEvents?.() ?? []).slice(0, 2).map(toPage);
      }
      scheduleLive();
    };

    const finish = (e: PointerEvent, cancelled: boolean) => {
      const ps = pointerRef.current;
      if (!ps || e.pointerId !== ps.pointerId) return;
      pointerRef.current = null;
      if (ps.holdTimer) clearTimeout(ps.holdTimer);
      const p = live.current.page;
      if (p && ps.mode === "ink" && !cancelled) {
        const points = ps.points.length === 1 ? [ps.points[0], [ps.points[0][0] + 0.01, ps.points[0][1], ps.points[0][2]] as Point] : ps.points;
        const stroke: Stroke = {
          id: newId(),
          tool: ps.tool,
          color: ps.color,
          size: ps.size,
          points,
          ...(ps.snapped ? { shape: true } : ps.sim ? { sim: true } : {}),
        };
        p.strokes.push(stroke);
        undoRef.current.push({ kind: "add", pageId: p.id, stroke });
        redoRef.current = [];
        renderInk();
        markChanged(p.id);
        rerender();
      } else if (p && ps.mode === "shape" && !cancelled && ps.dragPolys.length > 0) {
        const strokes: Stroke[] = ps.dragPolys.map((poly) => ({
          id: newId(),
          tool: "pen",
          color: ps.color,
          size: ps.size,
          points: poly.map(([x, y]) => [x, y, 0.5] as Point),
          shape: true,
        }));
        p.strokes.push(...strokes);
        undoRef.current.push({ kind: "addMany", pageId: p.id, strokes });
        redoRef.current = [];
        renderInk();
        markChanged(p.id);
        rerender();
      } else if (p && ps.mode === "lasso") {
        // Select what the loop goes around: strokes with most of their points
        // inside it, pictures whose centre is inside it.
        const loop = ps.lasso;
        let picked: Selection | null = null;
        if (loop.length > 2) {
          const strokeIds = new Set<string>();
          for (const st of p.strokes) {
            const step = Math.max(1, Math.floor(st.points.length / 24));
            let inside = 0;
            let total = 0;
            for (let k = 0; k < st.points.length; k += step) {
              total++;
              if (pointInPolygon(st.points[k][0], st.points[k][1], loop)) inside++;
            }
            if (total > 0 && inside / total >= 0.5) strokeIds.add(st.id);
          }
          const imageIds = new Set<string>();
          for (const im of p.images ?? []) {
            if (pointInPolygon(im.x + im.w / 2, im.y + im.h / 2, loop)) imageIds.add(im.id);
          }
          if (strokeIds.size + imageIds.size > 0) picked = { pageId: p.id, strokeIds, imageIds };
        }
        selectionRef.current = picked;
        updateSelBar();
      } else if (p && (ps.mode === "move" || ps.mode === "scale") && ps.xf) {
        const xf = ps.xf;
        const sel = selectionRef.current;
        const changed = xf.k !== 1 || Math.abs(xf.dx) > 0.01 || Math.abs(xf.dy) > 0.01;
        if (sel && changed && !cancelled) {
          const before: PageItems = { strokes: p.strokes, images: p.images ?? [] };
          p.strokes = p.strokes.map((st) => (sel.strokeIds.has(st.id) ? transformStroke(st, xf) : st));
          p.images = (p.images ?? []).map((im) => (sel.imageIds.has(im.id) ? transformImage(im, xf) : im));
          undoRef.current.push({ kind: "items", pageId: p.id, before, after: { strokes: p.strokes, images: p.images } });
          redoRef.current = [];
          markChanged(p.id);
          rerender();
        }
        ps.xf = null;
        renderInk();
        updateSelBar();
      } else if (p && ps.mode === "erase" && ps.erased.length > 0) {
        undoRef.current.push({ kind: "erase", pageId: p.id, removed: ps.erased });
        redoRef.current = [];
        markChanged(p.id);
        rerender();
      }
      if (ps.mode === "laser" && ps.laserKind === "fade") {
        laserRef.current.fadeAt = performance.now() + LASER_HOLD_MS;
      }
      if (live.current.tool !== "eraser" && live.current.tool !== "laser") hoverRef.current = null;
      scheduleLive();
    };

    const onUp = (e: PointerEvent) => finish(e, false);
    const onCancel = (e: PointerEvent) => finish(e, true);
    const onLeave = () => {
      lastPointerRef.current = null;
      if (!pointerRef.current) {
        hoverRef.current = null;
        scheduleLive();
      }
    };

    // pointerrawupdate delivers pen samples as soon as they arrive instead
    // of once per frame - lower latency where supported (Chrome).
    const moveEvent = "onpointerrawupdate" in window ? "pointerrawupdate" : "pointermove";
    target.addEventListener("pointerdown", onDown);
    target.addEventListener(moveEvent, onMove as EventListener);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onCancel);
    target.addEventListener("pointerleave", onLeave);
    const noMenu = (e: Event) => e.preventDefault();
    target.addEventListener("contextmenu", noMenu);
    return () => {
      target.removeEventListener("pointerdown", onDown);
      target.removeEventListener(moveEvent, onMove as EventListener);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onCancel);
      target.removeEventListener("pointerleave", onLeave);
      target.removeEventListener("contextmenu", noMenu);
    };
  }, [loaded, renderInk, scheduleLive, markChanged, rerender, currentPlacement, updateSelBar]);

  // ---------- undo / redo ----------

  const goToPageId = useCallback((id: string) => {
    const idx = nbRef.current?.pages.findIndex((p) => p.id === id) ?? -1;
    if (idx >= 0) setPageIndex(idx);
  }, []);

  const applyEntry = useCallback(
    (entry: UndoEntry, direction: "undo" | "redo") => {
      const nb = nbRef.current;
      if (!nb) return;
      if (entry.kind === "addMany") {
        const p = nb.pages.find((pg) => pg.id === entry.pageId);
        if (!p) return;
        const ids = new Set(entry.strokes.map((st) => st.id));
        if (direction === "undo") p.strokes = p.strokes.filter((st) => !ids.has(st.id));
        else p.strokes.push(...entry.strokes);
        goToPageId(p.id);
        markChanged(p.id);
      } else if (entry.kind === "add" || entry.kind === "erase") {
        const p = nb.pages.find((pg) => pg.id === entry.pageId);
        if (!p) return;
        if (entry.kind === "add") {
          if (direction === "undo") p.strokes = p.strokes.filter((s) => s.id !== entry.stroke.id);
          else p.strokes.push(entry.stroke);
        } else if (direction === "undo") {
          for (let i = entry.removed.length - 1; i >= 0; i--) {
            const { stroke, index } = entry.removed[i];
            p.strokes.splice(Math.min(index, p.strokes.length), 0, stroke);
          }
        } else {
          const ids = new Set(entry.removed.map((r) => r.stroke.id));
          p.strokes = p.strokes.filter((s) => !ids.has(s.id));
        }
        goToPageId(p.id);
        markChanged(p.id);
      } else if (entry.kind === "items") {
        const p = nb.pages.find((pg) => pg.id === entry.pageId);
        if (!p) return;
        const target = direction === "undo" ? entry.before : entry.after;
        p.strokes = target.strokes;
        p.images = target.images;
        selectionRef.current = null;
        updateSelBar();
        scheduleLive();
        goToPageId(p.id);
        markChanged(p.id);
      } else if (entry.kind === "background") {
        for (const c of entry.changes) {
          const p = nb.pages.find((pg) => pg.id === c.pageId);
          if (p) p.background = direction === "undo" ? c.before : c.after;
          markChanged(c.pageId);
        }
        redrawAll();
      } else if (entry.kind === "insertPages") {
        if (direction === "undo") {
          nb.pages.splice(entry.index, entry.pages.length);
          setPageIndex(Math.max(0, entry.index - 1));
        } else {
          nb.pages.splice(entry.index, 0, ...entry.pages);
          setPageIndex(entry.index);
        }
        markChanged();
      } else {
        if (direction === "undo") {
          nb.pages.splice(entry.index, 0, entry.page);
          setPageIndex(entry.index);
        } else {
          nb.pages.splice(entry.index, 1);
          setPageIndex(Math.max(0, Math.min(entry.index, nb.pages.length - 1)));
        }
        markChanged();
      }
      renderInk();
      rerender();
    },
    [goToPageId, markChanged, renderInk, rerender, redrawAll, updateSelBar, scheduleLive]
  );

  const undo = useCallback(() => {
    const entry = undoRef.current.pop();
    if (!entry) return;
    applyEntry(entry, "undo");
    redoRef.current.push(entry);
  }, [applyEntry]);

  const redo = useCallback(() => {
    const entry = redoRef.current.pop();
    if (!entry) return;
    applyEntry(entry, "redo");
    undoRef.current.push(entry);
  }, [applyEntry]);

  // ---------- pages ----------

  const insertPages = useCallback(
    (newPages: NotePage[], replaceEmptyFirst = false) => {
      const nb = nbRef.current;
      if (!nb) return;
      const only = nb.pages.length === 1 ? nb.pages[0] : null;
      if (replaceEmptyFirst && only && only.background.kind === "blank" && only.strokes.length === 0) {
        nb.pages.splice(0, 1, ...newPages);
        undoRef.current = [];
        redoRef.current = [];
        setPageIndex(0);
      } else {
        const at = safeIndex + 1;
        nb.pages.splice(at, 0, ...newPages);
        undoRef.current.push({ kind: "insertPages", index: at, pages: newPages });
        redoRef.current = [];
        setPageIndex(at);
      }
      markChanged();
      rerender();
    },
    [safeIndex, markChanged, rerender]
  );

  // New pages are always A4 portrait.
  const addPage = () => insertPages([blankPage(newPattern, "portrait", newDark)]);

  // Changes the paper (pattern + light/dark) of blank pages; PDF pages keep
  // their own look.
  const applyPaper = (scope: "page" | "all") => {
    const nb = nbRef.current;
    if (!nb) return;
    const targets = scope === "page" ? [nb.pages[safeIndex]] : nb.pages;
    const changes: Array<{ pageId: string; before: PageBackground; after: PageBackground }> = [];
    for (const p of targets) {
      if (!p || p.background.kind !== "blank") continue;
      const after: PageBackground = { kind: "blank", pattern: newPattern, ...(newDark ? { dark: true } : {}) };
      changes.push({ pageId: p.id, before: p.background, after });
      p.background = after;
      markChanged(p.id);
    }
    if (changes.length === 0) return;
    undoRef.current.push({ kind: "background", changes });
    redoRef.current = [];
    redrawAll();
    rerender();
  };

  const deletePage = () => {
    const nb = nbRef.current;
    if (!nb || nb.pages.length <= 1) return;
    if (!window.confirm(`Delete page ${safeIndex + 1}? (You can undo this.)`)) return;
    const [removed] = nb.pages.splice(safeIndex, 1);
    undoRef.current.push({ kind: "deletePage", index: safeIndex, page: removed });
    redoRef.current = [];
    setPageIndex(Math.max(0, Math.min(safeIndex, nb.pages.length - 1)));
    markChanged();
    rerender();
  };

  const goPage = useCallback(
    (delta: number) => {
      const count = nbRef.current?.pages.length ?? 1;
      setPageIndex((i) => Math.max(0, Math.min(count - 1, Math.min(i, count - 1) + delta)));
    },
    []
  );

  // Arrow keys: slide to the next/previous page the same way a swipe does.
  useLayoutEffect(() => {
    flipPageRef.current = (dir) => {
      const count = nbRef.current?.pages.length ?? 1;
      const next = safeIndex + dir;
      if (next < 0 || next >= count) return;
      scrollToPage(next, true);
    };
  });

  // ---------- PDF import / export ----------

  async function importPdf(file: File) {
    const nb = nbRef.current;
    if (!nb) return;
    setBusy("Opening PDF...");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const docId = newId();
      const sizes = await pdfPageSizes(docId, bytes);
      await savePdfBytes(docId, bytes);
      pdfBytesRef.current.set(docId, bytes);
      nb.pdfNames[docId] = file.name;
      insertPages(
        sizes.map((s, i) => ({
          id: newId(),
          width: s.width,
          height: s.height,
          background: { kind: "pdf" as const, docId, pageIndex: i },
          strokes: [],
        })),
        true
      );
    } catch (err) {
      console.error(err);
      window.alert("Couldn't open that PDF. Is it password-protected or damaged?");
    } finally {
      setBusy(null);
    }
  }

  async function downloadPdf(choice: ExportChoice) {
    const nb = nbRef.current;
    if (!nb) return;
    const { folder, fileName } = choice;
    // Ask for folder access first, while we still have the user's click.
    if (folder && !(await ensureFolderAccess(folder))) {
      window.alert(`Scribiq wasn't allowed to save into "${folder.name}". Choose the folder again or use Downloads.`);
      return;
    }
    if (folder) {
      const exists = await folder.getFileHandle(fileName).then(
        () => true,
        () => false
      );
      if (exists && !window.confirm(`"${fileName}" already exists in "${folder.name}". Replace it?`)) return;
    }
    setExportOpen(false);
    setBusy("Making PDF...");
    try {
      const bytes = await exportNotebookPdf(
        nb,
        async (id) => pdfBytesRef.current.get(id) ?? (await loadPdfBytes(id)),
        (blobId) => loadImageBlob(blobId),
        choice.pageIndexes
      );
      const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
      if (folder) {
        const file = await folder.getFileHandle(fileName, { create: true });
        const w = await file.createWritable();
        await w.write(blob);
        await w.close();
        setBusy(`Saved to ${folder.name}/${fileName}`);
        setTimeout(() => setBusy((b) => (b?.startsWith("Saved to ") ? null : b)), 3000);
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setBusy(null);
    } catch (err) {
      console.error(err);
      window.alert("Couldn't make the PDF - please try again.");
      setBusy(null);
    }
  }

  function startOver() {
    if (!window.confirm("Clear this whole notebook and start a new one?")) return;
    const fresh = newNotebook();
    nbRef.current = fresh;
    setNotebook(fresh);
    undoRef.current = [];
    redoRef.current = [];
    setPageIndex(0);
    markChanged();
    rerender();
  }

  // ---------- keyboard shortcuts ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "=" || e.key === "+" || e.key === "-" || e.key === "0")) {
        // Cmd +/-/0 zoom the page instead of the browser.
        e.preventDefault();
        const { stageW: W, stageH: H } = live.current;
        if (e.key === "0") resetZoom();
        else zoomAt(W / 2, H / 2, e.key === "-" ? 0.8 : 1.25);
        return;
      }
      if (mod && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x") && selectionRef.current) {
        e.preventDefault();
        copySelectionRef.current(e.key.toLowerCase() === "x");
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectionRef.current) {
        e.preventDefault();
        deleteSelectionRef.current();
        return;
      }
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (mod || e.altKey) return;
      if (e.key === "Escape") {
        if (selectionRef.current) {
          selectionRef.current = null;
          updateSelBar();
          scheduleLive();
          return;
        }
        const id = live.current.page?.id;
        if (id) laserRef.current.blink.delete(id);
        scheduleLive();
        return;
      }
      if (e.key === "ArrowRight" || e.key === "PageDown") flipPageRef.current(1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") flipPageRef.current(-1);
      else if (e.key === "p") setTool("pen");
      else if (e.key === "h") setTool("highlighter");
      else if (e.key === "e") setTool("eraser");
      else if (e.key === "l") setTool("laser");
      else if (e.key === "s") setTool("shape");
      else if (e.key === "v") setTool("lasso");
      else if (e.key === "D" && e.shiftKey) setShowPerf((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, goPage, scheduleLive, zoomAt, resetZoom, updateSelBar]);

  // ---------- lasso actions & clipboard ----------

  // Replaces the current page's strokes/pictures as one undoable step.
  const commitItems = (pg: NotePage, after: PageItems, select: Selection | null) => {
    const before: PageItems = { strokes: pg.strokes, images: pg.images ?? [] };
    pg.strokes = after.strokes;
    pg.images = after.images;
    undoRef.current.push({ kind: "items", pageId: pg.id, before, after });
    redoRef.current = [];
    selectionRef.current = select;
    markChanged(pg.id);
    rerender();
    renderAll();
  };

  const copySelectionRef = useRef((cut: boolean) => {
    void cut;
  });
  const deleteSelectionRef = useRef(() => {});
  useLayoutEffect(() => {
    copySelectionRef.current = (cut) => {
      const sel = selectionRef.current;
      const pg = live.current.page;
      if (!sel || !pg || sel.pageId !== pg.id) return;
      clipboardRef.current = {
        strokes: pg.strokes.filter((st) => sel.strokeIds.has(st.id)),
        images: (pg.images ?? []).filter((im) => sel.imageIds.has(im.id)),
      };
      if (cut) deleteSelectionRef.current();
    };
    deleteSelectionRef.current = () => {
      const sel = selectionRef.current;
      const pg = live.current.page;
      if (!sel || !pg || sel.pageId !== pg.id) return;
      commitItems(
        pg,
        {
          strokes: pg.strokes.filter((st) => !sel.strokeIds.has(st.id)),
          images: (pg.images ?? []).filter((im) => !sel.imageIds.has(im.id)),
        },
        null
      );
    };
  });

  // The middle of the part of the current page that's on screen.
  const visibleCenter = () => {
    const pg = live.current.page!;
    const { ox, oy, S } = currentPlacement();
    const { stageW: W, stageH: H } = live.current;
    const x0 = Math.max(0, -ox / S);
    const x1 = Math.min(pg.width, (W - ox) / S);
    const y0 = Math.max(0, -oy / S);
    const y1 = Math.min(pg.height, (H - oy) / S);
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, vw: x1 - x0, vh: y1 - y0, S };
  };

  // Where a paste's top-left corner goes: the pointer, if it's over the
  // current page; otherwise null (then it's centred on screen).
  const pasteSpot = () => {
    const pg = live.current.page;
    const lp = lastPointerRef.current;
    if (!pg || !lp || lp.pageId !== pg.id) return null;
    if (lp.x < 0 || lp.y < 0 || lp.x > pg.width || lp.y > pg.height) return null;
    return { x: lp.x, y: lp.y };
  };

  // Cmd+V: a picture from the system clipboard (screenshot, copied image)
  // goes onto the page; otherwise whatever the lasso last copied.
  const pasteRef = useRef((e: ClipboardEvent) => {
    void e;
  });
  useLayoutEffect(() => {
    pasteRef.current = (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const pg = live.current.page;
      if (!pg) return;
      const file = [...(e.clipboardData?.items ?? [])]
        .find((it) => it.kind === "file" && it.type.startsWith("image/"))
        ?.getAsFile();
      if (file) {
        e.preventDefault();
        void (async () => {
          try {
            const bmp = await createImageBitmap(file);
            let stored: StoredImage;
            if (file.type === "image/png" || file.type === "image/jpeg") {
              stored = { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type };
            } else {
              // Other formats (GIF, WebP...) are converted to PNG so the PDF
              // export can include them.
              const c = document.createElement("canvas");
              c.width = bmp.width;
              c.height = bmp.height;
              c.getContext("2d")!.drawImage(bmp, 0, 0);
              const png = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
              if (!png) throw new Error("Couldn't read that picture");
              stored = { bytes: new Uint8Array(await png.arrayBuffer()), mime: "image/png" };
            }
            const blobId = newId();
            await saveImageBlob(blobId, stored);
            imageCache.set(blobId, bmp);
            // Shown at its natural on-screen size, shrunk to fit if larger
            // than most of what's visible, centred on the visible area.
            const { cx, cy, vw, vh, S } = visibleCenter();
            const d = live.current.dpr;
            let w = bmp.width / d / S;
            let h = bmp.height / d / S;
            const fit = Math.min(1, (vw * 0.7) / w, (vh * 0.7) / h);
            w *= fit;
            h *= fit;
            const spot = pasteSpot();
            const im: PageImage = spot
              ? { id: newId(), blobId, x: spot.x, y: spot.y, w, h }
              : { id: newId(), blobId, x: cx - w / 2, y: cy - h / 2, w, h };
            setTool("lasso");
            commitItems(
              pg,
              { strokes: pg.strokes, images: [...(pg.images ?? []), im] },
              { pageId: pg.id, strokeIds: new Set(), imageIds: new Set([im.id]) }
            );
          } catch (err) {
            console.error(err);
            window.alert("Couldn't paste that picture.");
          }
        })();
        return;
      }
      const clip = clipboardRef.current;
      if (!clip || clip.strokes.length + clip.images.length === 0) return;
      e.preventDefault();
      // Pasted a little offset on the same page, centred on screen elsewhere.
      const all: Array<[number, number]> = [
        ...clip.strokes.flatMap((st) => st.points.map(([x, y]) => [x, y] as [number, number])),
        ...clip.images.flatMap((im) => [[im.x, im.y], [im.x + im.w, im.y + im.h]] as Array<[number, number]>),
      ];
      const minX = Math.min(...all.map((q) => q[0]));
      const maxX = Math.max(...all.map((q) => q[0]));
      const minY = Math.min(...all.map((q) => q[1]));
      const maxY = Math.max(...all.map((q) => q[1]));
      const { cx, cy } = visibleCenter();
      const spot = pasteSpot();
      // Top-left of what was copied goes to the pointer; without a pointer
      // on the page, centred on screen (or nudged if pasting over itself).
      const sameSpotTaken = pg.strokes.some((st) => clip.strokes.some((c) => c.id === st.id));
      const dx = spot ? spot.x - minX : sameSpotTaken ? 20 : cx - (minX + maxX) / 2;
      const dy = spot ? spot.y - minY : sameSpotTaken ? 20 : cy - (minY + maxY) / 2;
      const xf: ItemTransform = { ax: 0, ay: 0, k: 1, dx, dy };
      const strokes = clip.strokes.map((st) => ({ ...transformStroke(st, xf), id: newId() }));
      const images = clip.images.map((im) => ({ ...transformImage(im, xf), id: newId() }));
      // Next paste lands offset from this one.
      clipboardRef.current = { strokes, images };
      setTool("lasso");
      commitItems(
        pg,
        { strokes: [...pg.strokes, ...strokes], images: [...(pg.images ?? []), ...images] },
        { pageId: pg.id, strokeIds: new Set(strokes.map((st) => st.id)), imageIds: new Set(images.map((im) => im.id)) }
      );
    };
  });
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  // Switching tool or page drops the selection.
  useEffect(() => {
    if (tool !== "lasso" && selectionRef.current) {
      selectionRef.current = null;
      updateSelBar();
      scheduleLive();
    }
  }, [tool, updateSelBar, scheduleLive]);
  useEffect(() => {
    if (selectionRef.current && selectionRef.current.pageId !== pageId) {
      selectionRef.current = null;
      updateSelBar();
    }
  }, [pageId, updateSelBar]);

  // Pasted pictures are decoded once the notebook has loaded.
  useEffect(() => {
    if (!notebook) return;
    let cancelled = false;
    const ids = new Set(notebook.pages.flatMap((pg) => (pg.images ?? []).map((im) => im.blobId)));
    for (const blobId of ids) {
      if (imageCache.has(blobId)) continue;
      loadImageBlob(blobId)
        .then(async (stored) => {
          if (!stored || cancelled) return;
          imageCache.set(blobId, await createImageBitmap(new Blob([stored.bytes as BlobPart], { type: stored.mime })));
          renderAll();
          // Redraw the sidebar thumbnails that show this picture.
          const ids = notebook.pages.filter((pg) => pg.images?.some((im) => im.blobId === blobId)).map((pg) => pg.id);
          setThumbVersions((v) => {
            const next = { ...v };
            for (const id of ids) next[id] = (next[id] ?? 0) + 1;
            return next;
          });
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [notebook, renderAll]);

  // Keep the current page's thumbnail visible in the sidebar.
  const sidebarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sidebarRef.current?.querySelector(`[data-page-index="${safeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [safeIndex, pages.length]);

  // ---------- UI ----------

  if (!loaded || !notebook || !page) {
    return <div className="fixed inset-0 flex items-center justify-center bg-neutral-100 text-sm text-neutral-500 dark:bg-neutral-950">Loading notebook...</div>;
  }

  const isInk = tool === "pen" || tool === "highlighter" || tool === "shape";
  const isHl = tool === "highlighter";
  const slotColor = isHl ? colorPrefs.hlSlot : colorPrefs.penSlot;
  const basePalette = isHl ? HL_COLORS : PEN_COLORS;
  const customSlot = basePalette.length - 1;
  const inkColors = basePalette.map((c, i) => (i === customSlot ? slotColor : c));
  const pickSlotColor = (c: string) => {
    setColorPrefs((p) => ({
      ...p,
      ...(isHl ? { hlSlot: c } : { penSlot: c }),
      history: [c, ...p.history.filter((h) => h.toLowerCase() !== c.toLowerCase())].slice(0, 16),
    }));
    if (isHl) setHlColor(c);
    else setPenColor(c);
  };
  const inkColor = tool === "highlighter" ? hlColor : penColor;
  const sizes = tool === "highlighter" ? HL_SIZES : PEN_SIZES;
  const size = tool === "highlighter" ? hlSize : penSize;

  return (
    <div className={`fixed inset-0 flex flex-col bg-neutral-200 text-neutral-900 select-none dark:bg-[#0c0c0e] dark:text-neutral-100 ${uiDark ? "dark" : ""}`}>
      {/* Toolbar: actions left, writing tools in the middle, page/file actions right */}
      <div className="relative z-20 flex h-12 shrink-0 items-center gap-2 border-b border-neutral-300 bg-white px-2 dark:border-neutral-800 dark:bg-[#18181b]">
        <div className="flex flex-1 items-center gap-0.5">
          {onBack && (
            <>
              <IconButton title="All notebooks" onClick={onBack}>
                <ChevronLeft size={20} />
              </IconButton>
              <button
                type="button"
                onClick={onRename}
                title="Rename notebook"
                className="mr-2 max-w-[14rem] truncate rounded-md px-1.5 py-1 text-sm font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                {title}
              </button>
            </>
          )}
          <IconButton title="Show/hide pages" active={sidebarOpen} onClick={() => setSidebarOpen((o) => !o)}>
            <PanelLeft size={19} />
          </IconButton>
          <IconButton title="Undo (Cmd+Z)" onClick={undo}>
            <Undo2 size={19} />
          </IconButton>
          <IconButton title="Redo (Cmd+Shift+Z)" onClick={redo}>
            <Redo2 size={19} />
          </IconButton>
          <span className="ml-2 text-xs tabular-nums text-neutral-500">
            {safeIndex + 1} / {pages.length}
          </span>
          {zoomPct !== 100 && (
            <button
              type="button"
              title="Back to whole page (Cmd 0)"
              onClick={resetZoom}
              className="ml-2 rounded-md px-1.5 py-0.5 text-xs tabular-nums text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              {zoomPct}%
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5">
          <IconButton title="Pen (P)" active={tool === "pen"} onClick={() => setTool("pen")}>
            <PenLine size={19} />
          </IconButton>
          <IconButton title="Highlighter (H)" active={tool === "highlighter"} onClick={() => setTool("highlighter")}>
            <Highlighter size={19} />
          </IconButton>
          <IconButton title="Eraser (E) - or flip the pen" active={tool === "eraser"} onClick={() => setTool("eraser")}>
            <Eraser size={19} />
          </IconButton>
          <IconButton title="Lasso - select, move, resize (V)" active={tool === "lasso"} onClick={() => setTool("lasso")}>
            <LassoSelect size={19} />
          </IconButton>
          <IconButton title="Shapes (S)" active={tool === "shape"} onClick={() => setTool("shape")}>
            <Shapes size={19} />
          </IconButton>
          <IconButton title="Laser pointer (L)" active={tool === "laser"} onClick={() => setTool("laser")}>
            <Wand size={19} />
          </IconButton>

          {tool === "shape" && (
            <>
              <span className="mx-2 h-6 w-px bg-neutral-300 dark:bg-neutral-700" />
              {(
                [
                  ["line", "Line", <Minus key="i" size={18} />],
                  ["arrow", "Arrow", <MoveUpRight key="i" size={18} />],
                  ["rectangle", "Rectangle (Shift = square)", <Square key="i" size={17} />],
                  ["ellipse", "Circle / oval (Shift = circle)", <Circle key="i" size={17} />],
                  ["triangle", "Triangle", <Triangle key="i" size={17} />],
                ] as const
              ).map(([k, label, icon]) => (
                <IconButton key={k} title={label} active={shapeKind === k} onClick={() => setShapeKind(k)}>
                  {icon}
                </IconButton>
              ))}
            </>
          )}

          {tool === "laser" && (
            <>
              <span className="mx-2 h-6 w-px bg-neutral-300 dark:bg-neutral-700" />
              {(["fade", "blink"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  title={m === "fade" ? "Stays while you point, then fades" : "Blinks until you erase it (Esc clears all)"}
                  onClick={() => setLaserMode(m)}
                  className={`h-8 rounded-lg px-3 text-xs font-semibold ${laserMode === m ? "bg-neutral-200 text-neutral-900 dark:bg-neutral-700 dark:text-white" : "text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"}`}
                >
                  {m === "fade" ? "Fade" : "Blink"}
                </button>
              ))}
            </>
          )}

          {isInk && (
            <>
              <span className="mx-2 h-6 w-px bg-neutral-300 dark:bg-neutral-700" />
              {inkColors.map((c, i) =>
                i === customSlot ? (
                  // The customisable slot: click to use it, click again (or
                  // when already selected) to open the colour picker.
                  <div key="slot" className="relative mx-0.5">
                    <button
                      type="button"
                      title="Your colour - click again to change it"
                      onClick={() => {
                        if (inkColor === c) setPickerOpen((o) => !o);
                        else if (isHl) setHlColor(c);
                        else setPenColor(c);
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded-full ${inkColor === c ? "ring-2 ring-neutral-900 ring-offset-2 dark:ring-white dark:ring-offset-[#18181b]" : ""}`}
                      style={{ background: "conic-gradient(#ef4444, #facc15, #4ade80, #22d3ee, #6366f1, #ec4899, #ef4444)" }}
                    >
                      <span className="h-3.5 w-3.5 rounded-full border border-white" style={{ background: c }} />
                    </button>
                    {pickerOpen && (
                      <ColorPicker
                        title={isHl ? "Highlighter colour" : "Pen colour"}
                        value={c}
                        customColors={colorPrefs.custom}
                        history={colorPrefs.history}
                        onPick={pickSlotColor}
                        onAddCustom={(nc) =>
                          setColorPrefs((p) => ({
                            ...p,
                            custom: [...p.custom.filter((x) => x.toLowerCase() !== nc.toLowerCase()), nc].slice(-24),
                          }))
                        }
                        onClose={() => setPickerOpen(false)}
                      />
                    )}
                  </div>
                ) : (
                  <button
                    key={c + i}
                    type="button"
                    title="Colour"
                    onClick={() => (isHl ? setHlColor(c) : setPenColor(c))}
                    className={`mx-0.5 h-5 w-5 rounded-full dark:border dark:border-neutral-600 ${inkColor === c ? "ring-2 ring-neutral-900 ring-offset-2 dark:ring-white dark:ring-offset-[#18181b]" : ""}`}
                    style={{ background: c }}
                  />
                )
              )}
              <span className="mx-2 h-6 w-px bg-neutral-300 dark:bg-neutral-700" />
              {sizes.map((sz, i) => (
                <button
                  key={sz}
                  type="button"
                  title={["Thin", "Medium", "Thick"][i]}
                  onClick={() => (tool === "highlighter" ? setHlSize(sz) : setPenSize(sz))}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg ${size === sz ? "bg-neutral-200 dark:bg-neutral-700" : "hover:bg-neutral-100 dark:hover:bg-neutral-800"}`}
                >
                  <span className="rounded-full bg-neutral-800 dark:bg-neutral-200" style={{ width: 4 + i * 3, height: 4 + i * 3 }} />
                </button>
              ))}
            </>
          )}
        </div>

        <div className="flex flex-1 items-center justify-end gap-0.5">
          {saveState === "error" && <span className="mr-2 text-xs font-semibold text-red-600">Not saved!</span>}
          {busy && <span className="mr-2 text-xs text-neutral-500">{busy}</span>}
          <IconButton title="Add a page after this one" onClick={addPage}>
            <FilePlus size={19} />
          </IconButton>
          <div className="relative">
            <IconButton title="Paper for new pages" active={menu === "paper"} onClick={() => setMenu(menu === "paper" ? null : "paper")}>
              <ChevronDown size={16} />
            </IconButton>
            {menu === "paper" && (
              <Menu onClose={() => setMenu(null)}>
                <MenuLabel>New page paper</MenuLabel>
                {(["plain", "lined", "grid"] as const).map((pt) => (
                  <MenuItem key={pt} checked={newPattern === pt} onClick={() => setNewPattern(pt)}>
                    {pt[0].toUpperCase() + pt.slice(1)}
                  </MenuItem>
                ))}
                <MenuDivider />
                <MenuItem checked={!newDark} onClick={() => setNewDark(false)}>
                  Light paper
                </MenuItem>
                <MenuItem checked={newDark} onClick={() => setNewDark(true)}>
                  Dark paper
                </MenuItem>
                <MenuDivider />
                <MenuItem
                  disabled={page.background.kind !== "blank"}
                  onClick={() => {
                    setMenu(null);
                    applyPaper("page");
                  }}
                >
                  Use this paper on this page
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setMenu(null);
                    applyPaper("all");
                  }}
                >
                  Use this paper on all pages
                </MenuItem>
              </Menu>
            )}
          </div>
          <IconButton title={uiDark ? "Light theme" : "Dark theme"} onClick={toggleUiDark}>
            {uiDark ? <Sun size={19} /> : <Moon size={19} />}
          </IconButton>
          <IconButton title="Download as PDF" onClick={() => setExportOpen(true)}>
            <Share size={19} />
          </IconButton>
          <div className="relative">
            <IconButton title="More" active={menu === "more"} onClick={() => setMenu(menu === "more" ? null : "more")}>
              <Ellipsis size={19} />
            </IconButton>
            {menu === "more" && (
              <Menu onClose={() => setMenu(null)}>
                <MenuItem
                  onClick={() => {
                    setMenu(null);
                    fileRef.current?.click();
                  }}
                >
                  <FileUp size={15} /> Import PDF
                </MenuItem>
                <MenuItem
                  disabled={pages.length <= 1}
                  onClick={() => {
                    setMenu(null);
                    deletePage();
                  }}
                >
                  <Trash2 size={15} /> Delete this page
                </MenuItem>
                <MenuDivider />
                <MenuItem
                  onClick={() => {
                    setMenu(null);
                    startOver();
                  }}
                >
                  Clear notebook
                </MenuItem>
                <MenuDivider />
                <MenuLabel>{saveState === "saving" ? "Saving..." : saveState === "error" ? "Couldn't save!" : "All changes saved"}</MenuLabel>
              </Menu>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importPdf(f);
            }}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {sidebarOpen && (
          <div ref={sidebarRef} className="w-36 shrink-0 space-y-4 overflow-y-auto border-r border-neutral-300 bg-neutral-50 px-4 py-4 dark:border-neutral-800 dark:bg-[#141416]">
            {pages.map((p, i) => (
              <button
                key={p.id}
                type="button"
                data-page-index={i}
                onClick={() => setPageIndex(i)}
                className="block w-full text-center"
              >
                <span
                  className={`block overflow-hidden rounded-md border ${i === safeIndex ? "border-blue-500 ring-2 ring-blue-500" : "border-neutral-300 dark:border-neutral-700"}`}
                >
                  <Thumbnail page={p} version={thumbVersions[p.id] ?? 0} />
                </span>
                <span className={`mt-1 block text-[11px] ${i === safeIndex ? "font-semibold text-blue-600 dark:text-blue-400" : "text-neutral-500"}`}>{i + 1}</span>
              </button>
            ))}
          </div>
        )}

        {/* Canvases in a plain (non-scrolling) box, with an invisible
            natively-scrolling layer on top that takes the pen and trackpad.
            Keeping the canvases out of the scrolling content matters: when
            they were pinned inside it, Chrome bundled trackpad pinch events
            into ~2 a second on real Macs, so zooming jumped. */}
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <canvas ref={bgRef} className="pointer-events-none absolute left-0 top-0" />
          <canvas ref={inkRef} className="pointer-events-none absolute left-0 top-0" />
          <canvas ref={liveRef} className="pointer-events-none absolute left-0 top-0" />
          <div
            ref={stageRef}
            className="absolute inset-0 overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{
              scrollSnapType: "x mandatory",
              overscrollBehaviorX: "contain",
              touchAction: "none",
              cursor: tool === "eraser" || tool === "laser" ? "none" : tool === "lasso" ? "default" : "crosshair",
            }}
          >
            <div ref={contentRef} className="relative">
              <div data-snaps="" className="pointer-events-none absolute inset-0" />
            </div>
          </div>
          {showPerf && <PerfMeter canvasPixels={canvasPixels} />}
          {selBar && (
            <div
              className="absolute z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-neutral-200 bg-white p-1 text-xs shadow-lg dark:border-neutral-700 dark:bg-[#1f1f23]"
              style={{ left: selBar.x, top: selBar.y }}
            >
              <button type="button" className="flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => copySelectionRef.current(true)}>
                <Scissors size={14} /> Cut
              </button>
              <button type="button" className="flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => copySelectionRef.current(false)}>
                <CopyIcon size={14} /> Copy
              </button>
              <button type="button" className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-red-600 hover:bg-neutral-100 dark:hover:bg-neutral-800" onClick={() => deleteSelectionRef.current()}>
                <Trash size={14} /> Delete
              </button>
            </div>
          )}
        </div>
      </div>
      {exportOpen && (
        <ExportDialog
          pages={pages}
          currentPage={safeIndex}
          renderThumb={(p, w) => <Thumbnail page={p} version={thumbVersions[p.id] ?? 0} width={w} />}
          defaultName={title.replace(/[^\w\- ]+/g, "").trim() || "notes"}
          onExport={downloadPdf}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}

function laserPath(segments: Array<Array<[number, number]>>): Path2D {
  const path = new Path2D();
  for (const seg of segments) {
    path.moveTo(seg[0][0], seg[0][1]);
    if (seg.length === 1) path.lineTo(seg[0][0] + 0.01, seg[0][1]);
    for (let i = 1; i < seg.length; i++) {
      const next = seg[i + 1];
      if (next) path.quadraticCurveTo(seg[i][0], seg[i][1], (seg[i][0] + next[0]) / 2, (seg[i][1] + next[1]) / 2);
      else path.lineTo(seg[i][0], seg[i][1]);
    }
  }
  return path;
}

// Three passes give the neon-tube look: a soft wide red halo, the red
// line itself, then a thin near-white core down the middle.
function drawNeon(ctx: CanvasRenderingContext2D, path: Path2D, alpha: number, dpr: number) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = "rgba(255, 30, 30, 0.9)";
  ctx.shadowBlur = 16 * dpr;
  ctx.strokeStyle = "rgba(255, 50, 50, 0.85)";
  ctx.lineWidth = 4.2;
  ctx.stroke(path);
  ctx.shadowBlur = 5 * dpr;
  ctx.strokeStyle = "rgb(255, 70, 70)";
  ctx.lineWidth = 2.6;
  ctx.stroke(path);
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(255, 238, 238, 0.95)";
  ctx.lineWidth = 1.1;
  ctx.stroke(path);
  ctx.restore();
}

function IconButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
        active
          ? "bg-neutral-200 text-neutral-900 dark:bg-neutral-700 dark:text-white"
          : "text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function Menu({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute right-0 top-full z-40 mt-1 w-52 rounded-xl border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-[#1f1f23]">
        {children}
      </div>
    </>
  );
}

function MenuItem({
  onClick,
  checked,
  disabled,
  children,
}: {
  onClick: () => void;
  checked?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-neutral-100 disabled:opacity-40 dark:hover:bg-neutral-800"
    >
      {checked !== undefined && <Check size={15} className={checked ? "opacity-100" : "opacity-0"} />}
      {children}
    </button>
  );
}

function MenuLabel({ children }: { children: React.ReactNode }) {
  return <div className="px-3 py-1.5 text-xs text-neutral-500">{children}</div>;
}

function MenuDivider() {
  return <div className="my-1 h-px bg-neutral-200 dark:bg-neutral-700" />;
}

const THUMB_W = 100;

// Memoised: the sidebar only redraws a thumbnail when its page changes, not
// whenever anything else in the notebook UI updates.
const Thumbnail = memo(function Thumbnail({ page, version, width: tw = THUMB_W }: { page: NotePage; version: number; width?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = Math.round((tw * page.height) / page.width);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    const d = window.devicePixelRatio || 1;
    const s = tw / page.width;
    canvas.width = Math.round(tw * d);
    canvas.height = Math.round(h * d);
    const ctx = canvas.getContext("2d")!;
    const paint = (bg?: HTMLCanvasElement) => {
      if (cancelled) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = isDarkPage(page) ? PAPER_DARK : PAPER_LIGHT;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (bg) ctx.drawImage(bg, 0, 0, canvas.width, canvas.height);
      ctx.setTransform(s * d, 0, 0, s * d, 0, 0);
      if (page.background.kind === "blank") drawPattern(ctx, page);
      drawImages(ctx, page.images);
      drawStrokes(ctx, page.strokes, isDarkPage(page));
    };
    paint();
    if (page.background.kind === "pdf") {
      renderPdfPage(page.background.docId, page.background.pageIndex, s * d)
        ?.then(paint)
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [page, version, h, tw]);

  return <canvas ref={ref} style={{ width: tw, height: h }} className="mx-auto block" />;
});
