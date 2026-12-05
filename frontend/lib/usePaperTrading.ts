"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Position, SymbolKey, TradingState } from "./types";
import {
  applyMarketOrder,
  cancelAllLimitOrders as cancelAllLimitOrdersState,
  cancelLimitOrder as cancelLimitOrderState,
  checkLimits,
  checkStops,
  flattenSymbol,
  loadTradingState,
  reversePosition,
  saveTradingState,
  specFor,
  todayKey,
  unrealizedForPosition,
  placeLimitOrder as placeLimitOrderState,
  updateLimitPrice as updateLimitPriceState,
  updatePositionStop,
} from "./trading";

export function usePaperTrading(currentSymbol: SymbolKey, currentPrice: number | null) {
  const [state, setState] = useState<TradingState>(() => loadTradingState());
  const lastPriceRef = useRef<Partial<Record<SymbolKey, number>>>({});

  // Daily reset
  useEffect(() => {
    const today = todayKey();
    if (state.dailyDate !== today) {
      setState((prev) => ({ ...prev, dailyDate: today, dailyRealizedPnl: 0 }));
    }
  }, [state.dailyDate]);

  // Persist
  useEffect(() => {
    saveTradingState(state);
  }, [state]);

  // Cache latest price
  useEffect(() => {
    if (currentPrice !== null && Number.isFinite(currentPrice)) {
      lastPriceRef.current[currentSymbol] = currentPrice;
    }
  }, [currentSymbol, currentPrice]);

  // SL/TP triggers
  useEffect(() => {
    if (currentPrice === null || !Number.isFinite(currentPrice)) return;
    setState((prev) => {
      let next = checkStops(prev, currentSymbol, currentPrice, prev.miniMode);
      next = checkLimits(next, currentSymbol, currentPrice, next.miniMode);
      return next;
    });
  }, [currentPrice, currentSymbol]);

  const positionForCurrent = useMemo(
    () => state.positions.find((p) => p.symbol === currentSymbol) ?? null,
    [state.positions, currentSymbol]
  );

  const executeMarket = useCallback(
    (side: "buy" | "sell", qtyOverride?: number) => {
      const q = qtyOverride && qtyOverride > 0 ? qtyOverride : state.qty;
      const price = currentPrice ?? lastPriceRef.current[currentSymbol];
      if (price === undefined || price === null || !Number.isFinite(price)) return;
      setState((prev) =>
        applyMarketOrder(prev, currentSymbol, side, q, price, prev.miniMode, prev.slTicks, prev.tpTicks, prev.bracketEnabled)
      );
    },
    [currentSymbol, currentPrice, state.qty]
  );

  const flatten = useCallback(() => {
    const price = currentPrice ?? lastPriceRef.current[currentSymbol];
    const pos = state.positions.find((p) => p.symbol === currentSymbol);
    const fallback = pos ? pos.avgEntry : 0;
    const p = price !== undefined && price !== null && Number.isFinite(price) ? price : fallback;
    setState((prev) => flattenSymbol(prev, currentSymbol, p, prev.miniMode));
  }, [currentSymbol, currentPrice, state.positions]);

  const reverse = useCallback(() => {
    const price = currentPrice ?? lastPriceRef.current[currentSymbol];
    const pos = state.positions.find((p) => p.symbol === currentSymbol);
    const fallback = pos ? pos.avgEntry : 0;
    const p = price !== undefined && price !== null && Number.isFinite(price) ? price : fallback;
    setState((prev) => reversePosition(prev, currentSymbol, p));
  }, [currentSymbol, currentPrice, state.positions]);

  const unrealizedPnl = useMemo(() => {
    let total = 0;
    for (const pos of state.positions) {
      const price = pos.symbol === currentSymbol ? (currentPrice ?? lastPriceRef.current[pos.symbol] ?? null) : (lastPriceRef.current[pos.symbol] ?? null);
      total += unrealizedForPosition(pos, price, state.miniMode);
    }
    return total;
  }, [state.positions, currentSymbol, currentPrice, state.miniMode]);

  const setQty = useCallback((n: number) => {
    const v = Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
    setState((prev) => ({ ...prev, qty: v }));
  }, []);

  const setSlTicks = useCallback((n: number) => {
    const v = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    setState((prev) => ({ ...prev, slTicks: v }));
  }, []);

  const setTpTicks = useCallback((n: number) => {
    const v = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    setState((prev) => ({ ...prev, tpTicks: v }));
  }, []);

  const setBracketEnabled = useCallback((v: boolean) => {
    setState((prev) => ({ ...prev, bracketEnabled: v }));
  }, []);

  const setMiniMode = useCallback((v: boolean) => {
    setState((prev) => ({ ...prev, miniMode: v }));
  }, []);

  const setStopLossPrice = useCallback((price: number | null) => {
    setState((prev) => updatePositionStop(prev, currentSymbol, "sl", price, prev.miniMode));
  }, [currentSymbol]);

  const clearExecutionHistory = useCallback(() => {
    setState((prev) => ({
      ...prev,
      executions: prev.executions.filter((item) => item.symbol !== currentSymbol),
    }));
  }, [currentSymbol]);

  const setTakeProfitPrice = useCallback((price: number | null) => {
    setState((prev) => updatePositionStop(prev, currentSymbol, "tp", price, prev.miniMode));
  }, [currentSymbol]);

  const placeLimitOrder = useCallback(
    (side: "buy" | "sell", qtyOverride?: number, limitPriceOverride?: number) => {
      const q = qtyOverride && qtyOverride > 0 ? qtyOverride : state.qty;
      const price = limitPriceOverride ?? (currentPrice ?? lastPriceRef.current[currentSymbol]);
      if (price === undefined || price === null || !Number.isFinite(price)) return;
      setState((prev) =>
        placeLimitOrderState(
          prev,
          currentSymbol,
          side,
          q,
          price,
          prev.miniMode,
          prev.slTicks,
          prev.tpTicks,
          prev.bracketEnabled
        )
      );
    },
    [currentSymbol, currentPrice, state.qty]
  );

  const cancelLimitOrder = useCallback((orderId: string) => {
    setState((prev) => cancelLimitOrderState(prev, orderId));
  }, []);

  const cancelAllLimitOrders = useCallback(() => {
    setState((prev) => cancelAllLimitOrdersState(prev, currentSymbol));
  }, [currentSymbol]);

  const setLimitPrice = useCallback((orderId: string, price: number) => {
    setState((prev) => updateLimitPriceState(prev, orderId, price, prev.miniMode));
  }, []);

  return {
    state,
    positionForCurrent,
    executeMarket,
    flatten,
    reverse,
    unrealizedPnl,
    setQty,
    setSlTicks,
    setTpTicks,
    setBracketEnabled,
    setMiniMode,
    setStopLossPrice,
    setTakeProfitPrice,
    placeLimitOrder,
    cancelLimitOrder,
    cancelAllLimitOrders,
    setLimitPrice,
    clearExecutionHistory,
  };
}
