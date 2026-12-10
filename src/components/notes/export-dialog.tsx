"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Folder, X } from "lucide-react";
import type { NotePage } from "@/lib/notes/model";
import { loadSetting, saveSetting } from "@/lib/notes/storage";

// "Download as PDF" options, laid out like a print dialog: page thumbnails
// with tick boxes on the left; which pages, the file name and (where the
// browser allows it) the folder to save into on the right.

// Minimal typings for the File System Access API (Chrome, Edge, Opera).
// Safari and Firefox don't have it, and save to their Downloads folder.
type PermissionMode = { mode: "readwrite" };
export interface DirHandle {
  name: string;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<{
    createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  }>;
  queryPermission?(opts: PermissionMode): Promise<PermissionState>;
  requestPermission?(opts: PermissionMode): Promise<PermissionState>;
}
type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: "readwrite"; startIn?: DirHandle | "downloads" | "documents" }) => Promise<DirHandle>;
};

const FOLDER_KEY = "export-folder";
const THUMB_W = 150;

export interface ExportChoice {
  pageIndexes: number[]; // 0-based, in page order
  fileName: string; // ends in .pdf
  folder: DirHandle | null; // null = the browser's normal download
}

type RangeKind = "all" | "current" | "range" | "selection";

export function ExportDialog({
  pages,
  currentPage,
  defaultName,
  renderThumb,
  onExport,
  onClose,
}: {
  pages: NotePage[];
  currentPage: number; // 0-based
  defaultName: string;
  renderThumb: (page: NotePage, width: number) => React.ReactNode;
  onExport: (choice: ExportChoice) => void;
  onClose: () => void;
}) {
  const pageCount = pages.length;
  const canPickFolder = typeof window !== "undefined" && !!(window as PickerWindow).showDirectoryPicker;
  const [kind, setKind] = useState<RangeKind>("all");
  const [fromText, setFromText] = useState(String(currentPage + 1));
  const [toText, setToText] = useState(String(currentPage + 1));
  const [selected, setSelected] = useState<Set<number>>(() => new Set([currentPage]));
  const [name, setName] = useState(defaultName);
  const [folder, setFolder] = useState<DirHandle | null>(null);
  const lastClicked = useRef(currentPage);
  const listRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Start with the folder used last time, if any.
  useEffect(() => {
    if (!canPickFolder) return;
    loadSetting<DirHandle>(FOLDER_KEY)
      .then((h) => h && setFolder(h))
      .catch(() => {});
  }, [canPickFolder]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Open the sidebar at the page you're on.
  useEffect(() => {
    listRef.current?.querySelector(`[data-page="${currentPage}"]`)?.scrollIntoView({ block: "center" });
  }, [currentPage]);

  const from = parseInt(fromText, 10);
  const to = parseInt(toText, 10);
  const rangeError =
    kind !== "range"
      ? null
      : !Number.isFinite(from) || !Number.isFinite(to)
        ? "Enter both page numbers."
        : from < 1 || to > pageCount
          ? `Pages must be between 1 and ${pageCount}.`
          : from > to
            ? "The first page must come before the last page."
            : null;

  // The pages that will be exported, shown ticked in the sidebar.
  const chosen = useMemo(() => {
    if (kind === "all") return pages.map((_, i) => i);
    if (kind === "current") return [currentPage];
    if (kind === "range") return rangeError ? [] : Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
    return [...selected].sort((a, b) => a - b);
  }, [kind, pages, currentPage, rangeError, from, to, selected]);
  const chosenSet = useMemo(() => new Set(chosen), [chosen]);

  const cleanName = name.replace(/[\\/:*?"<>|]+/g, "").trim();
  const error =
    rangeError ??
    (kind === "selection" && chosen.length === 0 ? "Tick at least one page in the sidebar." : null) ??
    (cleanName ? null : "Enter a file name.");

  // Ticking a page in the sidebar switches to "Selection". Coming from
  // "All pages" it starts a fresh selection (picking a few pages out of
  // hundreds shouldn't mean unticking the rest); coming from the current
  // page or a range it builds on those. Shift-click ticks a run of pages.
  function togglePage(i: number, shift: boolean) {
    const next = kind === "selection" ? new Set(selected) : kind === "all" ? new Set<number>() : new Set(chosen);
    const on = !next.has(i);
    if (shift) {
      const [a, b] = [Math.min(lastClicked.current, i), Math.max(lastClicked.current, i)];
      for (let p = a; p <= b; p++) {
        if (on) next.add(p);
        else next.delete(p);
      }
    } else if (on) next.add(i);
    else next.delete(i);
    lastClicked.current = i;
    setSelected(next);
    setKind("selection");
  }

  async function chooseFolder() {
    try {
      const picked = await (window as PickerWindow).showDirectoryPicker!({
        id: "scribiq-export",
        mode: "readwrite",
        startIn: folder ?? "documents",
      });
      setFolder(picked);
      saveSetting(FOLDER_KEY, picked).catch(() => {});
    } catch {
      // Cancelled the picker - keep the current choice.
    }
  }

  function useDownloads() {
    setFolder(null);
    saveSetting(FOLDER_KEY, null).catch(() => {});
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (error) return;
    const fileName = /\.pdf$/i.test(cleanName) ? cleanName : `${cleanName}.pdf`;
    onExport({ pageIndexes: chosen, fileName, folder });
  }

  const radio = (value: RangeKind, label: React.ReactNode, hint?: string) => (
    <label className="flex cursor-pointer items-start gap-2.5 py-1.5 text-sm">
      <input
        type="radio"
        name="range"
        checked={kind === value}
        onChange={() => setKind(value)}
        className="mt-0.5 h-4 w-4 accent-blue-600"
      />
      <span>
        {label}
        {hint && <span className="mt-0.5 block text-xs text-neutral-500">{hint}</span>}
      </span>
    </label>
  );

  const numberInput = (value: string, set: (v: string) => void, label: string) => (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={pageCount}
      aria-label={label}
      value={value}
      onFocus={() => setKind("range")}
      onChange={(e) => {
        setKind("range");
        set(e.target.value);
      }}
      className="w-20 rounded-md border border-neutral-300 bg-white px-2 py-0.5 text-right text-sm dark:border-neutral-600 dark:bg-neutral-900"
    />
  );

  const section = "rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3 dark:border-neutral-700/60 dark:bg-white/[0.03]";
  const heading = "mb-1 text-sm font-medium";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        className="flex h-[min(88vh,760px)] w-full max-w-3xl overflow-hidden rounded-2xl border border-neutral-200 bg-white text-neutral-900 shadow-2xl dark:border-neutral-700 dark:bg-[#1f1f23] dark:text-neutral-100"
      >
        {/* Page sidebar */}
        <div ref={listRef} className="hidden w-56 shrink-0 overflow-y-auto border-r border-neutral-200 bg-neutral-100 px-4 pb-4 sm:block dark:border-neutral-700 dark:bg-[#18181b]">
          <div className="sticky top-0 z-10 -mx-4 mb-3 flex items-center justify-between border-b border-neutral-200 bg-neutral-100/95 px-4 py-2 text-xs backdrop-blur dark:border-neutral-700 dark:bg-[#18181b]/95">
            <span className="text-neutral-500">
              {chosen.length.toLocaleString()} of {pageCount.toLocaleString()} ticked
            </span>
            <span className="flex gap-1">
              <button type="button" onClick={() => setKind("all")} className="rounded px-1.5 py-0.5 hover:bg-neutral-200 dark:hover:bg-neutral-800">
                All
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelected(new Set());
                  setKind("selection");
                }}
                className="rounded px-1.5 py-0.5 hover:bg-neutral-200 dark:hover:bg-neutral-800"
              >
                None
              </button>
            </span>
          </div>
          {pages.map((p, i) => (
            <PageTile
              key={p.id}
              page={p}
              index={i}
              total={pageCount}
              checked={chosenSet.has(i)}
              root={listRef}
              renderThumb={renderThumb}
              onToggle={togglePage}
            />
          ))}
        </div>

        {/* Options */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between px-5 pt-4">
            <h2 id="export-title" className="text-base font-semibold">
              Download as PDF
            </h2>
            <button type="button" title="Close" onClick={onClose} className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800">
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 select-text">
            <div className={section}>
              <div className={heading}>Pages</div>
              {radio("all", `All ${pageCount.toLocaleString()} page${pageCount === 1 ? "" : "s"}`)}
              {radio("current", `Current page (${currentPage + 1})`)}
              {radio(
                "range",
                <span className="flex flex-wrap items-center gap-2">
                  Range from {numberInput(fromText, setFromText, "First page")} to {numberInput(toText, setToText, "Last page")}
                </span>
              )}
              {radio(
                "selection",
                kind === "selection" && chosen.length > 0 ? `Selection (${chosen.length} page${chosen.length === 1 ? "" : "s"})` : "Selection",
                "Tick pages in the sidebar. Shift-click to tick a run of pages."
              )}
            </div>

            <div className={section}>
              <label className="block">
                <span className={`${heading} block`}>File name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm dark:border-neutral-600 dark:bg-neutral-900"
                />
              </label>

              <div className="mt-3">
                <span className={`${heading} block`}>Save to</span>
                {canPickFolder ? (
                  <>
                    <div className="flex items-center gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm dark:border-neutral-600 dark:bg-neutral-900">
                        <Folder size={15} className="shrink-0 text-neutral-500" />
                        <span className="truncate">{folder ? folder.name : "Downloads (browser default)"}</span>
                      </div>
                      <button
                        type="button"
                        onClick={chooseFolder}
                        className="shrink-0 rounded-md border border-neutral-300 px-2.5 py-1.5 text-sm hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
                      >
                        Choose…
                      </button>
                    </div>
                    {folder && (
                      <button type="button" onClick={useDownloads} className="mt-1 text-xs text-neutral-500 underline hover:text-neutral-800 dark:hover:text-neutral-200">
                        Use Downloads instead
                      </button>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-neutral-500">This browser saves to its Downloads folder. Use Chrome or Edge to pick a folder.</p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-neutral-700">
            {error && <p className="mr-auto text-sm text-red-600">{error}</p>}
            <button type="button" onClick={onClose} className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800">
              Cancel
            </button>
            <button
              type="submit"
              disabled={!!error}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              Download{chosen.length > 0 && !error ? ` ${chosen.length.toLocaleString()} page${chosen.length === 1 ? "" : "s"}` : ""}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// One page in the sidebar. The thumbnail is only drawn while it's near
// the visible part of the list, so notebooks with thousands of pages open
// instantly and don't hold thousands of canvases in memory.
function PageTile({
  page,
  index,
  total,
  checked,
  root,
  renderThumb,
  onToggle,
}: {
  page: NotePage;
  index: number;
  total: number;
  checked: boolean;
  root: React.RefObject<HTMLDivElement | null>;
  renderThumb: (page: NotePage, width: number) => React.ReactNode;
  onToggle: (index: number, shift: boolean) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const h = Math.round((THUMB_W * page.height) / page.width);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root: root.current, rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  return (
    <button
      ref={ref}
      type="button"
      data-page={index}
      aria-pressed={checked}
      onClick={(e) => onToggle(index, e.shiftKey)}
      className={`relative mx-auto mb-4 block overflow-hidden rounded-md bg-white shadow-sm ring-offset-2 ring-offset-neutral-100 transition dark:ring-offset-[#18181b] ${
        checked ? "ring-2 ring-blue-600" : "opacity-60 hover:opacity-100"
      }`}
      style={{ width: THUMB_W, height: h }}
    >
      {visible && renderThumb(page, THUMB_W)}
      <span className="absolute inset-x-2 bottom-2 flex items-center justify-center gap-1.5 rounded-full bg-neutral-700/80 px-2 py-1 text-[11px] text-white backdrop-blur">
        <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${checked ? "border-blue-500 bg-blue-600" : "border-white/70"}`}>
          {checked && <Check size={10} strokeWidth={3.5} />}
        </span>
        Page {(index + 1).toLocaleString()} of {total.toLocaleString()}
      </span>
    </button>
  );
}

// Asks again for write access to a remembered folder (browsers drop it
// between visits). Must run from a click, which the Download button is.
export async function ensureFolderAccess(folder: DirHandle): Promise<boolean> {
  const opts = { mode: "readwrite" } as const;
  if (!folder.queryPermission || (await folder.queryPermission(opts)) === "granted") return true;
  return (await folder.requestPermission?.(opts)) === "granted";
}
