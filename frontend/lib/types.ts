export type SymbolKey = "ES" | "NQ" | "GC" | "CL";

export type Timeframe = "1m" | "5m" | "15m" | "1H";

export interface Bar {
  time: number; // unix seconds, bucket open
  open: number;
  high: number;
  low: number;
  close: number;
  /** True for candles projected from the CFD store (bridge), never CME prints. */
  synthetic?: boolean;
}

export interface SymbolInfo {
  key: SymbolKey;
  label: string;
  cme_ticker: string;
  cfd_symbol: string;
  tick_size: number;
  price_decimals: number;
}

export interface BasisMeta {
  symbol: string;
  basis: number;
  cme_close: number;
  cfd_close: number;
  bar_time: number;
  updated_at: number;
  refresh_seconds: number;
  source: string;
  age_seconds?: number;
  stale?: boolean;
  residual?: number;
  samples?: number;
}

export interface TickMessage {
  type: "tick";
  symbol: SymbolKey;
  price: number;
  cfd_price: number;
  basis: number;
  tick_size: number;
  bar_time: number;
  received_at: number;
  source: string;
  basis_ready: boolean;
}

export interface SnapshotMessage {
  type: "snapshot";
  symbol: SymbolKey;
  tick_size: number;
  price_decimals: number;
  cfd_symbol: string;
  cme_ticker: string;
  basis: BasisMeta | null;
  tick: TickMessage | null;
  basis_error: string | null;
}

export interface BasisMessage {
  type: "basis";
  symbol: SymbolKey;
  basis: BasisMeta;
}

export interface StatusMessage {
  type: "status";
  server_time: number;
  finnhub_configured?: boolean;
  feed?: {
    connected: boolean;
    last_message_age: number | null;
    last_error: string;
    connect_attempts: number;
    fallback_last_poll_age: number | null;
  };
  basis?: Record<string, BasisMeta>;
  basis_errors?: Record<string, string>;
  finnhub_connected?: boolean;
  reason?: string;
}

export type ServerMessage =
  | TickMessage
  | SnapshotMessage
  | BasisMessage
  | StatusMessage
  | { type: "hello"; finnhub_configured?: boolean; feed?: StatusMessage["feed"] }
  | { type: "pong" };

export interface HistoryBarResponse extends Bar {
  volume: number;
  is_synthetic?: boolean;
}

export interface HistoryResponse {
  symbol: SymbolKey;
  timeframe: Timeframe;
  timeframe_seconds: number;
  tick_size: number;
  price_decimals: number;
  cme_ticker: string;
  cfd_symbol: string;
  bars: HistoryBarResponse[];
  bridged_bars: number;
  bridge_error: string | null;
  basis: number | null;
  delay_minutes?: number;
  last_bar_time: number | null;
  served_at: number;
  error?: string;
}

export type DrawingTool = "trendline" | "hline" | "rect" | "fib" | "position";

export type ToolId = "cursor" | DrawingTool | "measure";

export interface Anchor {
  time: number; // unix seconds
  price: number;
}

export interface Drawing {
  id: string;
  tool: DrawingTool;
  points: Anchor[];
  color: string;
  width: number;
  opacity: number;
  /** position tool only: reward / risk. 2 means 1:2 R:R. */
  riskRatio?: number;
}

export type ConnectionStatus = "connecting" | "open" | "closed" | "error";

export type TradeSide = "long" | "short";

export interface ContractSpec {
  tickSize: number;
  tickValue: number;
  pointValue: number;
}

export interface Position {
  symbol: SymbolKey;
  side: TradeSide;
  qty: number;
  avgEntry: number;
  slTicks: number;
  tpTicks: number;
  slPrice: number | null;
  tpPrice: number | null;
}

export interface TradeRecord {
  id: string;
  symbol: SymbolKey;
  side: TradeSide;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  closedAt: number;
}

export type ExecutionKind = "market" | "sl" | "tp" | "limit";

export interface ExecutionRecord {
  id: string;
  symbol: SymbolKey;
  side: "buy" | "sell";
  kind: ExecutionKind;
  price: number;
  time: number;
  qty: number;
}

export interface PendingLimitOrder {
  id: string;
  symbol: SymbolKey;
  side: "buy" | "sell";
  qty: number;
  limitPrice: number;
  slTicks: number;
  tpTicks: number;
  bracketEnabled: boolean;
  createdAt: number;
}

export interface TradingState {
  balance: number;
  dailyRealizedPnl: number;
  dailyDate: string;
  positions: Position[];
  history: TradeRecord[];
  executions: ExecutionRecord[];
  pendingOrders: PendingLimitOrder[];
  miniMode: boolean;
  qty: number;
  slTicks: number;
  tpTicks: number;
  bracketEnabled: boolean;
}
