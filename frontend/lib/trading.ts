import type { ExecutionKind, ExecutionRecord, PendingLimitOrder, Position, SymbolKey, TradeRecord, TradingState } from "./types";
import { CONTRACT_SPECS } from "./constants";

export function specFor(symbol: SymbolKey, miniMode: boolean) {
  const entry = CONTRACT_SPECS[symbol];
  return miniMode ? entry.micro : entry.standard;
}

export function todayKey(): string {
  try {
    return new Date().toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

const STORAGE_KEY = "cme-synth-paper-trading:v1";

export function loadTradingState(): TradingState {
  if (typeof window === "undefined") {
    return defaultState();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as Partial<TradingState>;
    const base = defaultState();
    return {
      ...base,
      ...parsed,
      positions: Array.isArray(parsed.positions) ? parsed.positions : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      executions: Array.isArray(parsed.executions) ? parsed.executions : [],
    pendingOrders: Array.isArray(parsed.pendingOrders) ? parsed.pendingOrders : [],
      dailyDate: typeof parsed.dailyDate === "string" ? parsed.dailyDate : base.dailyDate,
    };
  } catch {
    return defaultState();
  }
}

export function saveTradingState(state: TradingState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

function defaultState(): TradingState {
  return {
    balance: 50000,
    dailyRealizedPnl: 0,
    dailyDate: todayKey(),
    positions: [],
    history: [],
    executions: [],
    pendingOrders: [],
    miniMode: false,
    qty: 1,
    slTicks: 0,
    tpTicks: 0,
    bracketEnabled: false,
  };
}

export function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `t_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function pnlForPosition(side: "long" | "short", entry: number, exit: number, qty: number, pointValue: number): number {
  const diff = side === "long" ? exit - entry : entry - exit;
  return diff * qty * pointValue;
}

function makeTrade(symbol: SymbolKey, side: "long" | "short", qty: number, entryPrice: number, exitPrice: number, pnl: number): TradeRecord {
  return { id: makeId(), symbol, side, qty, entryPrice, exitPrice, pnl, closedAt: Math.floor(Date.now() / 1000) };
}

function makeExecution(symbol: SymbolKey, side: "buy" | "sell", kind: ExecutionKind, price: number, qty: number): ExecutionRecord {
  return { id: makeId(), symbol, side, kind, price, time: Math.floor(Date.now() / 1000), qty };
}

export function applyMarketOrder(
  state: TradingState,
  symbol: SymbolKey,
  side: "buy" | "sell",
  qty: number,
  price: number,
  miniMode: boolean,
  slTicks: number,
  tpTicks: number,
  bracketEnabled: boolean,
  executionKind: ExecutionKind = "market"
): TradingState {
  if (!Number.isFinite(price) || price <= 0 || qty <= 0) return state;
  const spec = specFor(symbol, miniMode);
  const pointValue = spec.pointValue;
  const tickSize = spec.tickSize;
  const newSide: "long" | "short" = side === "buy" ? "long" : "short";

  const existing = state.positions.find((p) => p.symbol === symbol) ?? null;
  const positions = state.positions.filter((p) => p.symbol !== symbol);
  let balance = state.balance;
  let daily = state.dailyRealizedPnl;
  const history = [...state.history];
  const executions = [...state.executions];

  if (existing && existing.side === newSide) {
    const newQty = existing.qty + qty;
    const newAvg = (existing.qty * existing.avgEntry + qty * price) / newQty;
    let slT = existing.slTicks;
    let tpT = existing.tpTicks;
    if (bracketEnabled && (slTicks > 0 || tpTicks > 0)) {
      slT = slTicks;
      tpT = tpTicks;
    }
    let slPrice: number | null = null;
    let tpPrice: number | null = null;
    if (slT > 0) slPrice = newSide === "long" ? newAvg - slT * tickSize : newAvg + slT * tickSize;
    if (tpT > 0) tpPrice = newSide === "long" ? newAvg + tpT * tickSize : newAvg - tpT * tickSize;
    positions.push({ symbol, side: newSide, qty: newQty, avgEntry: newAvg, slTicks: slT, tpTicks: tpT, slPrice, tpPrice });
    executions.unshift(makeExecution(symbol, newSide === "long" ? "buy" : "sell", executionKind, price, qty));
  } else if (existing && existing.side !== newSide) {
    const closeQty = Math.min(existing.qty, qty);
    const pnl = pnlForPosition(existing.side, existing.avgEntry, price, closeQty, pointValue);
    balance += pnl;
    daily += pnl;
    history.unshift(makeTrade(symbol, existing.side, closeQty, existing.avgEntry, price, pnl));
    executions.unshift(makeExecution(symbol, existing.side === "long" ? "sell" : "buy", executionKind, price, closeQty));
    const remainingExisting = existing.qty - closeQty;
    if (remainingExisting > 0) {
      positions.push({ ...existing, qty: remainingExisting });
    }
    const remaining = qty - closeQty;
    if (remaining > 0) {
      let slT = bracketEnabled ? slTicks : 0;
      let tpT = bracketEnabled ? tpTicks : 0;
      let slPrice: number | null = null;
      let tpPrice: number | null = null;
      if (slT > 0) slPrice = newSide === "long" ? price - slT * tickSize : price + slT * tickSize;
      if (tpT > 0) tpPrice = newSide === "long" ? price + tpT * tickSize : price - tpT * tickSize;
      positions.push({ symbol, side: newSide, qty: remaining, avgEntry: price, slTicks: slT, tpTicks: tpT, slPrice, tpPrice });
      executions.unshift(makeExecution(symbol, newSide === "long" ? "buy" : "sell", executionKind, price, remaining));
    }
  } else {
    let slT = bracketEnabled ? slTicks : 0;
    let tpT = bracketEnabled ? tpTicks : 0;
    let slPrice: number | null = null;
    let tpPrice: number | null = null;
    if (slT > 0) slPrice = newSide === "long" ? price - slT * tickSize : price + slT * tickSize;
    if (tpT > 0) tpPrice = newSide === "long" ? price + tpT * tickSize : price - tpT * tickSize;
    positions.push({ symbol, side: newSide, qty, avgEntry: price, slTicks: slT, tpTicks: tpT, slPrice, tpPrice });
    executions.unshift(makeExecution(symbol, newSide === "long" ? "buy" : "sell", executionKind, price, qty));
  }

  return {
    ...state,
    balance,
    dailyRealizedPnl: daily,
    positions,
    history: history.slice(0, 200),
    executions: executions.slice(0, 500),
  };
}

export function flattenSymbol(state: TradingState, symbol: SymbolKey, price: number, miniMode: boolean): TradingState {
  const pos = state.positions.find((p) => p.symbol === symbol);
  if (!pos) return state;
  const spec = specFor(symbol, miniMode);
  const pointValue = spec.pointValue;
  const exitPrice = Number.isFinite(price) && price > 0 ? price : pos.avgEntry;
  const pnl = pnlForPosition(pos.side, pos.avgEntry, exitPrice, pos.qty, pointValue);
  const balance = state.balance + pnl;
  const daily = state.dailyRealizedPnl + pnl;
  const history = [makeTrade(symbol, pos.side, pos.qty, pos.avgEntry, exitPrice, pnl), ...state.history].slice(0, 200);
  const positions = state.positions.filter((p) => p.symbol !== symbol);
  const executions = [makeExecution(symbol, pos.side === "long" ? "sell" : "buy", "market", exitPrice, pos.qty), ...state.executions].slice(0, 500);
  return { ...state, balance, dailyRealizedPnl: daily, positions, history, executions };
}

export function reversePosition(state: TradingState, symbol: SymbolKey, price: number): TradingState {
  const pos = state.positions.find((p) => p.symbol === symbol);
  if (!pos) return state;
  const qty = pos.qty;
  const closed = flattenSymbol(state, symbol, price, state.miniMode);
  const newSide: "buy" | "sell" = pos.side === "long" ? "sell" : "buy";
  return applyMarketOrder(
    closed,
    symbol,
    newSide,
    qty,
    Number.isFinite(price) && price > 0 ? price : pos.avgEntry,
    closed.miniMode,
    closed.slTicks,
    closed.tpTicks,
    closed.bracketEnabled
  );
}

export function checkStops(state: TradingState, symbol: SymbolKey, price: number, miniMode: boolean): TradingState {
  if (!Number.isFinite(price) || price <= 0) return state;
  const pos = state.positions.find((p) => p.symbol === symbol);
  if (!pos) return state;
  let triggered = false;
  let triggerPrice: number | null = null;
  let isSl = false;
  if (pos.side === "long") {
    if (pos.slPrice !== null && price <= pos.slPrice) {
      triggered = true;
      triggerPrice = pos.slPrice;
      isSl = true;
    } else if (pos.tpPrice !== null && price >= pos.tpPrice) {
      triggered = true;
      triggerPrice = pos.tpPrice;
      isSl = false;
    }
  } else {
    if (pos.slPrice !== null && price >= pos.slPrice) {
      triggered = true;
      triggerPrice = pos.slPrice;
      isSl = true;
    } else if (pos.tpPrice !== null && price <= pos.tpPrice) {
      triggered = true;
      triggerPrice = pos.tpPrice;
      isSl = false;
    }
  }
  if (!triggered || triggerPrice === null) return state;
  // close at trigger price
  const spec = specFor(symbol, miniMode);
  const pointValue = spec.pointValue;
  const exitPrice = triggerPrice;
  const pnl = pnlForPosition(pos.side, pos.avgEntry, exitPrice, pos.qty, pointValue);
  const balance = state.balance + pnl;
  const daily = state.dailyRealizedPnl + pnl;
  const history = [makeTrade(symbol, pos.side, pos.qty, pos.avgEntry, exitPrice, pnl), ...state.history].slice(0, 200);
  const positions = state.positions.filter((p) => p.symbol !== symbol);
  const executions = [makeExecution(symbol, pos.side === "long" ? "sell" : "buy", isSl ? "sl" : "tp", exitPrice, pos.qty), ...state.executions].slice(0, 500);
  return { ...state, balance, dailyRealizedPnl: daily, positions, history, executions };
}

export function placeLimitOrder(
  state: TradingState,
  symbol: SymbolKey,
  side: "buy" | "sell",
  qty: number,
  limitPrice: number,
  miniMode: boolean,
  slTicks: number,
  tpTicks: number,
  bracketEnabled: boolean
): TradingState {
  if (!Number.isFinite(limitPrice) || limitPrice <= 0 || qty <= 0) return state;
  const spec = specFor(symbol, miniMode);
  const tickSize = spec.tickSize > 0 ? spec.tickSize : 0.01;
  const snapped = Math.round(limitPrice / tickSize) * tickSize;
  const order: PendingLimitOrder = {
    id: makeId(),
    symbol,
    side,
    qty: Math.max(1, Math.floor(qty)),
    limitPrice: snapped,
    slTicks: bracketEnabled ? Math.max(0, Math.floor(slTicks)) : 0,
    tpTicks: bracketEnabled ? Math.max(0, Math.floor(tpTicks)) : 0,
    bracketEnabled,
    createdAt: Math.floor(Date.now() / 1000),
  };
  return { ...state, pendingOrders: [...state.pendingOrders, order] };
}

export function cancelLimitOrder(state: TradingState, orderId: string): TradingState {
  return { ...state, pendingOrders: state.pendingOrders.filter((order) => order.id !== orderId) };
}

export function cancelAllLimitOrders(state: TradingState, symbol: SymbolKey): TradingState {
  return { ...state, pendingOrders: state.pendingOrders.filter((order) => order.symbol !== symbol) };
}

export function updateLimitPrice(state: TradingState, orderId: string, price: number, miniMode: boolean): TradingState {
  const idx = state.pendingOrders.findIndex((order) => order.id === orderId);
  if (idx < 0) return state;
  const order = state.pendingOrders[idx];
  const spec = specFor(order.symbol, miniMode);
  const tickSize = spec.tickSize > 0 ? spec.tickSize : 0.01;
  const snapped = Math.round(price / tickSize) * tickSize;
  const nextOrder = { ...order, limitPrice: snapped };
  const pendingOrders = [...state.pendingOrders];
  pendingOrders[idx] = nextOrder;
  return { ...state, pendingOrders };
}

export function checkLimits(state: TradingState, symbol: SymbolKey, price: number, miniMode: boolean): TradingState {
  if (!Number.isFinite(price) || price <= 0) return state;
  const triggered = state.pendingOrders.filter((order) => {
    if (order.symbol !== symbol) return false;
    if (order.side === "buy") return price <= order.limitPrice;
    return price >= order.limitPrice;
  });
  if (triggered.length === 0) return state;
  let next = state;
  for (const order of triggered) {
    const side = order.side === "buy" ? "buy" : "sell";
    next = applyMarketOrder(
      next,
      symbol,
      side,
      order.qty,
      order.limitPrice,
      miniMode,
      order.slTicks,
      order.tpTicks,
      order.bracketEnabled,
      "limit"
    );
    next = {
      ...next,
      pendingOrders: next.pendingOrders.filter((item) => item.id !== order.id),
    };
  }
  return next;
}

export function updatePositionStop(
  state: TradingState,
  symbol: SymbolKey,
  which: "sl" | "tp",
  price: number | null,
  miniMode: boolean
): TradingState {
  const idx = state.positions.findIndex((p) => p.symbol === symbol);
  if (idx < 0) return state;
  const pos = state.positions[idx];
  const spec = specFor(symbol, miniMode);
  const tickSize = spec.tickSize > 0 ? spec.tickSize : 0.01;
  let slPrice = pos.slPrice;
  let tpPrice = pos.tpPrice;
  let slTicks = pos.slTicks;
  let tpTicks = pos.tpTicks;

  if (which === "sl") {
    if (price === null) {
      slPrice = null;
      slTicks = 0;
    } else {
      const snapped = Math.round(price / tickSize) * tickSize;
      slPrice = snapped;
      const ticks = pos.side === "long" ? (pos.avgEntry - snapped) / tickSize : (snapped - pos.avgEntry) / tickSize;
      slTicks = Math.max(0, Math.round(Math.abs(ticks)));
    }
  } else {
    if (price === null) {
      tpPrice = null;
      tpTicks = 0;
    } else {
      const snapped = Math.round(price / tickSize) * tickSize;
      tpPrice = snapped;
      const ticks = pos.side === "long" ? (snapped - pos.avgEntry) / tickSize : (pos.avgEntry - snapped) / tickSize;
      tpTicks = Math.max(0, Math.round(Math.abs(ticks)));
    }
  }

  const nextPos: Position = { ...pos, slPrice, tpPrice, slTicks, tpTicks };
  const positions = [...state.positions];
  positions[idx] = nextPos;
  return { ...state, positions };
}

export function unrealizedForPosition(pos: Position, price: number | null, miniMode: boolean): number {
  if (!price || !Number.isFinite(price)) return 0;
  const spec = specFor(pos.symbol, miniMode);
  const pointValue = spec.pointValue;
  return pos.side === "long"
    ? (price - pos.avgEntry) * pos.qty * pointValue
    : (pos.avgEntry - price) * pos.qty * pointValue;
}
