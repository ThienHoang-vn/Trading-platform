"use client";

import { useEffect, useRef } from "react";

import { DRAWING_COLORS } from "@/lib/constants";
import { formatPrice } from "@/lib/format";
import type { Drawing } from "@/lib/types";

interface DrawingEditorProps {
  drawing: Drawing;
  x: number;
  y: number;
  containerWidth: number;
  containerHeight: number;
  decimals: number;
  tickSize: number;
  onChange: (id: string, patch: Partial<Drawing>) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const WIDTHS = [1, 2, 3, 4];

const TOOL_LABELS: Record<Drawing["tool"], string> = {
  trendline: "Trend line",
  hline: "Horizontal level",
  rect: "Zone / Box",
  fib: "Fibonacci retracement",
  position: "Long / Short position",
};

export default function DrawingEditor({
  drawing,
  x,
  y,
  containerWidth,
  containerHeight,
  decimals,
  tickSize,
  onChange,
  onDelete,
  onClose,
}: DrawingEditorProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (event: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) onClose();
    };
    // Defer: the double-click that opened the editor must not instantly close it.
    const timer = window.setTimeout(() => {
      document.addEventListener("pointerdown", handleOutside);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", handleOutside);
    };
  }, [onClose]);

  const panelWidth = 236;
  const panelHeight = drawing.tool === "position" ? 300 : 258;
  const left = Math.max(8, Math.min(x + 14, containerWidth - panelWidth - 8));
  const top = Math.max(8, Math.min(y + 14, containerHeight - panelHeight - 8));

  const supportsOpacity = drawing.tool === "rect" || drawing.tool === "fib" || drawing.tool === "position";
  const isPosition = drawing.tool === "position";

  return (
    <div
      ref={panelRef}
      className="absolute z-30 w-[236px] rounded-md border border-edge bg-[#0b1017]/97 p-3 text-[11px] text-slate-300 shadow-2xl shadow-black/60"
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="mb-3 flex items-center justify-between">
        <div>
          <div className="text-[11px] font-semibold text-slate-100">{TOOL_LABELS[drawing.tool]}</div>
          <div className="text-[10px] text-slate-500">
            {drawing.points.map((point) => formatPrice(point.price, decimals)).join("  →  ")}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-edge px-1.5 text-[13px] leading-none text-slate-400 hover:border-slate-500 hover:text-slate-200"
          aria-label="Close"
        >
          ×
        </button>
      </div>

      <div className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">Color</div>
      <div className="mb-3 flex items-center gap-1.5">
        {DRAWING_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            onClick={() => onChange(drawing.id, { color })}
            className="h-5 w-5 rounded-full border transition"
            style={{
              background: color,
              borderColor: drawing.color.toLowerCase() === color.toLowerCase() ? "#e2e8f0" : "transparent",
              transform: drawing.color.toLowerCase() === color.toLowerCase() ? "scale(1.1)" : undefined,
            }}
            aria-label={`Color ${color}`}
          />
        ))}
        <label className="ml-auto h-5 w-5 overflow-hidden rounded-full border border-edge" title="Custom color">
          <input
            type="color"
            value={drawing.color}
            onChange={(event) => onChange(drawing.id, { color: event.target.value })}
            className="h-6 w-6 cursor-pointer"
          />
        </label>
      </div>

      <div className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">Width</div>
      <div className="mb-3 flex items-center gap-1.5">
        {WIDTHS.map((width) => (
          <button
            key={width}
            type="button"
            onClick={() => onChange(drawing.id, { width })}
            className={`h-6 flex-1 rounded border text-[11px] ${
              drawing.width === width
                ? "border-cyan-500/60 bg-cyan-500/10 text-cyan-300"
                : "border-edge text-slate-400 hover:border-slate-600"
            }`}
          >
            {width}px
          </button>
        ))}
      </div>

      {supportsOpacity && (
        <div className="mb-3">
          <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-500">
            <span>Opacity</span>
            <span className="text-slate-400">{Math.round(drawing.opacity * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.04}
            max={0.9}
            step={0.02}
            value={drawing.opacity}
            onChange={(event) => onChange(drawing.id, { opacity: Number(event.target.value) })}
            className="h-1 w-full cursor-pointer accent-cyan-400"
          />
        </div>
      )}

      {isPosition && (
        <div className="mb-3">
          <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-500">
            <span>Risk : Reward</span>
            <span className="text-slate-400">
              1 : {(drawing.riskRatio ?? 2).toFixed(2).replace(/\.00$/, "")}
            </span>
          </div>
          <input
            type="number"
            min={0.25}
            max={10}
            step={0.25}
            value={drawing.riskRatio ?? 2}
            onChange={(event) =>
              onChange(drawing.id, { riskRatio: Math.max(0.25, Number(event.target.value) || 1) })
            }
            className="w-full rounded border border-edge bg-[#080d13] px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/60"
          />
          <div className="mt-1 text-[10px] text-slate-500">
            Stop loss is mirrored from entry by reward / R:R. Tick grid {tickSize}
          </div>
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => onDelete(drawing.id)}
          className="flex-1 rounded border border-rose-500/40 bg-rose-500/10 py-1.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
        >
          Delete
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex-1 rounded border border-edge py-1.5 text-[11px] text-slate-300 hover:border-slate-500"
        >
          Done
        </button>
      </div>

      <div className="mt-2 text-[10px] text-slate-500">
        Double-click a drawing to reopen · Delete / Backspace removes it
      </div>
    </div>
  );
}
