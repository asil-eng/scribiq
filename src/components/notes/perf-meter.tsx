"use client";

import { useEffect, useState } from "react";

// Hidden speed meter for the notebook (Shift+D): frames per second, the
// slowest frame, main-thread stalls and how many pixels the canvases draw.
// Meant for checking real-world slowness on the teacher's own machine.
// Pinch diagnostics: the notebook counts its ctrl+wheel (pinch) events here.
export const pinchStats = { events: 0, totalDelta: 0, maxGapMs: 0, lastAt: 0, settles: 0, scrolls: 0 };

export function PerfMeter({ canvasPixels }: { canvasPixels: () => number }) {
  const [stats, setStats] = useState({
    fps: 0,
    worst: 0,
    longTasks: 0,
    longest: 0,
    px: 0,
    hidden: false,
    pinchEvents: 0,
    pinchDelta: 0,
    pinchGap: 0,
    vvScale: 1,
    settles: 0,
    scrolls: 0,
  });

  useEffect(() => {
    let frames = 0;
    let worst = 0;
    let last = performance.now();
    let windowStart = last;
    let raf = 0;
    let longTasks = 0;
    let longest = 0;
    const tick = (t: number) => {
      worst = Math.max(worst, t - last);
      last = t;
      frames++;
      if (t - windowStart >= 1000) {
        setStats({
          fps: Math.round((frames * 1000) / (t - windowStart)),
          worst: Math.round(worst),
          longTasks,
          longest: Math.round(longest),
          px: canvasPixels(),
          hidden: document.visibilityState === "hidden",
          pinchEvents: pinchStats.events,
          pinchDelta: Math.round(pinchStats.totalDelta * 10) / 10,
          pinchGap: Math.round(pinchStats.maxGapMs),
          vvScale: Math.round((window.visualViewport?.scale ?? 1) * 100) / 100,
          settles: pinchStats.settles,
          scrolls: pinchStats.scrolls,
        });
        pinchStats.settles = 0;
        pinchStats.scrolls = 0;
        pinchStats.events = 0;
        pinchStats.totalDelta = 0;
        pinchStats.maxGapMs = 0;
        frames = 0;
        worst = 0;
        longTasks = 0;
        longest = 0;
        windowStart = t;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    let obs: PerformanceObserver | null = null;
    try {
      obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          longTasks++;
          longest = Math.max(longest, e.duration);
        }
      });
      obs.observe({ type: "longtask", buffered: false });
    } catch {
      obs = null;
    }
    return () => {
      cancelAnimationFrame(raf);
      obs?.disconnect();
    };
  }, [canvasPixels]);

  const bad = stats.fps < 45 || stats.worst > 50;
  return (
    <div
      className={`pointer-events-none absolute bottom-3 left-3 z-20 rounded-lg px-3 py-2 font-mono text-[11px] leading-5 text-white shadow-lg ${
        bad ? "bg-red-600/90" : "bg-black/75"
      }`}
    >
      <div>
        {stats.fps} fps · slowest frame {stats.worst} ms
      </div>
      <div>
        stalls {stats.longTasks} (longest {stats.longest} ms)
      </div>
      <div>
        drawing {(stats.px / 1e6).toFixed(1)} MP · dpr {typeof window !== "undefined" ? window.devicePixelRatio : 1}
        {stats.hidden ? " · hidden" : ""}
      </div>
      <div>
        pinch {stats.pinchEvents}/s · delta {stats.pinchDelta} · gap {stats.pinchGap} ms · browser zoom {stats.vvScale}
      </div>
      <div>
        settles {stats.settles}/s · scroll events {stats.scrolls}/s
      </div>
    </div>
  );
}
