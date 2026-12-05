import type { ContractSpec, DrawingTool, SymbolInfo, SymbolKey, Timeframe } from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "http://127.0.0.1:8000";

export const API_URL = API_BASE;
export const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL?.replace(/\/$/, "") ?? `${API_BASE.replace(/^http/, "ws")}/ws/price`;

/** Used for the very first paint before /api/symbols responds. */
export const SYMBOL_FALLBACK: SymbolInfo[] = [
  { key: "ES", label: "E-mini S&P 500", cme_ticker: "ES=F", cfd_symbol: "OANDA:SPX500_USD", tick_size: 0.25, price_decimals: 2 },
  { key: "NQ", label: "E-mini Nasdaq 100", cme_ticker: "NQ=F", cfd_symbol: "OANDA:NAS100_USD", tick_size: 0.25, price_decimals: 2 },
  { key: "GC", label: "Gold Futures", cme_ticker: "GC=F", cfd_symbol: "OANDA:XAU_USD", tick_size: 0.1, price_decimals: 2 },
  { key: "CL", label: "Crude Oil (WTI)", cme_ticker: "CL=F", cfd_symbol: "OANDA:WTICO_USD", tick_size: 0.01, price_decimals: 2 },
];

export const SYMBOL_KEYS: SymbolKey[] = ["ES", "NQ", "GC", "CL"];

/** Contract specs for paper trading. Standard = E-mini; Micro = MES/MNQ/MGC/MCL. */
export const CONTRACT_SPECS: Record<SymbolKey, { standard: ContractSpec; micro: ContractSpec }> = {
  ES: {
    standard: { tickSize: 0.25, tickValue: 12.5, pointValue: 50 },
    micro: { tickSize: 0.25, tickValue: 1.25, pointValue: 5 },
  },
  NQ: {
    standard: { tickSize: 0.25, tickValue: 5.0, pointValue: 20 },
    micro: { tickSize: 0.25, tickValue: 0.5, pointValue: 2 },
  },
  GC: {
    standard: { tickSize: 0.1, tickValue: 10.0, pointValue: 100 },
    micro: { tickSize: 0.1, tickValue: 1.0, pointValue: 10 },
  },
  CL: {
    standard: { tickSize: 0.01, tickValue: 10.0, pointValue: 1000 },
    micro: { tickSize: 0.01, tickValue: 1.0, pointValue: 100 },
  },
};

export const TIMEFRAMES: { key: Timeframe; seconds: number; label: string }[] = [
  { key: "1m", seconds: 60, label: "1m" },
  { key: "5m", seconds: 300, label: "5m" },
  { key: "15m", seconds: 900, label: "15m" },
  { key: "1H", seconds: 3600, label: "1H" },
];

export const HISTORY_LIMIT = 5000;

export const DRAWING_COLORS = [
  "#22d3ee",
  "#f59e0b",
  "#a78bfa",
  "#34d399",
  "#f472b6",
  "#e2e8f0",
  "#ef4444",
  "#3b82f6",
];

export const DEFAULT_STYLE: Record<DrawingTool, { color: string; width: number; opacity: number }> = {
  trendline: { color: "#22d3ee", width: 2, opacity: 1 },
  hline: { color: "#f59e0b", width: 1, opacity: 1 },
  rect: { color: "#a78bfa", width: 1, opacity: 0.16 },
  fib: { color: "#34d399", width: 1, opacity: 0.9 },
  position: { color: "#22d3ee", width: 1, opacity: 0.2 },
};

export const TOOL_HINTS: Record<string, string> = {
  cursor: "Select and drag drawings · double-click to style · Delete to remove",
  trendline: "Drag between two points to draw a trend line",
  hline: "Click a price to draw a horizontal level",
  rect: "Drag to mark an order block / FVG zone",
  fib: "Drag from swing low to swing high for Fibonacci retracement",
  position: "Drag from your entry to your take profit (SL is derived from R:R)",
  measure: "Drag to measure ticks and percentage change",
};
