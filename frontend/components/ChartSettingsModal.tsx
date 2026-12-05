"use client";

import { useEffect, useState } from "react";

import {
  DEFAULT_CHART_SETTINGS,
  lineStyleToLwc,
  type ChartSettings,
  type CrosshairStyleKey,
  type LineStyleKey,
  type TimezoneKey,
} from "@/lib/chartSettings";

interface Props {
  settings: ChartSettings;
  onChange: (patch: Partial<ChartSettings>) => void;
  onClose: () => void;
  onReset: () => void;
}

type Tab = "symbol" | "scales" | "timezone";

const TABS: { key: Tab; label: string }[] = [
  { key: "symbol", label: "Symbol" },
  { key: "scales", label: "Scales & Lines" },
  { key: "timezone", label: "Timezone & Session" },
];

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[11px] text-slate-300">{label}</span>
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-7 w-12 cursor-pointer rounded border border-edge bg-transparent"
      />
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5">
      <span className="text-[11px] text-slate-300">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-cyan-400"
      />
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  return (
    <div className="py-1.5">
      <div className="mb-1 flex items-center justify-between text-[11px] text-slate-300">
        <span>{label}</span>
        <span className="tabular-nums text-slate-400">{format ? format(value) : value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-cyan-400"
      />
    </div>
  );
}

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[11px] text-slate-300">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="rounded border border-edge bg-[#0b1017] px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/50"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export default function ChartSettingsModal({ settings, onChange, onClose, onReset }: Props) {
  const [tab, setTab] = useState<Tab>("symbol");

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="flex h-[520px] w-[720px] max-w-[92vw] max-h-[88vh] overflow-hidden rounded-lg border border-edge bg-[#080d13] shadow-2xl shadow-black/60">
        <aside className="flex w-44 shrink-0 flex-col border-r border-edge bg-[#060a10] p-2">
          <div className="mb-2 px-2 text-[10px] uppercase tracking-[0.2em] text-slate-500">Chart settings</div>
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`mb-1 block w-full rounded px-2 py-1.5 text-left text-[11px] transition ${
                tab === item.key
                  ? "bg-cyan-500/15 text-cyan-300"
                  : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
              }`}
            >
              {item.label}
            </button>
          ))}
          <div className="mt-auto pt-4">
            <button
              type="button"
              onClick={onReset}
              className="w-full rounded border border-edge px-2 py-1.5 text-[10px] text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
            >
              Reset to Defaults
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-edge px-4 py-2.5">
            <div className="text-[12px] font-semibold text-slate-100">
              {TABS.find((t) => t.key === tab)?.label}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
              aria-label="Close"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8}>
                <path d="M5 5l10 10M15 5L5 15" />
              </svg>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3">
            {tab === "symbol" && (
              <div className="space-y-4">
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Candle colors — Up</div>
                  <ColorRow label="Body" value={settings.upColor} onChange={(v) => onChange({ upColor: v })} />
                  <ColorRow label="Border" value={settings.upBorderColor} onChange={(v) => onChange({ upBorderColor: v })} />
                  <ColorRow label="Wick" value={settings.wickUpColor} onChange={(v) => onChange({ wickUpColor: v })} />
                </section>
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Candle colors — Down</div>
                  <ColorRow label="Body" value={settings.downColor} onChange={(v) => onChange({ downColor: v })} />
                  <ColorRow label="Border" value={settings.downBorderColor} onChange={(v) => onChange({ downBorderColor: v })} />
                  <ColorRow label="Wick" value={settings.wickDownColor} onChange={(v) => onChange({ wickDownColor: v })} />
                </section>
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Last price line</div>
                  <Toggle
                    label="Visible"
                    checked={settings.priceLineVisible}
                    onChange={(v) => onChange({ priceLineVisible: v })}
                  />
                  <Select<LineStyleKey>
                    label="Style"
                    value={settings.priceLineStyle}
                    options={[
                      { value: "solid", label: "Solid" },
                      { value: "dashed", label: "Dashed" },
                      { value: "dotted", label: "Dotted" },
                    ]}
                    onChange={(v) => onChange({ priceLineStyle: v })}
                  />
                </section>
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Synthetic bridge</div>
                  <Slider
                    label="Opacity"
                    value={settings.syntheticOpacity}
                    min={0.1}
                    max={1}
                    step={0.05}
                    onChange={(v) => onChange({ syntheticOpacity: v })}
                    format={(v) => `${Math.round(v * 100)}%`}
                  />
                  <Toggle
                    label="Show SYNTHETIC BRIDGE label"
                    checked={settings.syntheticLabel}
                    onChange={(v) => onChange({ syntheticLabel: v })}
                  />
                </section>
              </div>
            )}

            {tab === "scales" && (
              <div className="space-y-4">
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Grid lines</div>
                  <Toggle label="Vertical lines" checked={settings.vertLines} onChange={(v) => onChange({ vertLines: v })} />
                  <Toggle label="Horizontal lines" checked={settings.horzLines} onChange={(v) => onChange({ horzLines: v })} />
                  <ColorRow label="Grid color" value={settings.gridColor} onChange={(v) => onChange({ gridColor: v })} />
                  <Slider
                    label="Grid opacity"
                    value={settings.gridOpacity}
                    min={0}
                    max={1}
                    step={0.05}
                    onChange={(v) => onChange({ gridOpacity: v })}
                    format={(v) => `${Math.round(v * 100)}%`}
                  />
                </section>
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Crosshair</div>
                  <Select<CrosshairStyleKey>
                    label="Style"
                    value={settings.crosshairStyle}
                    options={[
                      { value: "solid", label: "Solid" },
                      { value: "dashed", label: "Dashed" },
                      { value: "dotted", label: "Dotted" },
                    ]}
                    onChange={(v) => onChange({ crosshairStyle: v })}
                  />
                </section>
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Scale behavior</div>
                  <Toggle label="Auto scale" checked={settings.autoScale} onChange={(v) => onChange({ autoScale: v })} />
                  <Toggle label="Countdown to bar close" checked={settings.countdown} onChange={(v) => onChange({ countdown: v })} />
                </section>
              </div>
            )}

            {tab === "timezone" && (
              <div className="space-y-4">
                <section>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Timezone</div>
                  <Select<TimezoneKey>
                    label="Display timezone"
                    value={settings.timezone}
                    options={[
                      { value: "exchange", label: "Exchange (America/New_York)" },
                      { value: "local", label: "Local (Asia/Ho_Chi_Minh)" },
                      { value: "utc", label: "UTC" },
                    ]}
                    onChange={(v) => onChange({ timezone: v })}
                  />
                  <div className="mt-2 text-[10px] leading-snug text-slate-500">
                    Applies to the time axis, hover tooltip and StatsPanel clock.
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export { DEFAULT_CHART_SETTINGS };
