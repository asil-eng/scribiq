"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Download, Ellipsis, FileUp, Moon, Pencil, Plus, Search, Sun, Trash } from "lucide-react";
import { newId, type Notebook } from "@/lib/notes/model";
import { drawPattern, drawStrokes, isDarkPage, PAPER_DARK, PAPER_LIGHT } from "@/lib/notes/ink";
import {
  deleteLibraryNotebook,
  listLibrary,
  loadNotebook,
  notebookKey,
  putLibraryEntry,
  type LibraryEntry,
} from "@/lib/notes/storage";
import { exportBackup, importBackup } from "@/lib/scribiq/backup";

// Scribiq's home: every notebook on this device, newest first. There's no
// account and no limit - notebooks are stored in this browser, so the only
// limit is the device's own storage.

function formatWhen(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function formatBytes(n: number) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

// Dark theme choice, shared with the notebook (same saved setting).
const THEME_KEY = "notes-ui-theme";
const themeListeners = new Set<() => void>();
const subscribeTheme = (cb: () => void) => {
  themeListeners.add(cb);
  return () => themeListeners.delete(cb);
};
const readDark = () => {
  try {
    return localStorage.getItem(THEME_KEY) === "dark";
  } catch {
    return false;
  }
};

export function ScribiqLibrary() {
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [storage, setStorage] = useState<{ used: number; quota: number; persisted: boolean } | null>(null);
  const dark = useSyncExternalStore(subscribeTheme, readDark, () => false);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setEntries(await listLibrary());
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      const persisted = (await navigator.storage.persisted?.()) ?? false;
      setStorage({ used: est.usage ?? 0, quota: est.quota ?? 0, persisted });
    }
  }, []);

  useEffect(() => {
    // (Loaded from the browser's database, which is asynchronous anyway.)
    void Promise.resolve().then(refresh);
    // Ask the browser to keep these notebooks for good (not clear them when
    // the disk gets full).
    void navigator.storage?.persist?.().then(() => refresh());
  }, [refresh]);

  const toggleDark = () => {
    try {
      localStorage.setItem(THEME_KEY, dark ? "light" : "dark");
    } catch {}
    themeListeners.forEach((cb) => cb());
  };

  const open = (id: string) => {
    // A full page load on purpose: it's what makes opening notebooks work
    // offline (the offline helper serves the saved page).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = `/notebook?id=${encodeURIComponent(id)}`;
  };

  const create = async () => {
    const name = window.prompt("Name your notebook", `Notebook ${(entries?.length ?? 0) + 1}`);
    if (name === null) return;
    const now = Date.now();
    const id = newId();
    await putLibraryEntry({ id, title: name.trim() || "Untitled", createdAt: now, updatedAt: now, pageCount: 1 });
    open(id);
  };

  const rename = async (e: LibraryEntry) => {
    setMenuFor(null);
    const name = window.prompt("Rename notebook", e.title);
    if (!name?.trim()) return;
    await putLibraryEntry({ ...e, title: name.trim() });
    void refresh();
  };

  const remove = async (e: LibraryEntry) => {
    setMenuFor(null);
    if (!window.confirm(`Delete "${e.title}"? This can't be undone - download a backup first if you might need it.`)) return;
    await deleteLibraryNotebook(e.id);
    void refresh();
  };

  const backup = async (e: LibraryEntry) => {
    setMenuFor(null);
    try {
      const blob = await exportBackup(e.id, e.title);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${e.title.replace(/[^\w\- ]+/g, "").trim() || "notebook"}.scribiq`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Couldn't make the backup.");
    }
  };

  const restore = async (file: File) => {
    try {
      await importBackup(file);
      void refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Couldn't open that backup.");
    }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (entries ?? []).filter((e) => !q || e.title.toLowerCase().includes(q));
  }, [entries, query]);

  return (
    <div className={`${dark ? "dark" : ""} min-h-screen`}>
      <div className="min-h-screen bg-neutral-100 text-neutral-900 dark:bg-[#0c0c0e] dark:text-neutral-100">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-neutral-200 bg-white/90 px-4 backdrop-blur dark:border-neutral-800 dark:bg-[#18181b]/90">
          {/* eslint-disable-next-line @next/next/no-img-element -- tiny static logo, must work offline */}
          <img src={dark ? "/scribiq-mark-dark.png" : "/scribiq-mark.png"} alt="" className="h-8 w-auto" />
          <span className="text-lg font-semibold tracking-tight">Scribiq</span>
          <div className="ml-4 flex max-w-sm flex-1 items-center gap-2 rounded-lg bg-neutral-100 px-3 py-1.5 dark:bg-neutral-800">
            <Search size={16} className="text-neutral-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notebooks"
              className="w-full bg-transparent text-sm outline-none placeholder:text-neutral-400"
            />
          </div>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
              title="Restore a notebook from a .scribiq backup file"
            >
              <FileUp size={16} /> Import backup
            </button>
            <button
              type="button"
              onClick={toggleDark}
              title={dark ? "Light theme" : "Dark theme"}
              className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".scribiq,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void restore(f);
              }}
            />
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-8">
          <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            <button
              type="button"
              onClick={() => void create()}
              className="group flex aspect-[3/4] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-300 text-neutral-500 hover:border-blue-500 hover:text-blue-600 dark:border-neutral-700"
            >
              <Plus size={32} />
              <span className="text-sm font-medium">New notebook</span>
            </button>

            {shown.map((e) => (
              <div key={e.id} className="relative">
                <button type="button" onClick={() => open(e.id)} className="block w-full text-left">
                  <div className="aspect-[3/4] overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm transition-shadow hover:shadow-md dark:border-neutral-800">
                    <NotebookCover id={e.id} updatedAt={e.updatedAt} />
                  </div>
                  <div className="mt-2 truncate text-sm font-medium">{e.title}</div>
                  <div className="text-xs text-neutral-500">
                    {formatWhen(e.updatedAt)} · {e.pageCount} {e.pageCount === 1 ? "page" : "pages"}
                  </div>
                </button>
                <button
                  type="button"
                  title="More"
                  onClick={() => setMenuFor(menuFor === e.id ? null : e.id)}
                  className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg bg-white/90 text-neutral-600 shadow-sm hover:bg-white dark:bg-neutral-800/90 dark:text-neutral-300"
                >
                  <Ellipsis size={16} />
                </button>
                {menuFor === e.id && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setMenuFor(null)} />
                    <div className="absolute right-2 top-11 z-30 w-48 rounded-xl border border-neutral-200 bg-white p-1 text-sm shadow-lg dark:border-neutral-700 dark:bg-[#1f1f23]">
                      <button type="button" onClick={() => void rename(e)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 hover:bg-neutral-100 dark:hover:bg-neutral-800">
                        <Pencil size={15} /> Rename
                      </button>
                      <button type="button" onClick={() => void backup(e)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 hover:bg-neutral-100 dark:hover:bg-neutral-800">
                        <Download size={15} /> Download backup
                      </button>
                      <button type="button" onClick={() => void remove(e)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-red-600 hover:bg-neutral-100 dark:hover:bg-neutral-800">
                        <Trash size={15} /> Delete
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>

          {entries && entries.length === 0 && (
            <div className="mt-10 flex flex-col items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element -- static logo, must work offline */}
              <img src={dark ? "/scribiq-logo-dark.png" : "/scribiq-logo.png"} alt="Scribiq" className="h-40 w-auto" />
              <p className="text-center text-sm text-neutral-500">
                No notebooks yet. Make your first one - there&apos;s no limit on how many.
              </p>
            </div>
          )}

          <footer className="mt-14 space-y-1 text-center text-xs text-neutral-500">
            <p>
              Your notebooks are saved in this browser on this device - nothing is uploaded. Use &quot;Download
              backup&quot; to keep a copy or move a notebook to another device.
            </p>
            {storage && (
              <p>
                Using {formatBytes(storage.used)}
                {storage.quota ? ` of about ${formatBytes(storage.quota)} available` : ""}
                {storage.persisted ? " · kept permanently by the browser" : ""}
              </p>
            )}
          </footer>
        </main>
      </div>
    </div>
  );
}

// First page of a notebook, drawn small.
function NotebookCover({ id, updatedAt }: { id: string; updatedAt: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [nb, setNb] = useState<Notebook | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void loadNotebook(notebookKey(id)).then((n) => {
      if (!cancelled) setNb(n ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [id, updatedAt]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const d = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    const ctx = canvas.getContext("2d")!;
    const page = nb?.pages[0];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = page && isDarkPage(page) ? PAPER_DARK : PAPER_LIGHT;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!page) return;
    const s = Math.min(w / page.width, h / page.height);
    ctx.setTransform(s * d, 0, 0, s * d, ((w - page.width * s) / 2) * d, 0);
    if (page.background.kind === "blank") drawPattern(ctx, page);
    else {
      ctx.fillStyle = "#f4f4f5";
      ctx.fillRect(0, 0, page.width, page.height);
    }
    drawStrokes(ctx, page.strokes, isDarkPage(page));
  }, [nb]);

  return <canvas ref={ref} className="h-full w-full" />;
}
