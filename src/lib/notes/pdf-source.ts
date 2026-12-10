import type { PDFDocumentProxy } from "pdfjs-dist";

// Reads imported PDFs (question papers, slides) with Mozilla's pdf.js so
// their pages can be shown as the background you write on. Loaded lazily -
// pdf.js is large and only needed once a PDF is actually imported.
//
// The worker file in /public/pdf.worker.min.mjs is a copy of
// node_modules/pdfjs-dist/build/pdf.worker.min.mjs and MUST be re-copied
// whenever pdfjs-dist is upgraded (pdf.js refuses a mismatched worker).

type PdfJs = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import("pdfjs-dist").then((mod) => {
    mod.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
    return mod;
  });
  return pdfjsPromise;
}

const docs = new Map<string, Promise<PDFDocumentProxy>>();

export function openPdf(docId: string, bytes: Uint8Array): Promise<PDFDocumentProxy> {
  let doc = docs.get(docId);
  if (!doc) {
    // pdf.js takes ownership of (detaches) the buffer it's given, so hand
    // it a copy and keep the original for saving/exporting.
    doc = loadPdfJs().then((pdfjs) => pdfjs.getDocument({ data: bytes.slice() }).promise);
    docs.set(docId, doc);
  }
  return doc;
}

export function hasPdf(docId: string): boolean {
  return docs.has(docId);
}

// Page sizes in PDF points, as displayed (rotation already applied).
export async function pdfPageSizes(docId: string, bytes: Uint8Array): Promise<Array<{ width: number; height: number }>> {
  const doc = await openPdf(docId, bytes);
  const sizes: Array<{ width: number; height: number }> = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    sizes.push({ width: vp.width, height: vp.height });
  }
  return sizes;
}

// Renders one page to a canvas at the given scale (device pixels per PDF
// point). Recently used renders are cached so flipping back and forth
// between pages is instant.
const renderCache = new Map<string, Promise<HTMLCanvasElement>>();
const MAX_CACHED = 48;

export function renderPdfPage(docId: string, pageIndex: number, scale: number): Promise<HTMLCanvasElement> | null {
  const doc = docs.get(docId);
  if (!doc) return null;
  const key = `${docId}:${pageIndex}:${scale.toFixed(2)}`;
  const hit = renderCache.get(key);
  if (hit) {
    renderCache.delete(key);
    renderCache.set(key, hit);
    return hit;
  }
  const job = doc.then(async (pdf) => {
    const page = await pdf.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvas, viewport: vp }).promise;
    return canvas;
  });
  job.catch(() => renderCache.delete(key));
  renderCache.set(key, job);
  while (renderCache.size > MAX_CACHED) {
    const oldest = renderCache.keys().next().value as string;
    renderCache.delete(oldest);
  }
  return job;
}
