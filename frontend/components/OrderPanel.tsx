"use client";

import { useEffect, useRef, useState } from "react";

import { CONTRACT_SPECS } from "@/lib/constants";
import { formatPrice } from "@/lib/format";
import type { SymbolKey, TradingState } from "@/lib/types";
import type { usePaperTrading } from "@/lib/usePaperTrading";

type Trading = ReturnType<typeof usePaperTrading>;

interface Props {
  symbol: SymbolKey;
  currentPrice: number | null;
  priceDecimals: number;
  trading: Trading;
}

const QTY_PRESETS = [1, 2, 5, 10];

export default function OrderPanel({ symbol, currentPrice, priceDecimals, trading }: Props) {
  const { state, positionForCurrent, executeMarket, flatten, reverse, unrealizedPnl, setQty, setSlTicks, setTpTicks, setBracketEnabled, setMiniMode, placeLimitOrder, cancelLimitOrder, cancelAllLimitOrders } = trading;

  const spec = state.miniMode ? CONTRACT_SPECS[symbol].micro : CONTRACT_SPECS[symbol].standard;
  const contractLabel = state.miniMode ? `M${symbol}` : symbol;

  const [collapsed, setCollapsed] = useState(false);
  const [qtyInput, setQtyInput] = useState(String(state.qty));
  const [limitPriceInput, setLimitPriceInput] = useState("");
  const [offsetTicks, setOffsetTicks] = useState(0);

  // Draggable
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === "undefined") return { x: 16, y: 16 };
    return { x: Math.max(8, window.innerWidth - 340), y: 80 };
  });
  const dragRef = useRef<{ offsetX: number; offsetY: number; active: boolean }>({ offsetX: 0, offsetY: 0, active: false });

  useEffect(() => {
    setQtyInput(String(state.qty));
  }, [state.qty]);

  const onDragStart = (e: React.PointerEvent) => {
    dragRef.current = { offsetX: e.clientX - pos.x, offsetY: e.clientY - pos.y, active: true };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current.active) return;
    const x = Math.max(0, Math.min(window.innerWidth - 120, e.clientX - dragRef.current.offsetX));
    const y = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - dragRef.current.offsetY));
    setPos({ x, y });
  };
  const onDragEnd = () => {
    dragRef.current.active = false;
  };

  const commitQty = () => {
    const n = parseInt(qtyInput, 10);
    if (Number.isFinite(n) && n > 0) setQty(n);
    else setQtyInput(String(state.qty));
  };

  const pnlColor = unrealizedPnl >= 0 ? "text-emerald-300" : "text-rose-300";

  return (
    <div
      className="absolute z-30 w-[320px] select-none rounded-md border border-edge bg-[#080d13]/95 shadow-2xl shadow-black/60 backdrop-blur-sm"
      style={{ left: pos.x, top: pos.y }}
    >
      <div
        className="flex cursor-move items-center justify-between rounded-t-md border-b border-edge bg-[#060a10] px-3 py-2"
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
      >
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold tracking-wide text-slate-100">Paper Trading</span>
          <span className="rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-300">{contractLabel}</span>
        </div>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setCollapsed((v) => !v)}
          className="rounded p-1 text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
          aria-label={collapsed ? "Expand" : "Collapse"}
        >
          <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.8}>
            {collapsed ? <path d="M5 8l5 5 5-5" /> : <path d="M5 12l5-5 5 5" />}
          </svg>
        </button>
      </div>

      {!collapsed && (
        <div className="space-y-3 p-3">
          {/* Mini/Micro toggle */}
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-[0.18em] text-slate-500">Contract mode</span>
            <div className="flex rounded border border-edge bg-black/20 p-0.5">
              <button
                type="button"
                onClick={() => setMiniMode(false)}
                className={`rounded px-2 py-0.5 text-[10px] transition ${!state.miniMode ? "bg-cyan-500/15 text-cyan-300" : "text-slate-400 hover:text-slate-200"}`}
              >
                Standard
              </button>
              <button
                type="button"
                onClick={() => setMiniMode(true)}
                className={`rounded px-2 py-0.5 text-[10px] transition ${state.miniMode ? "bg-cyan-500/15 text-cyan-300" : "text-slate-400 hover:text-slate-200"}`}
              >
                Micro
              </button>
            </div>
          </div>

          {/* Qty selector */}
          <div>
            <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Contracts</div>
            <div className="flex items-center gap-1.5">
              {QTY_PRESETS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQty(q)}
                  className={`rounded border px-2 py-1 text-[11px] transition ${state.qty === q ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-300" : "border-edge text-slate-400 hover:text-slate-200"}`}
                >
                  {q}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setQty(Math.max(1, state.qty - 1))}
                className="rounded border border-edge px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                −
              </button>
              <input
                type="number"
                value={qtyInput}
                onChange={(e) => setQtyInput(e.target.value)}
                onBlur={commitQty}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitQty();
                }}
                className="w-12 rounded border border-edge bg-black/30 px-1 py-1 text-center text-[11px] text-slate-200 outline-none focus:border-cyan-500/50"
                min={1}
              />
              <button
                type="button"
                onClick={() => setQty(state.qty + 1)}
                className="rounded border border-edge px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                +
              </button>
            </div>
          </div>

          {/* Bracket */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-[0.18em] text-slate-500">Bracket (ticks)</span>
              <label className="flex items-center gap-1.5 text-[10px] text-slate-400">
                <input
                  type="checkbox"
                  checked={state.bracketEnabled}
                  onChange={(e) => setBracketEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 accent-cyan-400"
                />
                Auto SL/TP
              </label>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex flex-1 items-center gap-1">
                <span className="text-[10px] text-rose-300">SL</span>
                <input
                  type="number"
                  value={state.slTicks}
                  onChange={(e) => setSlTicks(Number(e.target.value))}
                  disabled={!state.bracketEnabled}
                  className="w-full rounded border border-edge bg-black/30 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/50 disabled:opacity-40"
                  min={0}
                />
              </div>
              <div className="flex flex-1 items-center gap-1">
                <span className="text-[10px] text-emerald-300">TP</span>
                <input
                  type="number"
                  value={state.tpTicks}
                  onChange={(e) => setTpTicks(Number(e.target.value))}
                  disabled={!state.bracketEnabled}
                  className="w-full rounded border border-edge bg-black/30 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/50 disabled:opacity-40"
                  min={0}
                />
              </div>
            </div>
          </div>

          {/* Limit order */}
          <div>
            <div className="mb-1 text-[10px] uppercase tracking-[0.18em] text-slate-500">Limit order</div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={limitPriceInput}
                onChange={(e) => setLimitPriceInput(e.target.value)}
                placeholder="Limit price"
                className="w-full rounded border border-edge bg-black/30 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/50"
                step={spec.tickSize}
              />
              <input
                type="number"
                value={offsetTicks}
                onChange={(e) => setOffsetTicks(Number(e.target.value))}
                placeholder="Offset ticks"
                className="w-24 rounded border border-edge bg-black/30 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500/50"
                min={0}
              />
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  const parsed = parseFloat(limitPriceInput);
                  const price = Number.isFinite(parsed) && parsed > 0
                    ? parsed
                    : currentPrice !== null
                      ? currentPrice - offsetTicks * spec.tickSize
                      : null;
                  if (price !== null) placeLimitOrder("buy", undefined, price);
                }}
                className="rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-semibold text-sky-300 transition hover:bg-sky-500/25"
              >
                BUY LIMIT
              </button>
              <button
                type="button"
                onClick={() => {
                  const parsed = parseFloat(limitPriceInput);
                  const price = Number.isFinite(parsed) && parsed > 0
                    ? parsed
                    : currentPrice !== null
                      ? currentPrice + offsetTicks * spec.tickSize
                      : null;
                  if (price !== null) placeLimitOrder("sell", undefined, price);
                }}
                className="rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-300 transition hover:bg-rose-500/25"
              >
                SELL LIMIT
              </button>
            </div>
          </div>

          {state.pendingOrders.filter((order) => order.symbol === symbol).length > 0 && (
            <div className="rounded border border-edge bg-black/20 p-2 text-[10px]">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-slate-500">Pending limits</span>
                <button
                  type="button"
                  onClick={cancelAllLimitOrders}
                  className="text-slate-400 hover:text-slate-200"
                >
                  Cancel all
                </button>
              </div>
              <div className="space-y-1">
                {state.pendingOrders
                  .filter((order) => order.symbol === symbol)
                  .map((order) => (
                    <div key={order.id} className="flex items-center justify-between gap-2">
                      <span className={order.side === "buy" ? "text-sky-300" : "text-rose-300"}>
                        {order.side === "buy" ? "BUY" : "SELL"} LMT {order.qty} @ {formatPrice(order.limitPrice, priceDecimals)}
                      </span>
                      <button
                        type="button"
                        onClick={() => cancelLimitOrder(order.id)}
                        className="text-slate-400 hover:text-rose-300"
                      >
                        ×
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => executeMarket("buy")}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-[12px] font-semibold text-emerald-300 transition hover:bg-emerald-500/25"
            >
              BUY MKT
            </button>
            <button
              type="button"
              onClick={() => executeMarket("sell")}
              className="rounded border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-[12px] font-semibold text-rose-300 transition hover:bg-rose-500/25"
            >
              SELL MKT
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={flatten}
              className="rounded border border-edge bg-black/20 px-3 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/[0.04]"
            >
              Flatten
            </button>
            <button
              type="button"
              onClick={reverse}
              className="rounded border border-edge bg-black/20 px-3 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/[0.04]"
            >
              Reverse
            </button>
          </div>

          {/* Position summary */}
          {positionForCurrent && (
            <div className="rounded border border-edge bg-black/20 p-2 text-[10px] text-slate-300">
              <div className="flex items-center justify-between">
                <span className={positionForCurrent.side === "long" ? "text-emerald-300" : "text-rose-300"}>
                  {positionForCurrent.side.toUpperCase()} {positionForCurrent.qty}
                </span>
                <span className="tabular-nums">@ {formatPrice(positionForCurrent.avgEntry, priceDecimals)}</span>
              </div>
              {positionForCurrent.slPrice !== null && (
                <div className="mt-0.5 text-rose-300/80">SL {formatPrice(positionForCurrent.slPrice, priceDecimals)}</div>
              )}
              {positionForCurrent.tpPrice !== null && (
                <div className="mt-0.5 text-emerald-300/80">TP {formatPrice(positionForCurrent.tpPrice, priceDecimals)}</div>
              )}
            </div>
          )}

          {/* Account bar */}
          <div className="grid grid-cols-3 gap-1 rounded border border-edge bg-black/30 p-2 text-[10px]">
            <div>
              <div className="text-slate-500">Balance</div>
              <div className="tabular-nums text-slate-200">${state.balance.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-slate-500">Unrealized</div>
              <div className={`tabular-nums ${pnlColor}`}>{unrealizedPnl >= 0 ? "+" : ""}{unrealizedPnl.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-slate-500">Daily Realized</div>
              <div className={`tabular-nums ${state.dailyRealizedPnl >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
                {state.dailyRealizedPnl >= 0 ? "+" : ""}{state.dailyRealizedPnl.toFixed(2)}
              </div>
            </div>
          </div>

          <div className="text-[9px] text-slate-600">
            Tick {spec.tickSize} · ${spec.tickValue}/tick · ${spec.pointValue}/pt
          </div>
        </div>
      )}
    </div>
  );
}
