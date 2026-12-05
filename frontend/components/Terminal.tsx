"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { API_URL, HISTORY_LIMIT, SYMBOL_FALLBACK, TIMEFRAMES } from "@/lib/constants";
import { loadChartSettings, saveChartSettings, resetChartSettings } from "@/lib/chartSettings";
import type { ChartSettings } from "@/lib/chartSettings";
import { mergeTick } from "@/lib/market";
import { loadDrawings, saveDrawings } from "@/lib/storage";
import { usePaperTrading } from "@/lib/usePaperTrading";
import type {
  Bar,
  BasisMeta,
  Drawing,
  HistoryResponse,
  SymbolInfo,
  SymbolKey,
  Timeframe,
  ToolId,
} from "@/lib/types";
import { usePriceFeed } from "@/lib/usePriceFeed";

import PriceChart from "./PriceChart";
import ChartSettingsModal from "./ChartSettingsModal";
import OrderPanel from "./OrderPanel";
import StatsPanel from "./StatsPanel";
import Toolbar from "./Toolbar";

const DEFAULT_SYMBOL: SymbolKey = "ES";

export default function Terminal() {
  const [symbols, setSymbols] = useState<SymbolInfo[]>(SYMBOL_FALLBACK);
  const [symbol, setSymbol] = useState<SymbolKey>(DEFAULT_SYMBOL);
  const [timeframe, setTimeframe] = useState<Timeframe>("1m");
  const [tool, setTool] = useState<ToolId>("cursor");
  const [magnet, setMagnet] = useState(true);
  const [settings, setSettings] = useState<ChartSettings>(() => loadChartSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [resetViewToken, setResetViewToken] = useState(0);
  const [showExecutions, setShowExecutions] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try {
      return window.localStorage.getItem("cme-synth-show-executions:v1") !== "false";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem("cme-synth-show-executions:v1", String(showExecutions));
    } catch {
      // ignore
    }
  }, [showExecutions]);

  const [bars, setBars] = useState<Bar[]>([]);
  const [barsEpoch, setBarsEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [historyMeta, setHistoryMeta] = useState<HistoryResponse | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const drawingsSymbolRef = useRef<SymbolKey>(DEFAULT_SYMBOL);
  const drawingsRef = useRef<Drawing[]>([]);

  const feed = usePriceFeed(symbol);
  const trading = usePaperTrading(symbol, feed.tick?.price ?? null);

  const info = useMemo(
    () => symbols.find((item) => item.key === symbol) ?? SYMBOL_FALLBACK.find((item) => item.key === symbol) ?? SYMBOL_FALLBACK[0],
    [symbols, symbol]
  );
  const timeframeSeconds = useMemo(
    () => TIMEFRAMES.find((item) => item.key === timeframe)?.seconds ?? 60,
    [timeframe]
  );

  /* ------------------------------------------------------------ symbol catalog */
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_URL}/api/symbols`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((data: { symbols?: SymbolInfo[] }) => {
        if (controller.signal.aborted) return;
        if (Array.isArray(data.symbols) && data.symbols.length > 0) setSymbols(data.symbols);
      })
      .catch(() => {
        // Stale fallback mapping is fine; history/feed still work.
      });
    return () => controller.abort();
  }, []);

  /* -------------------------------------------------------------- history load */
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    setBars([]);
    setBarsEpoch((value) => value + 1);

    fetch(
      `${API_URL}/api/history?symbol=${symbol}&timeframe=${timeframe}&limit=${HISTORY_LIMIT}&bridge=true`,
      { signal: controller.signal }
    )
      .then(async (response) => {
        if (!response.ok) throw new Error(`History HTTP ${response.status}`);
        return (await response.json()) as HistoryResponse;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data.error) throw new Error(data.error);
        setBars(
          (data.bars ?? []).map((bar) => ({
            time: bar.time,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            synthetic: bar.is_synthetic === true,
          }))
        );
        setBarsEpoch((value) => value + 1);
        setHistoryMeta(data);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : "Failed to load history");
        setLoading(false);
      });

    return () => controller.abort();
  }, [symbol, timeframe, reloadToken]);

  /* ------------------------------------------------------- live ticks -> candles */
  useEffect(() => {
    if (!feed.tick || feed.tick.symbol !== symbol) return;
    setBars((previous) => mergeTick(previous, feed.tick as { price: number; bar_time: number }, timeframeSeconds));
  }, [feed.tick, symbol, timeframeSeconds]);

  /* ---------------------------------------------------------------- drawing store */
  useEffect(() => {
    drawingsSymbolRef.current = symbol;
    const loaded = loadDrawings(symbol);
    drawingsRef.current = loaded;
    setDrawings(loaded);
  }, [symbol]);

  const changeDrawings = useCallback((next: Drawing[]) => {
    drawingsRef.current = next;
    setDrawings(next);
    saveDrawings(drawingsSymbolRef.current, next);
  }, []);

  /* ------------------------------------------------------------------- fallbacks */
  const historyBasisMeta: BasisMeta | null =
    feed.basis ??
    (historyMeta?.basis !== null && historyMeta?.basis !== undefined
      ? {
          symbol,
          basis: historyMeta.basis,
          cme_close: 0,
          cfd_close: 0,
          bar_time: historyMeta.last_bar_time ?? 0,
          updated_at: historyMeta.served_at,
          refresh_seconds: 900,
          source: "history",
        }
      : null);

  const status = feed.status;
  const retry = () => setReloadToken((value) => value + 1);

  const updateSettings = useCallback((patch: Partial<ChartSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      saveChartSettings(next);
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    setSettings(resetChartSettings());
  }, []);

  // The badge follows the feed pipeline, not just the socket handshake: green
  // only while the server reports Finnhub live, amber while it reconnects.
  const live = status === "open" && (feed.feed?.connected ?? false);
  const badgeLabel = live
    ? "WS LIVE"
    : status === "connecting"
      ? "WS CONNECTING"
      : "WS RECONNECTING";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#05080c]">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-edge bg-[#080d13] px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-gradient-to-br from-cyan-300 to-blue-600 shadow-[0_0_10px_rgba(34,211,238,0.7)]" />
          <div className="leading-tight">
            <div className="text-[12px] font-semibold tracking-wide text-slate-100">
              CME<span className="text-cyan-400">SYNTH</span>
            </div>
            <div className="hidden text-[8px] uppercase tracking-[0.22em] text-slate-600 sm:block">
              synthetic terminal
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded border border-edge bg-black/20 p-0.5">
          {symbols.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setSymbol(item.key)}
              className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                symbol === item.key
                  ? "bg-cyan-500/15 text-cyan-300"
                  : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
              }`}
              title={`${item.label} — CME ${item.cme_ticker} / ${item.cfd_symbol}`}
            >
              {item.key}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded border border-edge bg-black/20 p-0.5">
          {TIMEFRAMES.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTimeframe(item.key)}
              className={`rounded px-2 py-1 text-[11px] transition ${
                timeframe === item.key
                  ? "bg-white/[0.09] text-slate-100"
                  : "text-slate-500 hover:text-slate-300"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-3">
          <div className="hidden text-right leading-tight md:block">
            <div className="text-[11px] text-slate-300">{info.label}</div>
            <div className="text-[9px] text-slate-500">
              {info.cfd_symbol} · tick {info.tick_size}
            </div>
          </div>
          <div
            className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[9px] font-semibold tracking-wider transition-colors duration-300 ${
              live
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-amber-500/40 bg-amber-500/10 text-amber-300"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full transition-colors duration-300 ${
                live ? "bg-emerald-400" : "animate-pulse bg-amber-400"
              }`}
            />
            {badgeLabel}
          </div>
        </div>
      </header>

      {loadError && (
        <div className="flex flex-wrap items-center gap-2 border-b border-rose-500/25 bg-rose-500/[0.07] px-3 py-1.5 text-[10px] text-rose-200">
          <span className="font-semibold">History unavailable:</span>
          <span className="truncate">{loadError}</span>
          <span className="text-rose-200/70">
            yfinance can rate-limit or Yahoo may be slow — the chart keeps retrying.
          </span>
          <button
            type="button"
            onClick={retry}
            className="ml-auto rounded border border-rose-400/40 px-2 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/20"
          >
            Retry
          </button>
        </div>
      )}

      <main className="relative flex min-h-0 flex-1">
        <Toolbar
          tool={tool}
          magnet={magnet}
          drawingCount={drawings.length}
          onToolChange={setTool}
          onToggleMagnet={() => setMagnet((value) => !value)}
        />

        <div className="relative min-w-0 flex-1">
          <PriceChart
            symbol={symbol}
            timeframe={timeframe}
            timeframeSeconds={timeframeSeconds}
            bars={bars}
            barsEpoch={barsEpoch}
            tickSize={info.tick_size}
            priceDecimals={info.price_decimals}
            tool={tool}
            magnet={magnet}
            drawings={drawings}
            onDrawingsChange={changeDrawings}
            onToolChange={setTool}
            loading={loading}
            settings={settings}
            resetViewToken={resetViewToken}
            position={trading.positionForCurrent}
            currentPrice={feed.tick?.price ?? null}
            miniMode={trading.state.miniMode}
            onSetStopLoss={trading.setStopLossPrice}
            onSetTakeProfit={trading.setTakeProfitPrice}
            onSetLimitPrice={trading.setLimitPrice}
            onPlaceLimitOrder={trading.placeLimitOrder}
            onCancelAllLimitOrders={trading.cancelAllLimitOrders}
            executions={trading.state.executions.filter((item) => item.symbol === symbol)}
            pendingOrders={trading.state.pendingOrders.filter((item) => item.symbol === symbol)}
            showExecutions={showExecutions}
            onToggleShowExecutions={() => setShowExecutions((value) => !value)}
            onToggleAutoScale={() => updateSettings({ autoScale: !settings.autoScale })}
            onResetView={() => setResetViewToken((value) => value + 1)}
            onOpenSettings={() => setSettingsOpen(true)}
            onClearExecutionHistory={trading.clearExecutionHistory}
          />

          <StatsPanel
            symbol={info}
            tick={feed.tick}
            basis={historyBasisMeta}
            basisError={feed.basisError}
            status={status}
            feed={feed.feed ?? null}
            finnhubConfigured={feed.finnhubConfigured}
            timezone={settings.timezone}
          />
          <OrderPanel
            symbol={symbol}
            currentPrice={feed.tick?.price ?? null}
            priceDecimals={info.price_decimals}
            trading={trading}
          />
        </div>
      </main>

      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-edge bg-[#080d13] px-3 py-1.5 text-[9px] text-slate-500">
        <span>
          CME <span className="text-slate-400">{info.cme_ticker}</span> delayed via yfinance · CFD{" "}
          <span className="text-slate-400">{info.cfd_symbol}</span> via Finnhub
        </span>
        <span>
          synthetic = CFD + cached basis, snapped to {info.tick_size} tick ·{" "}
          {historyMeta?.delay_minutes !== undefined ? `~${historyMeta.delay_minutes}m delay` : "delay unknown"}
        </span>
        <span>
          {bars.length} bars
          {historyMeta?.bridged_bars ? ` · ${historyMeta.bridged_bars} bridged` : ""}
          {historyMeta?.bridge_error ? " · bridge skipped" : ""}
        </span>
        <span className="text-slate-600">
          {drawings.length} drawing{drawings.length === 1 ? "" : "s"} saved for {symbol} in localStorage
        </span>
        <span className="ml-auto text-amber-200/50">
          Estimates only — not CME exchange data. Trade at your own risk.
        </span>
      </footer>

      {settingsOpen && (
        <ChartSettingsModal
          settings={settings}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
          onReset={resetSettings}
        />
      )}
    </div>
  );
}
