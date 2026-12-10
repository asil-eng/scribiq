"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NotesBoard } from "@/components/notes/notes-board";
import type { Notebook } from "@/lib/notes/model";
import { getLibraryEntry, notebookKey, putLibraryEntry, type LibraryEntry } from "@/lib/notes/storage";

// One notebook in Scribiq. The id comes from the address (?id=...), read in
// the browser, so the same page works offline for every notebook.
const noSubscribe = () => () => {};
const readId = () => new URLSearchParams(window.location.search).get("id");

export function ScribiqNotebook() {
  const id = useSyncExternalStore(noSubscribe, readId, () => null);
  const [entry, setEntry] = useState<LibraryEntry | null>(null);
  const entryRef = useRef<LibraryEntry | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const found = readId();
    if (!found) {
      window.location.replace("/");
      return;
    }
    void getLibraryEntry(found).then((e) => {
      const now = Date.now();
      const value = e ?? { id: found, title: "Untitled", createdAt: now, updatedAt: now, pageCount: 1 };
      entryRef.current = value;
      setEntry(value);
      if (!e) void putLibraryEntry(value);
    });
  }, []);

  useEffect(() => {
    if (entry) document.title = `${entry.title} - Scribiq`;
  }, [entry]);

  // Keep the library's "last edited" date and page count up to date.
  const onSaved = useCallback((nb: Notebook) => {
    const cur = entryRef.current;
    if (!cur) return;
    const next = { ...cur, updatedAt: Date.now(), pageCount: nb.pages.length };
    entryRef.current = next;
    void putLibraryEntry(next);
  }, []);

  const onRename = useCallback(() => {
    const cur = entryRef.current;
    if (!cur) return;
    const name = window.prompt("Rename notebook", cur.title);
    if (!name?.trim()) return;
    const next = { ...cur, title: name.trim() };
    entryRef.current = next;
    setEntry(next);
    void putLibraryEntry(next);
  }, []);

  if (!id || !entry) {
    return <div className="fixed inset-0 flex items-center justify-center text-sm text-neutral-500">Opening notebook...</div>;
  }
  return (
    <NotesBoard
      storageKey={notebookKey(id)}
      title={entry.title}
      onBack={() => {
        // Full page load on purpose (works offline via the saved page).
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = "/";
      }}
      onSaved={onSaved}
      onRename={onRename}
    />
  );
}
