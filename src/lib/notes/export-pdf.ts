import type { Notebook } from "@/lib/notes/model";
import {
  HIGHLIGHTER_OPACITY,
  MARGIN_COLOR,
  MARGIN_COLOR_DARK,
  PAPER_DARK,
  PATTERN_COLOR,
  PATTERN_COLOR_DARK,
  inkColorFor,
  isDarkPage,
  patternLines,
  strokeSvgPath,
} from "@/lib/notes/ink";

// Builds the final PDF of a notebook. Handwriting is written as vector
// shapes (sharp at any zoom, small file), and imported PDF pages are
// embedded as the original vector pages rather than as screenshots.

function hexToRgb(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

export async function exportNotebookPdf(
  notebook: Notebook,
  getPdfBytes: (docId: string) => Promise<Uint8Array | undefined>,
  getImage: (blobId: string) => Promise<{ bytes: Uint8Array; mime: string } | undefined> = async () => undefined,
  // 0-based indexes of the pages to export, in order. Leave out for all.
  pageIndexes?: number[]
): Promise<Uint8Array> {
  const { PDFDocument, rgb, degrees, LineCapStyle } = await import("pdf-lib");
  const out = await PDFDocument.create();
  const sources = new Map<string, Awaited<ReturnType<typeof PDFDocument.load>> | null>();

  const color = (hex: string) => {
    const c = hexToRgb(hex);
    return rgb(c.r, c.g, c.b);
  };

  const chosen = pageIndexes
    ? pageIndexes.filter((i) => i >= 0 && i < notebook.pages.length).map((i) => notebook.pages[i])
    : notebook.pages;

  for (const page of chosen) {
    const { width: w, height: h } = page;
    const pdfPage = out.addPage([w, h]);

    if (page.background.kind === "pdf") {
      const { docId, pageIndex } = page.background;
      if (!sources.has(docId)) {
        const bytes = await getPdfBytes(docId);
        sources.set(docId, bytes ? await PDFDocument.load(bytes, { ignoreEncryption: true }) : null);
      }
      const src = sources.get(docId);
      if (src && pageIndex < src.getPageCount()) {
        const srcPage = src.getPage(pageIndex);
        const crop = srcPage.getCropBox();
        const embedded = await out.embedPage(srcPage, {
          left: crop.x,
          bottom: crop.y,
          right: crop.x + crop.width,
          top: crop.y + crop.height,
        });
        // Re-apply the source page's own rotation so it matches what was
        // shown on screen (pdf.js displays pages already rotated).
        const rot = ((srcPage.getRotation().angle % 360) + 360) % 360;
        const place =
          rot === 90
            ? { x: 0, y: h, rotate: degrees(-90) }
            : rot === 180
              ? { x: w, y: h, rotate: degrees(180) }
              : rot === 270
                ? { x: w, y: 0, rotate: degrees(90) }
                : { x: 0, y: 0, rotate: degrees(0) };
        pdfPage.drawPage(embedded, place);
      }
    } else {
      const dark = isDarkPage(page);
      if (dark) pdfPage.drawRectangle({ x: 0, y: 0, width: w, height: h, color: color(PAPER_DARK) });
      const { lines, margin } = patternLines(page);
      // Canvas y points down, PDF y points up.
      for (const [x1, y1, x2, y2] of lines) {
        pdfPage.drawLine({ start: { x: x1, y: h - y1 }, end: { x: x2, y: h - y2 }, thickness: 0.75, color: color(dark ? PATTERN_COLOR_DARK : PATTERN_COLOR) });
      }
      if (margin) {
        pdfPage.drawLine({
          start: { x: margin[0], y: h - margin[1] },
          end: { x: margin[2], y: h - margin[3] },
          thickness: 0.75,
          color: color(dark ? MARGIN_COLOR_DARK : MARGIN_COLOR),
          lineCap: LineCapStyle.Butt,
        });
      }
    }

    // Pasted pictures go above the paper and under the handwriting.
    for (const im of page.images ?? []) {
      const data = await getImage(im.blobId);
      if (!data) continue;
      const embedded = data.mime === "image/jpeg" ? await out.embedJpg(data.bytes) : await out.embedPng(data.bytes);
      pdfPage.drawImage(embedded, { x: im.x, y: h - im.y - im.h, width: im.w, height: im.h });
    }

    const darkPage = isDarkPage(page);
    // Same order as on screen: highlighter under pen ink.
    for (const pass of ["highlighter", "pen"] as const) {
      for (const stroke of page.strokes) {
        if (stroke.tool !== pass) continue;
        const d = strokeSvgPath(stroke);
        if (!d) continue;
        // drawSvgPath treats (x, y) as the SVG's top-left and flips y.
        pdfPage.drawSvgPath(d, {
          x: 0,
          y: h,
          color: color(inkColorFor(stroke.color, darkPage)),
          opacity: pass === "highlighter" ? HIGHLIGHTER_OPACITY : 1,
        });
      }
    }
  }

  return out.save();
}
