"use client";

import { useEffect, useRef } from "react";

import { formatPrice } from "@/lib/format";
import type { SymbolKey } from "@/lib/types";

export interface ChartContextMenuProps {
  x: number;
  y: number;
  price: number | null;
  tickSize: number;
  priceDecimals: number;
  hasPosition: boolean;
  showExecutions: boolean;
  autoScale: boolean;
  onResetView: () => void;
  onCopyPrice: (price: number) => void;
  onAddHorizontalLine: (price: number) => void;
  onSetStopLoss: (price: number) => void;
  onSetTakeProfit: (price: number) => void;
  onPlaceLimitOrder?: (side: "buy" | "sell", price: number) => void;
  onCancelAllLimitOrders?: () => void;
  onToggleShowExecutions: () => void;
  onToggleAutoScale: () => void;
  onRemoveAllDrawings: () => void;
  onClearExecutionHistory: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

const ITEM = "flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[11px] text-slate-200 transition hover:bg-white/[0.06]";
const DISABLED = "pointer-events-none opacity-40";
const SEPARATOR = "my-1 border-t border-white/[0.06]";

export default function ChartContextMenu({
  x,
  y,
  price,
  priceDecimals,
  hasPosition,
  showExecutions,
  autoScale,
  onResetView,
  onCopyPrice,
  onAddHorizontalLine,
  onSetStopLoss,
  onSetTakeProfit,
  onPlaceLimitOrder,
  onCancelAllLimitOrders,
  onToggleShowExecutions,
  onToggleAutoScale,
  onRemoveAllDrawings,
  onClearExecutionHistory,
  onOpenSettings,
  onClose,
}: ChartContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    let nextX = x;
    let nextY = y;
    if (nextX + rect.width > window.innerWidth - 8) nextX = window.innerWidth - rect.width - 8;
    if (nextY + rect.height > window.innerHeight - 8) nextY = window.innerHeight - rect.height - 8;
    if (nextX < 8) nextX = 8;
    if (nextY < 8) nextY = 8;
    menu.style.left = `${nextX}px`;
    menu.style.top = `${nextY}px`;
  }, [x, y]);

  const closeAfter = (action: () => void) => {
    action();
    onClose();
  };

  const priceLabel = price === null ? "—" : formatPrice(price, priceDecimals);

  return (
    <div
      ref={menuRef}
      data-chart-context-menu="true"
      className="fixed z-[120] min-w-[230px] rounded-md border border-edge bg-[#0b1017]/98 py-1 shadow-[0_12px_40px_rgba(0,0,0,0.55)] backdrop-blur"
      style={{ left: x, top: y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className={ITEM}
        onClick={() => closeAfter(onResetView)}
      >
        <span>Reset Chart View</span>
        <span className="text-[9px] text-slate-500">Alt+R</span>
      </button>

      <div className={SEPARATOR} />

      <button
        type="button"
        className={`${ITEM} ${price === null ? DISABLED : ""}`}
        disabled={price === null}
        onClick={() => price !== null && closeAfter(() => onCopyPrice(price))}
      >
        <span>Copy Price</span>
        <span className="font-mono text-cyan-300">{priceLabel}</span>
      </button>
      <button
        type="button"
        className={`${ITEM} ${price === null ? DISABLED : ""}`}
        disabled={price === null}
        onClick={() => price !== null && closeAfter(() => onAddHorizontalLine(price))}
      >
        <span>Add Horizontal Line</span>
        <span className="font-mono text-amber-300">@ {priceLabel}</span>
      </button>

      {onPlaceLimitOrder && (
        <>
          <button
            type="button"
            className={`${ITEM} ${price === null ? DISABLED : ""}`}
            disabled={price === null}
            onClick={() => price !== null && closeAfter(() => onPlaceLimitOrder("buy", price))}
          >
            <span>Buy Limit</span>
            <span className="font-mono text-sky-300">@ {priceLabel}</span>
          </button>
          <button
            type="button"
            className={`${ITEM} ${price === null ? DISABLED : ""}`}
            disabled={price === null}
            onClick={() => price !== null && closeAfter(() => onPlaceLimitOrder("sell", price))}
          >
            <span>Sell Limit</span>
            <span className="font-mono text-rose-300">@ {priceLabel}</span>
          </button>
        </>
      )}

      {hasPosition && (
        <>
          <div className={SEPARATOR} />
          <button
            type="button"
            className={`${ITEM} ${price === null ? DISABLED : ""}`}
            disabled={price === null}
            onClick={() => price !== null && closeAfter(() => onSetStopLoss(price))}
          >
            <span>Set Stop Loss</span>
            <span className="font-mono text-rose-300">@ {priceLabel}</span>
          </button>
          <button
            type="button"
            className={`${ITEM} ${price === null ? DISABLED : ""}`}
            disabled={price === null}
            onClick={() => price !== null && closeAfter(() => onSetTakeProfit(price))}
          >
            <span>Set Take Profit</span>
            <span className="font-mono text-emerald-300">@ {priceLabel}</span>
          </button>
        </>
      )}

      <div className={SEPARATOR} />

      <button
        type="button"
        className={ITEM}
        onClick={() => closeAfter(onToggleShowExecutions)}
      >
        <span className="flex items-center gap-2">
          <span className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${showExecutions ? "border-cyan-400 bg-cyan-500/20 text-cyan-300" : "border-slate-600 text-transparent"}`}>
            {showExecutions ? "✓" : ""}
          </span>
          Show Executions
        </span>
      </button>
      <button
        type="button"
        className={ITEM}
        onClick={() => closeAfter(onToggleAutoScale)}
      >
        <span className="flex items-center gap-2">
          <span className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${autoScale ? "border-cyan-400 bg-cyan-500/20 text-cyan-300" : "border-slate-600 text-transparent"}`}>
            {autoScale ? "✓" : ""}
          </span>
          Auto Scale Price Axis
        </span>
      </button>

      <div className={SEPARATOR} />

      <button
        type="button"
        className={ITEM}
        onClick={() => closeAfter(onRemoveAllDrawings)}
      >
        <span>Remove All Drawings</span>
      </button>
      {onCancelAllLimitOrders && (
        <button
          type="button"
          className={ITEM}
          onClick={() => closeAfter(onCancelAllLimitOrders)}
        >
          <span>Cancel All Limit Orders</span>
        </button>
      )}
      <button
        type="button"
        className={ITEM}
        onClick={() => closeAfter(onClearExecutionHistory)}
      >
        <span>Clear Execution History</span>
      </button>

      <div className={SEPARATOR} />

      <button
        type="button"
        className={ITEM}
        onClick={() => closeAfter(onOpenSettings)}
      >
        <span>Settings…</span>
      </button>
    </div>
  );
}