"use client";

import { formatAge, formatPrice, formatSigned } from "@/lib/format";
import { formatTimeInZone, type TimezoneKey } from "@/lib/chartSettings";
import type { BasisMeta, ConnectionStatus, SymbolInfo, TickMessage } from "@/lib/types";

interface StatsPanelProps {
  symbol: SymbolInfo;
  tick: TickMessage | null;
  basis: BasisMeta | null;
  basisError: string | null;
  status: ConnectionStatus;
  feed: { connected: boolean; last_error: string; last_message_age: number | null } | null;
  finnhubConfigured: boolean;
  timezone?: TimezoneKey;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "CONNECTING",
  open: "LIVE",
  closed: "RECONNECTING",
  error: "OFFLINE",
};

const STATUS_COLOR: Record<ConnectionStatus, string> = {
  connecting: "bg-amber-400",
  open: "bg-emerald-400",
  closed: "bg-rose-500",
  error: "bg-rose-500",
};

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: "text-amber-300",
  open: "text-emerald-300",
  closed: "text-rose-300",
  error: "text-rose-300",
};

export default function StatsPanel({
  symbol,
  tick,
  basis,
  basisError,
  status,
  feed,
  finnhubConfigured,
  timezone = "utc",
}: StatsPanelProps) {
  const synthetic = tick?.price ?? null;
  const cfd = tick?.cfd_price ?? basis?.cfd_close ?? null;
  const basisValue = basis?.basis ?? (tick ? tick.basis : null);
  const basisAge = basis ? Math.max(0, Date.now() / 1000 - basis.updated_at) : null;
  const basisBarAge = basis?.bar_time ? Math.max(0, Date.now() / 1000 - basis.bar_time) : null;
  const basisBarOld = basisBarAge !== null && basisBarAge > 3600;
  const stale = basis?.stale ?? (basisAge !== null ? basisAge > (basis?.refresh_seconds ?? 900) * 2.5 : false);
  const basisResidual = basis?.residual ?? 0;
  const basisDrift = Math.abs(basisResidual) > (symbol.tick_size || 1) * 2;
  const source = tick?.source ?? basis?.source ?? "—";
  const basisReady = tick?.basis_ready ?? Boolean(basis);
  const basisTone =
    basisValue === null
      ? "text-slate-400"
      : basisDrift
        ? "text-amber-300"
        : basisValue > 0
          ? "text-emerald-300"
          : basisValue < 0
            ? "text-rose-300"
            : "text-slate-300";

  return (
    <div className="pointer-events-none absolute right-3 top-3 z-20 w-[212px] rounded-md border border-edge bg-[#080d13]/92 p-3 shadow-xl shadow-black/40 backdrop-blur-sm">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-[9px] uppercase tracking-[0.18em] text-slate-500">
            CME {symbol.key} · synthetic
          </div>
          <div className={`mt-0.5 text-[20px] font-semibold leading-none ${synthetic === null ? "text-slate-500" : "text-slate-100"}`}>
            {formatPrice(synthetic, symbol.price_decimals)}
          </div>
        </div>
        <span className="rounded-sm border border-cyan-500/40 bg-cyan-500/10 px-1 py-0.5 text-[8px] font-semibold tracking-wider text-cyan-300">
          EST
        </span>
      </div>

      <div className="mt-2 flex items-center gap-1.5 text-[9px] text-slate-500">
        <span className={`h-1.5 w-1.5 rounded-full ${STATUS_COLOR[status]} ${status === "connecting" ? "animate-pulse" : ""}`} />
        <span className={STATUS_TEXT[status]}>{STATUS_LABEL[status]}</span>
        <span className="text-slate-600">·</span>
        <span className="truncate">{source}</span>
      </div>

      <div className="mt-2.5 space-y-1.5 border-t border-edge/70 pt-2 text-[10px]">
        <Row label="CFD" value={formatPrice(cfd, symbol.price_decimals)} sub={symbol.cfd_symbol.split(":").pop()} />
        <Row
          label="Basis"
          value={basisReady ? formatSigned(basisValue, 3) : "n/a"}
          tone={basisTone}
          sub={
            basisBarAge === null
              ? "waiting for delayed CME"
              : `bar ${formatAge(basisBarAge)} old${basisBarOld ? " · proxy" : ""}${basis?.samples && basis.samples > 1 ? ` · median ${basis.samples}` : ""}${basisDrift ? " · drift" : ""}`
          }
        />
        <Row label="Tick" value={`${symbol.tick_size}`} sub={`${symbol.cfd_symbol}`} />
      </div>

      <div className="mt-2.5 border-t border-edge/70 pt-2 text-[9px] text-slate-500">
        <div className="flex justify-between">
          <span>Feeds</span>
          <span className={feed?.connected ? "text-emerald-300/90" : "text-slate-500"}>
            {feed?.connected ? "finnhub live" : "fallback"}
          </span>
        </div>
        <div className="mt-1 flex justify-between">
          <span>Last tick</span>
          <span className="text-slate-400">{tick ? formatTimeInZone(tick.bar_time, timezone) : "—"}</span>
        </div>
        <div className="mt-1 flex justify-between">
          <span>Basis source</span>
          <span className="max-w-[110px] truncate text-right text-slate-400">
            {basis?.source ?? "—"}
          </span>
        </div>
      </div>

      {(!finnhubConfigured || basisError || stale) && (
        <div className="mt-2 rounded border border-amber-500/25 bg-amber-500/[0.06] px-2 py-1 text-[9px] leading-snug text-amber-200/80">
          {!finnhubConfigured
            ? "FINNHUB_API_KEY missing — using slow yfinance fallback."
            : basisError
              ? `Basis: ${basisError}`
              : "CME basis is stale; verify delayed data."}
        </div>
      )}

      <div className="mt-2 text-[8px] uppercase tracking-wider text-slate-600">
        synthetic = CFD + basis · not exchange data
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-slate-500">{label}</span>
      <span className="flex items-baseline gap-1.5 truncate">
        <span className={`font-medium ${tone ?? "text-slate-200"}`}>{value}</span>
        {sub && <span className="text-[8px] text-slate-600">{sub}</span>}
      </span>
    </div>
  );
}
