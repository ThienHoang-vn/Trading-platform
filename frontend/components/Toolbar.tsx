"use client";

import type { ReactElement, ReactNode } from "react";

import { TOOL_HINTS } from "@/lib/constants";
import type { ToolId } from "@/lib/types";

type IconProps = { className?: string };

const Icon = ({ children, className }: { children: ReactNode; className?: string }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} className={className ?? "h-[18px] w-[18px]"}>
    {children}
  </svg>
);

const ICONS: Record<ToolId, (props: IconProps) => ReactElement> = {
  cursor: () => (
    <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="currentColor">
      <path d="M5.5 2.8v12.4l3-3.1 1.9 4.3 2.1-.9-1.9-4.2 4.2-.5z" />
    </svg>
  ),
  trendline: () => (
    <Icon>
      <circle cx="4.6" cy="15.4" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="15.4" cy="4.6" r="1.7" fill="currentColor" stroke="none" />
      <line x1="5.9" y1="14.1" x2="14.1" y2="5.9" />
    </Icon>
  ),
  hline: () => (
    <Icon>
      <line x1="2" y1="10" x2="18" y2="10" />
      <rect x="2" y="8.6" width="2.8" height="2.8" fill="currentColor" stroke="none" />
      <rect x="15.2" y="8.6" width="2.8" height="2.8" fill="currentColor" stroke="none" />
    </Icon>
  ),
  rect: () => (
    <Icon>
      <rect x="3" y="4.5" width="14" height="11" rx="1" />
      <line x1="3" y1="15.5" x2="3" y2="12.5" />
      <line x1="17" y1="4.5" x2="17" y2="7.5" />
    </Icon>
  ),
  fib: () => (
    <Icon>
      <line x1="3" y1="4" x2="17" y2="4" />
      <line x1="3" y1="7.4" x2="17" y2="7.4" />
      <line x1="3" y1="10.5" x2="17" y2="10.5" />
      <line x1="3" y1="13" x2="17" y2="13" />
      <line x1="3" y1="16.2" x2="17" y2="16.2" />
    </Icon>
  ),
  position: () => (
    <Icon>
      <rect x="4" y="3" width="12" height="5.4" />
      <rect x="4" y="11.6" width="12" height="5.4" />
      <line x1="4" y1="10" x2="16" y2="10" strokeWidth={1.2} />
      <path d="M10 3.9v3.6M8.4 6l1.6 1.6L11.6 6" strokeWidth={1.2} />
    </Icon>
  ),
  measure: () => (
    <Icon>
      <line x1="3" y1="13.5" x2="17" y2="6.5" />
      <line x1="3" y1="10.8" x2="3" y2="16.2" />
      <line x1="17" y1="3.8" x2="17" y2="9.2" />
      <line x1="9.8" y1="8.7" x2="10.6" y2="10.3" strokeWidth={1.2} />
    </Icon>
  ),
};

const MAGNET_ICON = () => (
  <Icon>
    <path d="M5 3v7a5 5 0 0 0 10 0V3h-3v7a2 2 0 0 1-4 0V3z" />
    <line x1="5" y1="6.2" x2="8" y2="6.2" strokeWidth={1.2} />
    <line x1="12" y1="6.2" x2="15" y2="6.2" strokeWidth={1.2} />
  </Icon>
);

const TOOLS: { id: ToolId; label: string; icon: (props: IconProps) => ReactElement }[] = [
  { id: "cursor", label: "Cursor", icon: ICONS.cursor },
  { id: "trendline", label: "Trend line", icon: ICONS.trendline },
  { id: "hline", label: "Horizontal line", icon: ICONS.hline },
  { id: "rect", label: "Zone / Box", icon: ICONS.rect },
  { id: "fib", label: "Fibonacci", icon: ICONS.fib },
  { id: "position", label: "Long / Short position", icon: ICONS.position },
  { id: "measure", label: "Measure", icon: ICONS.measure },
];

interface ToolbarProps {
  tool: ToolId;
  magnet: boolean;
  onToolChange: (tool: ToolId) => void;
  onToggleMagnet: () => void;
  drawingCount: number;
}

export default function Toolbar({ tool, magnet, onToolChange, onToggleMagnet, drawingCount }: ToolbarProps) {
  return (
    <aside className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-edge bg-[#080d13] py-2">
      {TOOLS.map((item) => {
        const active = tool === item.id;
        const ItemIcon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            title={`${item.label} — ${TOOL_HINTS[item.id] ?? ""}`}
            aria-pressed={active}
            onClick={() => onToolChange(item.id)}
            className={`flex h-8 w-8 items-center justify-center rounded border transition ${
              active
                ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-300"
                : "border-transparent text-slate-400 hover:border-edge hover:bg-white/[0.03] hover:text-slate-200"
            }`}
          >
            <ItemIcon />
          </button>
        );
      })}

      <div className="my-1 h-px w-6 bg-edge" />

      <button
        type="button"
        title="Magnet mode — snap anchors to candle High/Low/Open/Close"
        aria-pressed={magnet}
        onClick={onToggleMagnet}
        className={`flex h-8 w-8 items-center justify-center rounded border transition ${
          magnet
            ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
            : "border-transparent text-slate-400 hover:border-edge hover:bg-white/[0.03] hover:text-slate-200"
        }`}
      >
        <MAGNET_ICON />
      </button>

      <div className="mt-auto flex flex-col items-center gap-1 pb-1">
        <span className="text-[9px] uppercase tracking-wider text-slate-600">draw</span>
        <span className="text-[10px] text-slate-500">{drawingCount}</span>
      </div>
    </aside>
  );
}
