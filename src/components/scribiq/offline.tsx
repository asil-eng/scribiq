"use client";

import { useEffect } from "react";

// Registers Scribiq's offline helper (public/scribiq-sw.js), which keeps the
// app's own files so it opens without a connection.
export function ScribiqOffline() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/scribiq-sw.js").catch(() => {});
  }, []);
  return null;
}
