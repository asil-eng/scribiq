import type { Notebook } from "@/lib/notes/model";

// Saves notebooks in the browser's own database (IndexedDB) so nothing is
// lost on a refresh or crash. Imported PDFs are kept in a separate store
// because they're far bigger than the handwriting itself.

const DB_NAME = "scribiq";
const DB_VERSION = 4;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("notebooks")) db.createObjectStore("notebooks");
      if (!db.objectStoreNames.contains("pdfs")) db.createObjectStore("pdfs");
      if (!db.objectStoreNames.contains("images")) db.createObjectStore("images");
      // Scribiq's list of notebooks (title, dates) - the notebooks themselves
      // live in "notebooks" under the key "nb-<id>".
      if (!db.objectStoreNames.contains("library")) db.createObjectStore("library");
      // Small app settings, e.g. the folder PDFs were last exported to.
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export function loadNotebook(key: string): Promise<Notebook | undefined> {
  return run<Notebook | undefined>("notebooks", "readonly", (s) => s.get(key));
}

export function saveNotebook(key: string, notebook: Notebook): Promise<unknown> {
  return run("notebooks", "readwrite", (s) => s.put(notebook, key));
}

export function loadPdfBytes(docId: string): Promise<Uint8Array | undefined> {
  return run<Uint8Array | undefined>("pdfs", "readonly", (s) => s.get(docId));
}

export function savePdfBytes(docId: string, bytes: Uint8Array): Promise<unknown> {
  return run("pdfs", "readwrite", (s) => s.put(bytes, docId));
}

// Pasted pictures: always PNG or JPEG (so they can go straight into the
// exported PDF).
export type StoredImage = { bytes: Uint8Array; mime: "image/png" | "image/jpeg" };

export function loadImageBlob(blobId: string): Promise<StoredImage | undefined> {
  return run<StoredImage | undefined>("images", "readonly", (s) => s.get(blobId));
}

export function saveImageBlob(blobId: string, image: StoredImage): Promise<unknown> {
  return run("images", "readwrite", (s) => s.put(image, blobId));
}

export function deleteKey(store: "notebooks" | "pdfs" | "images" | "library", key: string): Promise<unknown> {
  return run(store, "readwrite", (s) => s.delete(key));
}

// ---------- Scribiq notebook library ----------

// The folder handle chosen for PDF exports (File System Access API).
// Handles can be stored in IndexedDB, so the folder is remembered.
export function loadSetting<T>(key: string): Promise<T | undefined> {
  return run<T | undefined>("settings", "readonly", (s) => s.get(key));
}

export function saveSetting(key: string, value: unknown): Promise<unknown> {
  return run("settings", "readwrite", (s) => s.put(value, key));
}

export interface LibraryEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pageCount: number;
}

export const notebookKey = (id: string) => `nb-${id}`;

export async function listLibrary(): Promise<LibraryEntry[]> {
  const all = await run<LibraryEntry[]>("library", "readonly", (s) => s.getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getLibraryEntry(id: string): Promise<LibraryEntry | undefined> {
  return run<LibraryEntry | undefined>("library", "readonly", (s) => s.get(id));
}

export function putLibraryEntry(entry: LibraryEntry): Promise<unknown> {
  return run("library", "readwrite", (s) => s.put(entry, entry.id));
}

// Removes a notebook completely: its pages and every imported PDF and
// pasted picture it uses.
export async function deleteLibraryNotebook(id: string): Promise<void> {
  const nb = await loadNotebook(notebookKey(id));
  if (nb) {
    for (const docId of Object.keys(nb.pdfNames)) await deleteKey("pdfs", docId);
    const blobs = new Set(nb.pages.flatMap((p) => (p.images ?? []).map((im) => im.blobId)));
    for (const blobId of blobs) await deleteKey("images", blobId);
  }
  await deleteKey("notebooks", notebookKey(id));
  await deleteKey("library", id);
}
