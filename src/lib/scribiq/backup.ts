import type { Notebook } from "@/lib/notes/model";
import { newId } from "@/lib/notes/model";
import {
  loadImageBlob,
  loadNotebook,
  loadPdfBytes,
  notebookKey,
  putLibraryEntry,
  saveImageBlob,
  saveNotebook,
  savePdfBytes,
  type StoredImage,
} from "@/lib/notes/storage";

// Backup files: one notebook with everything it needs (pages, imported
// PDFs, pasted pictures) in a single .scribiq file, so it can be kept safe
// or moved to another device - notebooks otherwise live only on the device
// they were made on.

interface BackupFile {
  app: "scribiq";
  version: 1;
  title: string;
  notebook: Notebook;
  pdfs: Record<string, string>; // docId -> base64
  images: Record<string, { mime: StoredImage["mime"]; data: string }>; // blobId -> base64
}

async function toBase64(bytes: Uint8Array): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(new Blob([bytes as BlobPart]));
  });
  return url.slice(url.indexOf(",") + 1);
}

async function fromBase64(data: string): Promise<Uint8Array> {
  const res = await fetch(`data:application/octet-stream;base64,${data}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function exportBackup(id: string, title: string): Promise<Blob> {
  const notebook = await loadNotebook(notebookKey(id));
  if (!notebook) throw new Error("This notebook is empty - nothing to back up yet.");
  const pdfs: BackupFile["pdfs"] = {};
  for (const docId of Object.keys(notebook.pdfNames)) {
    const bytes = await loadPdfBytes(docId);
    if (bytes) pdfs[docId] = await toBase64(bytes);
  }
  const images: BackupFile["images"] = {};
  for (const blobId of new Set(notebook.pages.flatMap((p) => (p.images ?? []).map((im) => im.blobId)))) {
    const img = await loadImageBlob(blobId);
    if (img) images[blobId] = { mime: img.mime, data: await toBase64(img.bytes) };
  }
  const file: BackupFile = { app: "scribiq", version: 1, title, notebook, pdfs, images };
  return new Blob([JSON.stringify(file)], { type: "application/json" });
}

// Restores a backup as a new notebook; returns its id.
export async function importBackup(file: File): Promise<string> {
  let data: BackupFile;
  try {
    data = JSON.parse(await file.text()) as BackupFile;
  } catch {
    throw new Error("That file isn't a Scribiq backup.");
  }
  if (data.app !== "scribiq" || !data.notebook?.pages) throw new Error("That file isn't a Scribiq backup.");
  for (const [docId, b64] of Object.entries(data.pdfs ?? {})) await savePdfBytes(docId, await fromBase64(b64));
  for (const [blobId, img] of Object.entries(data.images ?? {})) {
    await saveImageBlob(blobId, { mime: img.mime, bytes: await fromBase64(img.data) });
  }
  const id = newId();
  await saveNotebook(notebookKey(id), data.notebook);
  const now = Date.now();
  await putLibraryEntry({
    id,
    title: data.title || "Restored notebook",
    createdAt: now,
    updatedAt: now,
    pageCount: data.notebook.pages.length,
  });
  return id;
}
