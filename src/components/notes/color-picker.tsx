"use client";

import { useState } from "react";
import { Check, Plus } from "lucide-react";

// Colour picker for the notebook's customisable colour slot: ready-made
// colours, your own saved colours, and recently used ones.

export const PRESET_COLORS = [
  // bright
  "#ef4444", "#f97316", "#facc15", "#4ade80", "#22d3ee", "#60a5fa", "#a78bfa", "#f472b6",
  // deep
  "#991b1b", "#9a3412", "#a16207", "#166534", "#155e75", "#1e40af", "#5b21b6", "#9d174d",
  // neutrals ("#111111" is the notebook's black, shown white on dark paper)
  "#ffffff", "#e5e5e5", "#a3a3a3", "#525252", "#111111", "#15803d", "#7c3aed", "#0d9488",
];

type Tab = "presets" | "custom" | "history";

export function ColorPicker({
  title,
  value,
  customColors,
  history,
  onPick,
  onAddCustom,
  onClose,
}: {
  title: string;
  value: string;
  customColors: string[];
  history: string[];
  onPick: (color: string) => void;
  onAddCustom: (color: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("presets");
  const [draft, setDraft] = useState(value);
  const [hex, setHex] = useState(value);

  const swatch = (c: string) => (
    <button
      key={c}
      type="button"
      title={c}
      onClick={() => onPick(c)}
      className="relative flex h-7 w-7 items-center justify-center rounded-full border border-black/10"
      style={{ background: c }}
    >
      {value.toLowerCase() === c.toLowerCase() && (
        <Check size={14} strokeWidth={3} className={isLight(c) ? "text-black" : "text-white"} />
      )}
    </button>
  );

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute left-1/2 top-full z-40 mt-2 w-[19rem] -translate-x-1/2 rounded-2xl border border-neutral-200 bg-white p-3 shadow-xl dark:border-neutral-700 dark:bg-[#1f1f23]">
        <div className="mb-2 text-center text-sm font-semibold">{title}</div>
        <div className="mb-3 grid grid-cols-3 rounded-lg bg-neutral-100 p-0.5 text-xs font-medium dark:bg-neutral-800">
          {(["presets", "custom", "history"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`rounded-md py-1.5 ${tab === t ? "bg-white shadow-sm dark:bg-neutral-600" : "text-neutral-500"}`}
            >
              {t === "presets" ? "Presets" : t === "custom" ? "Custom" : "History"}
            </button>
          ))}
        </div>

        {tab === "presets" && <div className="grid grid-cols-8 justify-items-center gap-2">{PRESET_COLORS.map(swatch)}</div>}

        {tab === "custom" && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setHex(e.target.value);
                  onPick(e.target.value);
                }}
                className="h-12 w-16 cursor-pointer rounded-lg border border-neutral-200 bg-transparent dark:border-neutral-700"
                title="Pick any colour"
              />
              <input
                value={hex}
                onChange={(e) => {
                  setHex(e.target.value);
                  const v = e.target.value.trim();
                  if (/^#?[0-9a-fA-F]{6}$/.test(v)) {
                    const c = v.startsWith("#") ? v : `#${v}`;
                    setDraft(c);
                    onPick(c);
                  }
                }}
                className="h-9 w-24 rounded-lg border border-neutral-200 bg-transparent px-2 font-mono text-xs dark:border-neutral-700"
                placeholder="#RRGGBB"
              />
              <button
                type="button"
                onClick={() => onAddCustom(draft)}
                className="ml-auto flex h-9 items-center gap-1 rounded-lg bg-neutral-900 px-3 text-xs font-medium text-white dark:bg-white dark:text-black"
                title="Save to my colours"
              >
                <Plus size={14} /> Save
              </button>
            </div>
            <div>
              <div className="mb-1.5 text-xs text-neutral-500">My colours</div>
              {customColors.length === 0 ? (
                <p className="text-xs text-neutral-400">Pick a colour above and click Save.</p>
              ) : (
                <div className="grid grid-cols-8 justify-items-center gap-2">{customColors.map(swatch)}</div>
              )}
            </div>
          </div>
        )}

        {tab === "history" &&
          (history.length === 0 ? (
            <p className="py-2 text-center text-xs text-neutral-400">Colours you pick will show up here.</p>
          ) : (
            <div className="grid grid-cols-8 justify-items-center gap-2">{history.map(swatch)}</div>
          ))}
      </div>
    </>
  );
}

function isLight(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return r * 0.299 + g * 0.587 + b * 0.114 > 170;
}
