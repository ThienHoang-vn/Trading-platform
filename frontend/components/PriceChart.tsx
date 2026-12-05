"use client";

import {
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type IPriceLine,
  type Logical,
  type MouseEventParams,
  type UTCTimestamp,
} from "lightweight-charts";
import { useCallback, useEffect, useRef, useState } from "react";

import { CONTRACT_SPECS, DEFAULT_STYLE } from "@/lib/constants";
import {
  hexToRgba,
  timezoneName,
  type ChartSettings,
} from "@/lib/chartSettings";
import {
  createDrawing,
  drawDrawing,
  drawMeasure,
  hitTestDrawings,
  type Projection,
  type Viewport,
} from "@/lib/drawings";
import { bucketTime } from "@/lib/market";
import { formatPrice } from "@/lib/format";
import type { Anchor, Bar, Drawing, DrawingTool, ExecutionRecord, PendingLimitOrder, Position, SymbolKey, Timeframe, ToolId, TradeSide } from "@/lib/types";

import DrawingEditor from "./DrawingEditor";
import ChartContextMenu from "./ChartContextMenu";

interface PriceChartProps {
  symbol: SymbolKey;
  timeframe: Timeframe;
  timeframeSeconds: number;
  bars: Bar[];
  barsEpoch: number;
  tickSize: number;
  priceDecimals: number;
  tool: ToolId;
  magnet: boolean;
  drawings: Drawing[];
  onDrawingsChange: (next: Drawing[]) => void;
  onToolChange: (tool: ToolId) => void;
  loading: boolean;
  settings: ChartSettings;
  resetViewToken: number;
  position: Position | null;
  currentPrice: number | null;
  miniMode?: boolean;
  executions?: ExecutionRecord[];
  pendingOrders?: PendingLimitOrder[];
  showExecutions?: boolean;
  onSetStopLoss?: (price: number | null) => void;
  onSetTakeProfit?: (price: number | null) => void;
  onSetLimitPrice?: (id: string, price: number) => void;
  onPlaceLimitOrder?: (side: "buy" | "sell", price: number) => void;
  onCancelAllLimitOrders?: () => void;
  onToggleShowExecutions?: () => void;
  onToggleAutoScale?: () => void;
  onResetView?: () => void;
  onOpenSettings?: () => void;
  onClearExecutionHistory?: () => void;
}

interface CreateInteraction {
  kind: "create";
  tool: DrawingTool;
  a: Anchor;
  b: Anchor;
  moved: boolean;
  awaitingSecondClick: boolean;
  secondPress: boolean;
}

type Interaction =
  | { kind: "idle" }
  | CreateInteraction
  | { kind: "move"; id: string; startX: number; startY: number; time0: number; price0: number; origin: Anchor[] }
  | { kind: "handle"; id: string; index: number }
  | { kind: "measure"; a: Anchor; b: Anchor };

interface EditorState {
  id: string;
  x: number;
  y: number;
}

function nearestIndex(bars: Bar[], time: number): number {
  if (bars.length === 0) return -1;
  let low = 0;
  let high = bars.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (bars[mid].time < time) low = mid + 1;
    else high = mid;
  }
  const candidate = low;
  if (candidate > 0) {
    const previous = candidate - 1;
    if (Math.abs(bars[previous].time - time) <= Math.abs(bars[candidate].time - time)) {
      return previous;
    }
  }
  return candidate;
}

/** One palette for exchange and bridge candles: the bridge is not tinted. */
const CANDLE_COLORS = {
  upColor: "#16c784",
  downColor: "#ea3943",
  wickUpColor: "#21e19a",
  wickDownColor: "#ff5c66",
};

function toCandle(bar: Bar): CandlestickData<UTCTimestamp> {
  return {
    time: bar.time as UTCTimestamp,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
  };
}

/**
 * Split the merged series into exchange candles and CFD bridge candles so they
 * can be drawn by two series (the bridge one dimmed). Duplicated timestamps are
 * deduped per side, not across both.
 */
function splitCandles(bars: Bar[]): {
  real: CandlestickData<UTCTimestamp>[];
  synthetic: CandlestickData<UTCTimestamp>[];
} {
  const real: CandlestickData<UTCTimestamp>[] = [];
  const synthetic: CandlestickData<UTCTimestamp>[] = [];
  const seenReal = new Set<number>();
  const seenSynthetic = new Set<number>();
  for (const bar of bars) {
    const seen = bar.synthetic ? seenSynthetic : seenReal;
    if (seen.has(bar.time)) continue;
    seen.add(bar.time);
    (bar.synthetic ? synthetic : real).push(toCandle(bar));
  }
  return { real, synthetic };
}

interface HoverState {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  synthetic: boolean;
}

export default function PriceChart({
  symbol,
  timeframe,
  timeframeSeconds,
  bars,
  barsEpoch,
  tickSize,
  priceDecimals,
  tool,
  magnet,
  drawings,
  onDrawingsChange,
  onToolChange,
  loading,
  settings,
  resetViewToken,
  position,
  currentPrice,
  miniMode = false,
  executions = [],
  pendingOrders = [],
  showExecutions = false,
  onSetStopLoss,
  onSetTakeProfit,
  onSetLimitPrice,
  onPlaceLimitOrder,
  onCancelAllLimitOrders,
  onToggleShowExecutions,
  onToggleAutoScale,
  onResetView,
  onOpenSettings,
  onClearExecutionHistory,
}: PriceChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartHostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const synthSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const realLastRef = useRef<number | null>(null);
  const priceLinesRef = useRef<{ entry?: IPriceLine; sl?: IPriceLine; tp?: IPriceLine }>({});
  const limitLinesRef = useRef<Map<string, IPriceLine>>(new Map());
  const limitDragRef = useRef<{ id: string; tickSize: number; currentPrice: number } | null>(null);
  const limitPreviewRef = useRef<IPriceLine | null>(null);
  const limitCancelRef = useRef<(() => void) | null>(null);
  const pendingOrdersRef = useRef<PendingLimitOrder[]>(pendingOrders);
  const previewLineRef = useRef<IPriceLine | null>(null);
  const lineDragRef = useRef<{
    mode: "entry-pending" | "move-sl" | "move-tp";
    side: TradeSide;
    entry: number;
    tickSize: number;
    pointValue: number;
    qty: number;
    currentPrice: number;
  } | null>(null);
  const lineOverlayRef = useRef<HTMLDivElement | null>(null);
  const cancelLineDragRef = useRef<(() => void) | null>(null);
  const synthLastRef = useRef<number | null>(null);
  const lastValueModeRef = useRef<boolean | null>(null);

  // Forming-bar animation (interpolate OHLC over ~135 ms on each tick).
  const ANIM_MS = 135;
  const animRafRef = useRef<number | null>(null);
  const animSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const animFromRef = useRef<Bar | null>(null);
  const animTargetRef = useRef<Bar | null>(null);
  const animStartRef = useRef<number>(0);
  const formingTimeRef = useRef<number | null>(null);
  const displayedFormingRef = useRef<Bar | null>(null);

  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const priceScaleWidthRef = useRef(0);
  const logicalRangeRef = useRef<{ from: number; to: number } | null>(null);

  const barsRef = useRef<Bar[]>(bars);
  const positionRef = useRef<Position | null>(position);
  const currentPriceRef = useRef<number | null>(currentPrice);
  const miniModeRef = useRef<boolean>(miniMode);
  const onSetStopLossRef = useRef(onSetStopLoss);
  const onSetTakeProfitRef = useRef(onSetTakeProfit);
  const settingsRef = useRef<ChartSettings>(settings);
  const intervalRef = useRef(timeframeSeconds);
  const decimalsRef = useRef(priceDecimals);
  const tickSizeRef = useRef(tickSize);
  const toolRef = useRef<ToolId>(tool);
  const magnetRef = useRef(magnet);
  const drawingsRef = useRef<Drawing[]>(drawings);
  const selectedIdRef = useRef<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  const interactionRef = useRef<Interaction>({ kind: "idle" });
  const lastMeasureRef = useRef<{ a: Anchor; b: Anchor } | null>(null);
  const epochRef = useRef(-1);
  const rafRef = useRef<number | null>(null);
  const applyDrawingsRef = useRef(onDrawingsChange);
  const changeToolRef = useRef(onToolChange);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [countdownText, setCountdownText] = useState("");
  const [lineHover, setLineHover] = useState<"entry" | "sl" | "tp" | null>(null);
  const [isLineDragging, setIsLineDragging] = useState(false);
  const [lineDragState, setLineDragState] = useState<{
    kind: "sl" | "tp";
    price: number;
    ticks: number;
    expectedPnl: number;
    y: number;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; price: number | null } | null>(null);
  const [limitDragState, setLimitDragState] = useState<{ id: string; price: number; ticks: number; y: number } | null>(null);

  barsRef.current = bars;
  positionRef.current = position;
  pendingOrdersRef.current = pendingOrders;
  currentPriceRef.current = currentPrice;
  miniModeRef.current = miniMode;
  onSetStopLossRef.current = onSetStopLoss;
  onSetTakeProfitRef.current = onSetTakeProfit;
  const onSetLimitPriceRef = useRef(onSetLimitPrice);
  onSetLimitPriceRef.current = onSetLimitPrice;
  const onResetViewRef = useRef(onResetView);
  onResetViewRef.current = onResetView;
  settingsRef.current = settings;
  intervalRef.current = timeframeSeconds;
  decimalsRef.current = priceDecimals;
  tickSizeRef.current = tickSize;
  toolRef.current = tool;
  magnetRef.current = magnet;
  drawingsRef.current = drawings;
  selectedIdRef.current = selectedId;
  applyDrawingsRef.current = onDrawingsChange;
  changeToolRef.current = onToolChange;

  /* ---------------------------------------------------------------- projection */
  const makeProjection = useCallback((): Projection | null => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return null;
    const scale = chart.timeScale();
    const interval = Math.max(1, intervalRef.current);

    const logicalForTime = (time: number): number | null => {
      const data = barsRef.current;
      if (data.length === 0) return null;
      const first = data[0].time;
      const last = data[data.length - 1].time;

      if (time < first) return (time - first) / interval;
      if (time > last) return data.length - 1 + (time - last) / interval;

      const index = nearestIndex(data, time);
      if (data[index].time === time) return index;
      const previous = Math.max(0, index - 1);
      return previous + (time - data[previous].time) / interval;
    };

    return {
      xOfTime: (time: number) => {
        const logical = logicalForTime(time);
        if (logical === null) return null;
        return scale.logicalToCoordinate(logical as unknown as Logical);
      },
      yOfPrice: (price: number) => series.priceToCoordinate(price),
      priceAtY: (y: number) => series.coordinateToPrice(y),
      timeAtX: (x: number) => {
        const logical = scale.coordinateToLogical(x) as unknown as number | null;
        if (logical === null) return null;
        const data = barsRef.current;
        if (data.length === 0) return null;
        const base = Math.floor(logical);
        const fraction = logical - base;
        if (base < 0) return data[0].time + logical * interval;
        if (base >= data.length) {
          return data[data.length - 1].time + (logical - (data.length - 1)) * interval;
        }
        return data[base].time + fraction * interval;
      },
    };
  }, []);

  /* ---------------------------------------------------------------------- draw */
  const draw = useCallback(() => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const chart = chartRef.current;
    if (!ctx || !chart) return;

    const { width, height, dpr } = sizeRef.current;
    if (width === 0 || height === 0) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const projection = makeProjection();
    if (!projection) return;

    priceScaleWidthRef.current = chart.priceScale("right").width();
    const viewport: Viewport = {
      width,
      height,
      plotRight: Math.max(1, width - priceScaleWidthRef.current),
      decimals: decimalsRef.current,
    };

    const interaction = interactionRef.current;
    const selected = selectedIdRef.current;

    for (const drawing of drawingsRef.current) {
      drawDrawing(ctx, projection, drawing, viewport, {
        selectedId: selected,
        hoverId: hoverRef.current,
        preview: false,
      });
    }

    if (interaction.kind === "create") {
      const style = DEFAULT_STYLE[interaction.tool];
      const preview: Drawing = {
        id: "preview",
        tool: interaction.tool,
        points: interaction.tool === "hline" ? [interaction.a] : [interaction.a, interaction.b],
        color: style.color,
        width: style.width,
        opacity: Math.max(0.12, style.opacity),
        riskRatio: 2,
      };
      drawDrawing(ctx, projection, preview, viewport, {
        selectedId: null,
        hoverId: null,
        preview: true,
      });
    }

    if (interaction.kind === "measure") {
      drawMeasure(ctx, projection, viewport, interaction.a, interaction.b, tickSizeRef.current);
    } else if (toolRef.current === "measure" && lastMeasureRef.current) {
      drawMeasure(
        ctx,
        projection,
        viewport,
        lastMeasureRef.current.a,
        lastMeasureRef.current.b,
        tickSizeRef.current
      );
    }
  }, [makeProjection]);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      draw();
    });
  }, [draw]);

  /* ---------------------------------------------------------------- chart init */
  useEffect(() => {
    const host = chartHostRef.current;
    const canvas = overlayRef.current;
    if (!host || !canvas) return;

    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#080c12" },
        textColor: "#7d8a9d",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "rgba(26, 36, 50, 0.6)" },
        horzLines: { color: "rgba(26, 36, 50, 0.6)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#41526b", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#1a2432" },
        horzLine: { color: "#41526b", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#1a2432" },
      },
      rightPriceScale: {
        borderColor: "#1a2432",
        scaleMargins: { top: 0.12, bottom: 0.1 },
        entireTextOnly: true,
      },
      timeScale: {
        borderColor: "#1a2432",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 7,
        lockVisibleTimeRangeOnResize: true,
      },
      localization: {
        priceFormatter: (price: number) => price.toFixed(decimalsRef.current),
      },
    });

    const series = chart.addCandlestickSeries({
      ...CANDLE_COLORS,
      borderVisible: false,
      priceLineVisible: true,
      priceLineColor: "#5b6b82",
      priceLineStyle: LineStyle.Dotted,
      lastValueVisible: true,
      priceFormat: {
        type: "price",
        precision: decimalsRef.current,
        minMove: tickSizeRef.current,
      },
    });

    const synthSeries = chart.addCandlestickSeries({
      ...CANDLE_COLORS,
      borderVisible: false,
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: {
        type: "price",
        precision: decimalsRef.current,
        minMove: tickSizeRef.current,
      },
    });

    chartRef.current = chart;
    seriesRef.current = series;
    synthSeriesRef.current = synthSeries;

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      sizeRef.current = { width, height, dpr };
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      scheduleDraw();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const handleRangeChange = () => {
      const range = chart.timeScale().getVisibleLogicalRange();
      logicalRangeRef.current = range ? { from: range.from, to: range.to } : null;
      scheduleDraw();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRangeChange);

    const handleCrosshair = (param: MouseEventParams) => {
      const time = param.time as number | undefined;
      if (time === undefined || param.point === undefined) {
        setHover(null);
        return;
      }
      const realData = param.seriesData.get(series) as CandlestickData<UTCTimestamp> | undefined;
      const synthData = param.seriesData.get(synthSeries) as CandlestickData<UTCTimestamp> | undefined;
      // Exchange candles win a shared timestamp; the bridge flag only applies
      // when the hovered point exists on the synthetic series alone.
      const data = realData ?? synthData;
      if (!data) {
        setHover(null);
        return;
      }
      setHover({
        time: Number(data.time),
        open: data.open,
        high: data.high,
        low: data.low,
        close: data.close,
        synthetic: realData === undefined && synthData !== undefined,
      });
    };
    chart.subscribeCrosshairMove(handleCrosshair);

    return () => {
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRangeChange);
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      synthSeriesRef.current = null;
    };
  }, [scheduleDraw]);

  /* --------------------------------------------------------- series formatting */
  useEffect(() => {
    const series = seriesRef.current;
    const synthSeries = synthSeriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    const priceFormat = {
      type: "price" as const,
      precision: priceDecimals,
      minMove: tickSize > 0 ? Math.min(tickSize, 1) : 0.01,
    };
    series.applyOptions({ priceFormat });
    synthSeries?.applyOptions({ priceFormat });
    chart.applyOptions({
      localization: { priceFormatter: (price: number) => price.toFixed(priceDecimals) },
    });
    scheduleDraw();
  }, [priceDecimals, tickSize, scheduleDraw]);

  /* -------------------------------------------------------- chart settings apply */
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const synthSeries = synthSeriesRef.current;
    if (!chart || !series || !synthSeries) return;

    const s = settings;
    const tz = timezoneName(s.timezone);
    const gridColor = hexToRgba(s.gridColor, s.gridOpacity);
    const lineStyle = (key: string) =>
      key === "solid" ? LineStyle.Solid : key === "dashed" ? LineStyle.Dashed : LineStyle.Dotted;

    chart.applyOptions({
      grid: {
        vertLines: { color: gridColor, visible: s.vertLines, style: LineStyle.Solid },
        horzLines: { color: gridColor, visible: s.horzLines, style: LineStyle.Solid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#41526b", width: 1, style: lineStyle(s.crosshairStyle), labelBackgroundColor: "#1a2432" },
        horzLine: { color: "#41526b", width: 1, style: lineStyle(s.crosshairStyle), labelBackgroundColor: "#1a2432" },
      },
      rightPriceScale: {
        autoScale: s.autoScale,
      },
      localization: {
        priceFormatter: (price: number) => price.toFixed(decimalsRef.current),
        timeFormatter: (time: unknown) =>
          new Date(Number(time) * 1000).toLocaleString("en-GB", {
            timeZone: tz,
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false,
          }),
      },
      timeScale: {
        tickMarkFormatter: (time: unknown, tickMarkType: number) => {
          const date = new Date(Number(time) * 1000);
          const opts: Intl.DateTimeFormatOptions = { timeZone: tz };
          switch (tickMarkType) {
            case 0:
              return date.toLocaleString("en-US", { ...opts, year: "numeric" });
            case 1:
              return date.toLocaleString("en-US", { ...opts, month: "short" });
            case 2:
              return date.toLocaleString("en-US", { ...opts, day: "2-digit", month: "short" });
            case 3:
              return date.toLocaleString("en-GB", { ...opts, hour: "2-digit", minute: "2-digit", hour12: false });
            case 4:
              return date.toLocaleString("en-GB", { ...opts, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
            default:
              return null;
          }
        },
      },
    });

    const hasSynthetic = synthLastRef.current !== null;
    series.applyOptions({
      upColor: s.upColor,
      downColor: s.downColor,
      borderVisible: true,
      borderUpColor: s.upBorderColor,
      borderDownColor: s.downBorderColor,
      wickUpColor: s.wickUpColor,
      wickDownColor: s.wickDownColor,
      priceLineVisible: s.priceLineVisible && !hasSynthetic,
      priceLineColor: "#5b6b82",
      priceLineStyle: lineStyle(s.priceLineStyle),
      lastValueVisible: !hasSynthetic,
    });
    synthSeries.applyOptions({
      upColor: hexToRgba(s.upColor, s.syntheticOpacity),
      downColor: hexToRgba(s.downColor, s.syntheticOpacity),
      borderVisible: true,
      borderUpColor: hexToRgba(s.upBorderColor, s.syntheticOpacity),
      borderDownColor: hexToRgba(s.downBorderColor, s.syntheticOpacity),
      wickUpColor: hexToRgba(s.wickUpColor, s.syntheticOpacity),
      wickDownColor: hexToRgba(s.wickDownColor, s.syntheticOpacity),
      priceLineVisible: s.priceLineVisible && hasSynthetic,
      priceLineColor: "#5b6b82",
      priceLineStyle: lineStyle(s.priceLineStyle),
      lastValueVisible: hasSynthetic,
    });

    scheduleDraw();
  }, [settings, scheduleDraw]);

  /* ------------------------------------------------------------- countdown */
  useEffect(() => {
    if (!settings.countdown) {
      setCountdownText("");
      return;
    }
    const update = () => {
      const data = barsRef.current;
      const last = data.length > 0 ? data[data.length - 1] : null;
      const interval = Math.max(1, intervalRef.current);
      const base = last ? last.time + interval : Math.floor(Date.now() / 1000 / interval) * interval + interval;
      const remaining = Math.max(0, base - Math.floor(Date.now() / 1000));
      const minutes = Math.floor(remaining / 60);
      const seconds = remaining % 60;
      setCountdownText(`${minutes}:${String(seconds).padStart(2, "0")}`);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [settings.countdown, bars, timeframeSeconds]);

  /* --------------------------------------------------------- price lines (paper trading) */
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const lines = priceLinesRef.current;
    if (!position) {
      if (lines.entry) series.removePriceLine(lines.entry);
      if (lines.sl) series.removePriceLine(lines.sl);
      if (lines.tp) series.removePriceLine(lines.tp);
      priceLinesRef.current = {};
      return;
    }
    const spec = miniMode ? CONTRACT_SPECS[position.symbol].micro : CONTRACT_SPECS[position.symbol].standard;
    const pointValue = spec.pointValue;
    const price = currentPrice !== null && Number.isFinite(currentPrice) ? currentPrice : position.avgEntry;
    const pnl =
      position.side === "long"
        ? (price - position.avgEntry) * position.qty * pointValue
        : (position.avgEntry - price) * position.qty * pointValue;
    const entryColor = pnl >= 0 ? "#16c784" : "#ea3943";
    const entryTitle = ` ${position.side.toUpperCase()} ${position.qty} @ ${formatPrice(position.avgEntry, priceDecimals)} | PnL: ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} `;

    if (!lines.entry) {
      lines.entry = series.createPriceLine({
        price: position.avgEntry,
        color: entryColor,
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: entryTitle,
      });
    } else {
      lines.entry.applyOptions({ price: position.avgEntry, color: entryColor, title: entryTitle });
    }

    if (position.slPrice !== null) {
      const slPnl =
        position.side === "long"
          ? (position.slPrice - position.avgEntry) * position.qty * pointValue
          : (position.avgEntry - position.slPrice) * position.qty * pointValue;
      const slTitle = ` SL ${formatPrice(position.slPrice, priceDecimals)} (${slPnl >= 0 ? "+" : ""}${slPnl.toFixed(2)}) `;
      if (!lines.sl) {
        lines.sl = series.createPriceLine({
          price: position.slPrice,
          color: "#f87171",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: slTitle,
        });
      } else {
        lines.sl.applyOptions({ price: position.slPrice, title: slTitle });
      }
    } else if (lines.sl) {
      series.removePriceLine(lines.sl);
      delete lines.sl;
    }

    if (position.tpPrice !== null) {
      const tpPnl =
        position.side === "long"
          ? (position.tpPrice - position.avgEntry) * position.qty * pointValue
          : (position.avgEntry - position.tpPrice) * position.qty * pointValue;
      const tpTitle = ` TP ${formatPrice(position.tpPrice, priceDecimals)} (${tpPnl >= 0 ? "+" : ""}${tpPnl.toFixed(2)}) `;
      if (!lines.tp) {
        lines.tp = series.createPriceLine({
          price: position.tpPrice,
          color: "#34d399",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: tpTitle,
        });
      } else {
        lines.tp.applyOptions({ price: position.tpPrice, title: tpTitle });
      }
    } else if (lines.tp) {
      series.removePriceLine(lines.tp);
      delete lines.tp;
    }
  }, [position, currentPrice, priceDecimals, miniMode]);

  /* --------------------------------------------------------- execution markers */
  useEffect(() => {
    const series = seriesRef.current;
    const synthSeries = synthSeriesRef.current;
    if (!series || !synthSeries) return;
    if (!showExecutions) {
      try {
        series.setMarkers([]);
        synthSeries.setMarkers([]);
      } catch {
        // ignore
      }
      return;
    }
    const bars = barsRef.current;
    const nearestBar = (time: number) => {
      if (bars.length === 0) return null;
      let best = bars[0];
      let bestDiff = Math.abs(bars[0].time - time);
      for (let i = 1; i < bars.length; i += 1) {
        const diff = Math.abs(bars[i].time - time);
        if (diff < bestDiff) {
          best = bars[i];
          bestDiff = diff;
        }
      }
      return best;
    };
    const realMarkers: { time: UTCTimestamp; position: "aboveBar" | "belowBar"; color: string; shape: "circle" | "arrowUp" | "arrowDown"; text: string }[] = [];
    const synthMarkers: typeof realMarkers = [];
    for (const exec of executions) {
      const bar = nearestBar(exec.time);
      if (!bar) continue;
      const marker = {
        time: bar.time as UTCTimestamp,
        position: (exec.side === "buy" ? "belowBar" : "aboveBar") as "aboveBar" | "belowBar",
        color:
          exec.kind === "sl"
            ? "#f87171"
            : exec.kind === "tp"
              ? "#34d399"
              : exec.side === "buy"
                ? "#16c784"
                : "#ea3943",
        shape:
          exec.kind === "sl" || exec.kind === "tp"
            ? ("circle" as const)
            : exec.side === "buy"
              ? ("arrowUp" as const)
              : ("arrowDown" as const),
        text: exec.kind === "sl" ? "SL" : exec.kind === "tp" ? "TP" : exec.side === "buy" ? "Buy" : "Sell",
      };
      if (bar.synthetic) synthMarkers.push(marker);
      else realMarkers.push(marker);
    }
    realMarkers.sort((a, b) => a.time - b.time);
    synthMarkers.sort((a, b) => a.time - b.time);
    try {
      series.setMarkers(realMarkers);
      synthSeries.setMarkers(synthMarkers);
    } catch {
      // ignore marker errors
    }
  }, [executions, showExecutions, bars, barsEpoch]);

  /* --------------------------------------------------------- pending limit lines */
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const lines = limitLinesRef.current;
    const ids = new Set(pendingOrders.map((order) => order.id));
    for (const [id, line] of lines) {
      if (!ids.has(id)) {
        try {
          series.removePriceLine(line);
        } catch {
          // ignore
        }
        lines.delete(id);
      }
    }
    for (const order of pendingOrders) {
      const color = order.side === "buy" ? "#38bdf8" : "#f87171";
      const title = ` ${order.side === "buy" ? "BUY" : "SELL"} LIMIT ${order.qty} @ ${formatPrice(order.limitPrice, priceDecimals)} `;
      const existing = lines.get(order.id);
      if (!existing) {
        const line = series.createPriceLine({
          price: order.limitPrice,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title,
        });
        lines.set(order.id, line);
      } else {
        existing.applyOptions({ price: order.limitPrice, color, title });
      }
    }
  }, [pendingOrders, priceDecimals]);

  /* ----------------------------------------------------------- reset view */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || resetViewToken === 0) return;
    chart.timeScale().resetTimeScale();
    chart.priceScale("right").applyOptions({
      autoScale: settingsRef.current.autoScale,
      scaleMargins: { top: 0.12, bottom: 0.1 },
    });
    scheduleDraw();
  }, [resetViewToken, scheduleDraw]);

  /* -------------------------------------------------------------- candle data */
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const synthSeries = synthSeriesRef.current;
    if (!chart || !series || !synthSeries) return;

    const isReset = epochRef.current !== barsEpoch;
    const scale = chart.timeScale();

    try {
      if (isReset) {
        if (animRafRef.current !== null) {
          cancelAnimationFrame(animRafRef.current);
          animRafRef.current = null;
        }
        formingTimeRef.current = null;
        displayedFormingRef.current = null;
        animTargetRef.current = null;
        const split = splitCandles(bars);
        epochRef.current = barsEpoch;
        series.setData(split.real);
        synthSeries.setData(split.synthetic);
        realLastRef.current =
          split.real.length > 0 ? Number(split.real[split.real.length - 1].time) : null;
        synthLastRef.current =
          split.synthetic.length > 0
            ? Number(split.synthetic[split.synthetic.length - 1].time)
            : null;
        if (split.real.length + split.synthetic.length > 0) scale.fitContent();
      } else {
        const last = bars[bars.length - 1];
        if (last) {
          const stuckToRight = scale.scrollPosition() < 3;
          const isSynthetic = last.synthetic === true;
          const targetSeries = isSynthetic ? synthSeries : series;
          const lastTime = isSynthetic ? synthLastRef.current : realLastRef.current;

          // New bucket (or first bar): commit instantly, no animation.
          if (lastTime === null || last.time > lastTime) {
            // Flush any in-flight animation on the previous forming bar first.
            if (animRafRef.current !== null) {
              cancelAnimationFrame(animRafRef.current);
              animRafRef.current = null;
              const prevTarget = animTargetRef.current;
              if (prevTarget) {
                const prevSeries = prevTarget.synthetic ? synthSeries : series;
                try {
                  prevSeries?.update(toCandle(prevTarget));
                } catch {
                  // ignore
                }
              }
            }
            try {
              targetSeries?.update(toCandle(last));
            } catch {
              // ignore
            }
            if (isSynthetic) synthLastRef.current = last.time;
            else realLastRef.current = last.time;
            formingTimeRef.current = last.time;
            animTargetRef.current = last;
            displayedFormingRef.current = last;
          } else if (last.time === lastTime) {
            // Forming bar update: animate from the currently displayed bar.
            const fromBar =
              displayedFormingRef.current && displayedFormingRef.current.time === last.time
                ? displayedFormingRef.current
                : animTargetRef.current && animTargetRef.current.time === last.time
                  ? animTargetRef.current
                  : last;
            animFromRef.current = fromBar;
            animTargetRef.current = last;
            animStartRef.current = performance.now();
            animSeriesRef.current = targetSeries;
            formingTimeRef.current = last.time;
            if (animRafRef.current !== null) cancelAnimationFrame(animRafRef.current);
            const step = (now: number) => {
              const from = animFromRef.current;
              const to = animTargetRef.current;
              const seriesNow = animSeriesRef.current;
              if (!from || !to || !seriesNow) {
                animRafRef.current = null;
                return;
              }
              const elapsed = now - animStartRef.current;
              const t = Math.min(1, elapsed / ANIM_MS);
              const ease = 1 - Math.pow(1 - t, 3);
              const interp = {
                time: to.time as UTCTimestamp,
                open: from.open + (to.open - from.open) * ease,
                high: from.high + (to.high - from.high) * ease,
                low: from.low + (to.low - from.low) * ease,
                close: from.close + (to.close - from.close) * ease,
              };
              try {
                seriesNow.update(interp as CandlestickData<UTCTimestamp>);
              } catch {
                // ignore
              }
              displayedFormingRef.current = {
                time: to.time,
                open: interp.open,
                high: interp.high,
                low: interp.low,
                close: interp.close,
                synthetic: to.synthetic,
              };
              if (t < 1) {
                animRafRef.current = requestAnimationFrame(step);
              } else {
                try {
                  seriesNow.update(toCandle(to));
                } catch {
                  // ignore
                }
                displayedFormingRef.current = to;
                animRafRef.current = null;
              }
            };
            animRafRef.current = requestAnimationFrame(step);
          }
          if (stuckToRight) scale.scrollToRealTime();
        }
      }

      // The live price label belongs to whichever series holds the newest bar;
      // two labels on the right axis would stack on top of each other.
      const hasSynthetic = synthLastRef.current !== null;
      if (lastValueModeRef.current !== hasSynthetic) {
        lastValueModeRef.current = hasSynthetic;
        const s = settingsRef.current;
        series.applyOptions({
          lastValueVisible: !hasSynthetic,
          priceLineVisible: s.priceLineVisible && !hasSynthetic,
        });
        synthSeries.applyOptions({
          lastValueVisible: hasSynthetic,
          priceLineVisible: s.priceLineVisible && hasSynthetic,
        });
      }
    } catch {
      // Defensive: a malformed bar must never crash the chart.
    }
    scheduleDraw();
  }, [bars, barsEpoch, scheduleDraw]);

  /* ----------------------------------------------------------- tool vs overlay */
  useEffect(() => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    if (tool === "cursor") {
      canvas.style.pointerEvents = "none";
      canvas.style.cursor = "default";
      hoverRef.current = null;
    } else {
      canvas.style.pointerEvents = "auto";
      canvas.style.cursor = "crosshair";
    }
    if (tool !== "measure") lastMeasureRef.current = null;
    scheduleDraw();
  }, [tool, scheduleDraw]);

  /* --------------------------------------------------------------- interactions */
  useEffect(() => {
    const container = containerRef.current;
    const canvas = overlayRef.current;
    if (!container || !canvas) return;

    const viewportNow = (): Viewport => {
      const { width, height } = sizeRef.current;
      return {
        width,
        height,
        plotRight: Math.max(1, width - priceScaleWidthRef.current),
        decimals: decimalsRef.current,
      };
    };

    const canvasPos = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    const anchorAt = (x: number, y: number): Anchor | null => {
      const projection = makeProjection();
      if (!projection) return null;
      const rawTime = projection.timeAtX(x);
      const rawPrice = projection.priceAtY(y);
      if (rawTime === null || rawPrice === null) return null;

      if (!magnetRef.current) return { time: Math.round(rawTime), price: rawPrice };

      const data = barsRef.current;
      if (data.length === 0) return { time: Math.round(rawTime), price: rawPrice };
      const clamped = Math.min(Math.max(rawTime, data[0].time), data[data.length - 1].time);
      const index = nearestIndex(data, clamped);
      const bar = data[index];
      const candidates = [bar.high, bar.low, bar.open, bar.close];
      let bestPrice = rawPrice;
      let bestDistance = 22;
      for (const price of candidates) {
        const coordinate = projection.yOfPrice(price);
        if (coordinate === null) continue;
        const distance = Math.abs(coordinate - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestPrice = price;
        }
      }
      return { time: bucketTime(bar.time, intervalRef.current), price: bestPrice };
    };

    const commitDrawings = (next: Drawing[]) => {
      drawingsRef.current = next;
      applyDrawingsRef.current(next);
    };

    const finishCreation = (drawingTool: DrawingTool, points: Anchor[]) => {
      const drawing = createDrawing(drawingTool, points, DEFAULT_STYLE[drawingTool]);
      commitDrawings([...drawingsRef.current, drawing]);
      interactionRef.current = { kind: "idle" };
      setSelectedId(drawing.id);
      changeToolRef.current("cursor");
      scheduleDraw();
    };

    const handleDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as Node | null;
      const onOverlay = target === canvas;
      const pos = canvasPos(event.clientX, event.clientY);
      const activeTool = toolRef.current;
      const projection = makeProjection();

      if (activeTool === "cursor") {
        if (!onOverlay) {
          if (!event.shiftKey && selectedIdRef.current) setSelectedId(null);
          return;
        }
        if (!projection) return;
        const hit = hitTestDrawings(pos, projection, viewportNow(), drawingsRef.current, selectedIdRef.current);
        if (!hit) {
          setSelectedId(null);
          return;
        }
        setSelectedId(hit.id);
        event.preventDefault();

        if (hit.handle !== null) {
          interactionRef.current = { kind: "handle", id: hit.id, index: hit.handle };
          scheduleDraw();
          return;
        }

        const drawing = drawingsRef.current.find((item) => item.id === hit.id);
        const time0 = projection.timeAtX(pos.x);
        const price0 = projection.priceAtY(pos.y);
        if (!drawing || time0 === null || price0 === null) return;
        interactionRef.current = {
          kind: "move",
          id: hit.id,
          startX: pos.x,
          startY: pos.y,
          time0,
          price0,
          origin: drawing.points.map((point) => ({ ...point })),
        };
        scheduleDraw();
        return;
      }

      if (!onOverlay) return;
      const anchor = anchorAt(pos.x, pos.y);
      if (!anchor) return;
      event.preventDefault();

      if (activeTool === "measure") {
        interactionRef.current = { kind: "measure", a: anchor, b: anchor };
        lastMeasureRef.current = null;
        scheduleDraw();
        return;
      }

      const current = interactionRef.current;
      if (current.kind === "create" && current.awaitingSecondClick) {
        interactionRef.current = {
          ...current,
          b: anchor,
          awaitingSecondClick: false,
          secondPress: true,
        };
      } else {
        interactionRef.current = {
          kind: "create",
          tool: activeTool,
          a: anchor,
          b: anchor,
          moved: false,
          awaitingSecondClick: false,
          secondPress: false,
        };
      }
      scheduleDraw();
    };

    const handleMove = (event: PointerEvent) => {
      const pos = canvasPos(event.clientX, event.clientY);
      const interaction = interactionRef.current;
      const projection = makeProjection();

      if (interaction.kind === "create") {
        if (!projection) return;
        const anchor = anchorAt(pos.x, pos.y);
        if (!anchor) return;
        if (!interaction.moved) {
          const ax = projection.xOfTime(interaction.a.time);
          const ay = projection.yOfPrice(interaction.a.price);
          const bx = projection.xOfTime(anchor.time);
          const by = projection.yOfPrice(anchor.price);
          if (ax !== null && ay !== null && bx !== null && by !== null) {
            if (Math.hypot(bx - ax, by - ay) > 3) interaction.moved = true;
          }
        }
        interaction.b = anchor;
        scheduleDraw();
        return;
      }

      if (interaction.kind === "measure") {
        const anchor = anchorAt(pos.x, pos.y);
        if (anchor) {
          interaction.b = anchor;
          scheduleDraw();
        }
        return;
      }

      if (interaction.kind === "handle") {
        if (!projection) return;
        const anchor = anchorAt(pos.x, pos.y);
        if (!anchor) return;
        const next = drawingsRef.current.map((drawing) =>
          drawing.id === interaction.id
            ? {
                ...drawing,
                points: drawing.points.map((point, index) => (index === interaction.index ? anchor : point)),
              }
            : drawing
        );
        commitDrawings(next);
        scheduleDraw();
        return;
      }

      if (interaction.kind === "move") {
        if (!projection) return;
        const priceNow = projection.priceAtY(pos.y);
        const timeNow = projection.timeAtX(pos.x);
        if (priceNow === null || timeNow === null) return;
        const deltaPrice = priceNow - interaction.price0;
        const deltaTime = timeNow - interaction.time0;
        const next = drawingsRef.current.map((drawing) =>
          drawing.id === interaction.id
            ? {
                ...drawing,
                points: interaction.origin.map((point) => ({
                  time: Math.round(point.time + deltaTime),
                  price: point.price + deltaPrice,
                })),
              }
            : drawing
        );
        commitDrawings(next);
        scheduleDraw();
        return;
      }

      // Hover detection: the overlay only captures the pointer when it is on top
      // of a drawing, so panning and zooming stay native everywhere else.
      if (toolRef.current === "cursor" && projection) {
        const hit = hitTestDrawings(pos, projection, viewportNow(), drawingsRef.current, selectedIdRef.current);
        const nextHover = hit?.id ?? null;
        if (nextHover !== hoverRef.current) {
          hoverRef.current = nextHover;
          scheduleDraw();
        }
        canvas.style.pointerEvents = hit ? "auto" : "none";
        canvas.style.cursor = hit ? (hit.handle !== null ? "nwse-resize" : "move") : "default";
        // Keep overlays glued to the pane while the user drags the price scale.
        scheduleDraw();
      }
    };

    const handleUp = () => {
      const interaction = interactionRef.current;
      if (interaction.kind === "create") {
        if (!interaction.moved && interaction.tool !== "hline" && !interaction.secondPress) {
          interaction.awaitingSecondClick = true;
          scheduleDraw();
          return;
        }
        finishCreation(
          interaction.tool,
          interaction.tool === "hline" ? [interaction.a] : [interaction.a, interaction.b]
        );
        return;
      }
      if (interaction.kind === "measure") {
        lastMeasureRef.current = { a: { ...interaction.a }, b: { ...interaction.b } };
        interactionRef.current = { kind: "idle" };
        scheduleDraw();
        return;
      }
      if (interaction.kind === "move" || interaction.kind === "handle") {
        interactionRef.current = { kind: "idle" };
        scheduleDraw();
      }
    };

    const handleDoubleClick = (event: MouseEvent) => {
      if (toolRef.current !== "cursor") return;
      if ((event.target as Node | null) !== canvas) return;
      const pos = canvasPos(event.clientX, event.clientY);
      const projection = makeProjection();
      if (!projection) return;
      const hit = hitTestDrawings(pos, projection, viewportNow(), drawingsRef.current, selectedIdRef.current);
      if (!hit) return;
      setSelectedId(hit.id);
      setEditor({ id: hit.id, x: pos.x, y: pos.y });
    };

    const handleLeave = () => {
      if (toolRef.current !== "cursor") return;
      if (interactionRef.current.kind !== "idle") return;
      if (hoverRef.current !== null) {
        hoverRef.current = null;
        scheduleDraw();
      }
      canvas.style.pointerEvents = "none";
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (lineDragRef.current) {
        cancelLineDragRef.current?.();
        return;
      }
      if (limitDragRef.current) {
        limitCancelRef.current?.();
        return;
      }

      if (event.altKey && (event.key === "r" || event.key === "R")) {
        event.preventDefault();
        onResetViewRef.current?.();
        setContextMenu(null);
        return;
      }

      if (event.key === "Escape") {
        interactionRef.current = { kind: "idle" };
        lastMeasureRef.current = null;
        setEditor(null);
        setSelectedId(null);
        setContextMenu(null);
        if (toolRef.current !== "cursor") changeToolRef.current("cursor");
        scheduleDraw();
        return;
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        const id = selectedIdRef.current;
        if (!id) return;
        event.preventDefault();
        commitDrawings(drawingsRef.current.filter((drawing) => drawing.id !== id));
        setSelectedId(null);
        setEditor((current) => (current && current.id === id ? null : current));
        scheduleDraw();
      }
    };

    container.addEventListener("pointerdown", handleDown);
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    container.addEventListener("dblclick", handleDoubleClick);
    container.addEventListener("pointerleave", handleLeave);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      container.removeEventListener("pointerdown", handleDown);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      container.removeEventListener("dblclick", handleDoubleClick);
      container.removeEventListener("pointerleave", handleLeave);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [makeProjection, scheduleDraw]);

  /* --------------------------------------------------------- SL/TP line drag */
  useEffect(() => {
    const hostRect = () => chartHostRef.current?.getBoundingClientRect() ?? null;

    const handleMove = (e: PointerEvent) => {
      const drag = lineDragRef.current;
      if (drag) {
        const series = seriesRef.current;
        const rect = hostRect();
        if (!series || !rect) return;
        const y = e.clientY - rect.top;
        const raw = series.coordinateToPrice(y);
        if (raw === null) return;
        const price = Math.round(raw / drag.tickSize) * drag.tickSize;
        if (drag.mode === "entry-pending") {
          if (drag.side === "short") {
            if (price > drag.entry + drag.tickSize * 0.5) drag.mode = "move-sl";
            else if (price < drag.entry - drag.tickSize * 0.5) drag.mode = "move-tp";
          } else {
            if (price < drag.entry - drag.tickSize * 0.5) drag.mode = "move-sl";
            else if (price > drag.entry + drag.tickSize * 0.5) drag.mode = "move-tp";
          }
          if (drag.mode === "entry-pending") {
            setLineDragState(null);
            const s = seriesRef.current;
            if (previewLineRef.current && s) {
              s.removePriceLine(previewLineRef.current);
              previewLineRef.current = null;
            }
            return;
          }
        }
        drag.currentPrice = price;
        const kind: "sl" | "tp" = drag.mode === "move-sl" ? "sl" : "tp";
        const entry = drag.entry;
        const ticks = Math.max(0, Math.round(Math.abs(price - entry) / drag.tickSize));
        const expectedPnl =
          (drag.side === "long" ? price - entry : entry - price) * drag.qty * drag.pointValue;
        const s = seriesRef.current;
        if (s) {
          const title = ` ${kind.toUpperCase()} ${price.toFixed(decimalsRef.current)} (${ticks} ticks) ${expectedPnl >= 0 ? "+" : ""}${expectedPnl.toFixed(2)} `;
          if (!previewLineRef.current) {
            previewLineRef.current = s.createPriceLine({
              price,
              color: kind === "sl" ? "#f87171" : "#34d399",
              lineWidth: 1,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: true,
              title,
            });
          } else {
            previewLineRef.current.applyOptions({ price, title });
          }
        }
        const coord = series.priceToCoordinate(price);
        setLineDragState({ kind, price, ticks, expectedPnl, y: coord ?? 0 });
      } else {
        const pos = positionRef.current;
        const s = seriesRef.current;
        const rect = hostRect();
        if (!pos || !s || !rect) {
          setLineHover(null);
          return;
        }
        const y = e.clientY - rect.top;
        const entryY = s.priceToCoordinate(pos.avgEntry);
        const slY = pos.slPrice !== null ? s.priceToCoordinate(pos.slPrice) : null;
        const tpY = pos.tpPrice !== null ? s.priceToCoordinate(pos.tpPrice) : null;
        const TH = 8;
        let hover: "entry" | "sl" | "tp" | null = null;
        if (slY !== null && Math.abs(y - slY) <= TH) hover = "sl";
        else if (tpY !== null && Math.abs(y - tpY) <= TH) hover = "tp";
        else if (entryY !== null && Math.abs(y - entryY) <= TH) hover = "entry";
        setLineHover(hover);
      }
    };

    const handleUp = () => {
      const drag = lineDragRef.current;
      if (!drag) return;
      if (drag.mode === "move-sl") onSetStopLossRef.current?.(drag.currentPrice);
      else if (drag.mode === "move-tp") onSetTakeProfitRef.current?.(drag.currentPrice);
      const s = seriesRef.current;
      if (previewLineRef.current && s) {
        s.removePriceLine(previewLineRef.current);
        previewLineRef.current = null;
      }
      lineDragRef.current = null;
      setIsLineDragging(false);
      setLineDragState(null);
      setLineHover(null);
      if (lineOverlayRef.current) lineOverlayRef.current.style.pointerEvents = "none";
    };

    const cancel = () => {
      const drag = lineDragRef.current;
      if (!drag) return;
      const s = seriesRef.current;
      if (previewLineRef.current && s) {
        s.removePriceLine(previewLineRef.current);
        previewLineRef.current = null;
      }
      lineDragRef.current = null;
      setIsLineDragging(false);
      setLineDragState(null);
      setLineHover(null);
      if (lineOverlayRef.current) lineOverlayRef.current.style.pointerEvents = "none";
    };
    cancelLineDragRef.current = cancel;

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, []);

  /* --------------------------------------------------------- limit line drag */
  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      const drag = limitDragRef.current;
      if (!drag) return;
      const series = seriesRef.current;
      const rect = chartHostRef.current?.getBoundingClientRect();
      if (!series || !rect) return;
      const y = e.clientY - rect.top;
      const raw = series.coordinateToPrice(y);
      if (raw === null) return;
      const price = Math.round(raw / drag.tickSize) * drag.tickSize;
      drag.currentPrice = price;
      const order = pendingOrdersRef.current.find((item) => item.id === drag.id);
      const s = seriesRef.current;
      if (s) {
        const title = ` ${order?.side === "buy" ? "BUY" : "SELL"} LIMIT ${order?.qty ?? 1} @ ${formatPrice(price, decimalsRef.current)} `;
        if (!limitPreviewRef.current) {
          limitPreviewRef.current = s.createPriceLine({
            price,
            color: order?.side === "buy" ? "#38bdf8" : "#f87171",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title,
          });
        } else {
          limitPreviewRef.current.applyOptions({ price, title });
        }
      }
      const coord = series.priceToCoordinate(price);
      setLimitDragState({ id: drag.id, price, ticks: 0, y: coord ?? 0 });
    };

    const handleUp = () => {
      const drag = limitDragRef.current;
      if (!drag) return;
      onSetLimitPriceRef.current?.(drag.id, drag.currentPrice);
      const s = seriesRef.current;
      if (limitPreviewRef.current && s) {
        s.removePriceLine(limitPreviewRef.current);
        limitPreviewRef.current = null;
      }
      limitDragRef.current = null;
      setLimitDragState(null);
      if (lineOverlayRef.current) lineOverlayRef.current.style.pointerEvents = "none";
    };

    const cancel = () => {
      const drag = limitDragRef.current;
      if (!drag) return;
      const s = seriesRef.current;
      if (limitPreviewRef.current && s) {
        s.removePriceLine(limitPreviewRef.current);
        limitPreviewRef.current = null;
      }
      limitDragRef.current = null;
      setLimitDragState(null);
      if (lineOverlayRef.current) lineOverlayRef.current.style.pointerEvents = "none";
    };
    limitCancelRef.current = cancel;

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("[data-chart-context-menu]")) return;
      setContextMenu(null);
    };
    const handleWheel = () => setContextMenu(null);
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("wheel", handleWheel, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("wheel", handleWheel, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [contextMenu]);

  const editorDrawing = editor ? drawings.find((drawing) => drawing.id === editor.id) ?? null : null;

  const handleEditorChange = (id: string, patch: Partial<Drawing>) => {
    const next = drawingsRef.current.map((drawing) =>
      drawing.id === id ? { ...drawing, ...patch } : drawing
    );
    onDrawingsChange(next);
    scheduleDraw();
  };

  const handleEditorDelete = (id: string) => {
    onDrawingsChange(drawingsRef.current.filter((drawing) => drawing.id !== id));
    setSelectedId(null);
    setEditor(null);
    scheduleDraw();
  };

  const handleLinePointerDown = (e: React.PointerEvent) => {
    const series = seriesRef.current;
    const host = chartHostRef.current;
    if (!series || !host) return;
    const rect = host.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const TH = 8;

    // Pending limit orders are draggable first.
    for (const order of pendingOrdersRef.current) {
      const lineY = series.priceToCoordinate(order.limitPrice);
      if (lineY !== null && Math.abs(y - lineY) <= TH) {
        e.preventDefault();
        e.stopPropagation();
        const spec = miniModeRef.current ? CONTRACT_SPECS[order.symbol].micro : CONTRACT_SPECS[order.symbol].standard;
        const priceRaw = series.coordinateToPrice(y);
        const price = priceRaw === null ? order.limitPrice : Math.round(priceRaw / spec.tickSize) * spec.tickSize;
        limitDragRef.current = {
          id: order.id,
          tickSize: spec.tickSize,
          currentPrice: price,
        };
        setLimitDragState({ id: order.id, price, ticks: 0, y: lineY });
        if (lineOverlayRef.current) lineOverlayRef.current.style.pointerEvents = "auto";
        return;
      }
    }

    const pos = positionRef.current;
    if (!pos) return;
    const entryY = series.priceToCoordinate(pos.avgEntry);
    const slY = pos.slPrice !== null ? series.priceToCoordinate(pos.slPrice) : null;
    const tpY = pos.tpPrice !== null ? series.priceToCoordinate(pos.tpPrice) : null;
    let mode: "entry-pending" | "move-sl" | "move-tp" | null = null;
    if (slY !== null && Math.abs(y - slY) <= TH) mode = "move-sl";
    else if (tpY !== null && Math.abs(y - tpY) <= TH) mode = "move-tp";
    else if (entryY !== null && Math.abs(y - entryY) <= TH) mode = "entry-pending";
    if (!mode) return;
    e.preventDefault();
    e.stopPropagation();
    const spec = miniModeRef.current ? CONTRACT_SPECS[pos.symbol].micro : CONTRACT_SPECS[pos.symbol].standard;
    const priceRaw = series.coordinateToPrice(y);
    const price =
      priceRaw === null ? pos.avgEntry : Math.round(priceRaw / spec.tickSize) * spec.tickSize;
    lineDragRef.current = {
      mode,
      side: pos.side,
      entry: pos.avgEntry,
      tickSize: spec.tickSize,
      pointValue: spec.pointValue,
      qty: pos.qty,
      currentPrice: price,
    };
    setIsLineDragging(true);
    if (lineOverlayRef.current) lineOverlayRef.current.style.pointerEvents = "auto";
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handler = (event: MouseEvent) => {
      event.preventDefault();
      const host = chartHostRef.current;
      const series = seriesRef.current;
      const rect = host?.getBoundingClientRect();
      const y = rect ? event.clientY - rect.top : 0;
      const raw = series && rect ? series.coordinateToPrice(y) : null;
      const price = raw === null ? null : Math.round(raw / tickSizeRef.current) * tickSizeRef.current;

      setContextMenu({ x: event.clientX, y: event.clientY, price });
    };
    container.addEventListener("contextmenu", handler);
    return () => container.removeEventListener("contextmenu", handler);
  }, []);

  return (
    <div ref={containerRef} className="absolute inset-0">
      <div ref={chartHostRef} className="absolute inset-0" />
      <canvas ref={overlayRef} className="absolute inset-0 z-10 touch-none" />
      <div
        ref={lineOverlayRef}
        className="absolute inset-0 z-20"
        style={{
          pointerEvents: isLineDragging || lineHover ? "auto" : "none",
          cursor: isLineDragging ? "grabbing" : lineHover ? "ns-resize" : "default",
        }}
        onPointerDown={handleLinePointerDown}
        onWheel={(e) => {
          if (isLineDragging || lineHover) e.preventDefault();
        }}
      />
      {limitDragState && (
        <div className="pointer-events-none absolute z-30 rounded border border-edge bg-[#080d13]/95 px-2 py-1 text-[10px] tabular-nums text-slate-200 shadow-lg"
             style={{ top: Math.max(4, limitDragState.y - 18), right: 12 }}>
          <span className="text-sky-300">LIMIT</span>{" "}
          {formatPrice(limitDragState.price, priceDecimals)}
        </div>
      )}

      {lineDragState && (
        <div className="pointer-events-none absolute z-30 rounded border border-edge bg-[#080d13]/95 px-2 py-1 text-[10px] tabular-nums text-slate-200 shadow-lg"
             style={{ top: Math.max(4, lineDragState.y - 18), right: 12 }}>
          <span className={lineDragState.kind === "sl" ? "text-rose-300" : "text-emerald-300"}>
            {lineDragState.kind.toUpperCase()}
          </span>{" "}
          {formatPrice(lineDragState.price, priceDecimals)} ({lineDragState.ticks} ticks){" "}
          <span className={lineDragState.expectedPnl >= 0 ? "text-emerald-300" : "text-rose-300"}>
            {lineDragState.expectedPnl >= 0 ? "+" : ""}{lineDragState.expectedPnl.toFixed(2)}
          </span>
        </div>
      )}

      {contextMenu && (
        <ChartContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          price={contextMenu.price}
          tickSize={tickSize}
          priceDecimals={priceDecimals}
          hasPosition={!!position}
          showExecutions={showExecutions}
          autoScale={settings.autoScale}
          onResetView={() => onResetViewRef.current?.()}
          onCopyPrice={(price) => {
            try {
              void navigator.clipboard?.writeText(formatPrice(price, priceDecimals));
            } catch {
              // ignore clipboard failures
            }
          }}
          onAddHorizontalLine={(price) => {
            const drawing = createDrawing("hline", [{ time: 0, price }], DEFAULT_STYLE.hline);
            onDrawingsChange([...drawingsRef.current, drawing]);
            scheduleDraw();
          }}
          onSetStopLoss={(price) => onSetStopLoss?.(price)}
          onSetTakeProfit={(price) => onSetTakeProfit?.(price)}
          onPlaceLimitOrder={onPlaceLimitOrder}
          onCancelAllLimitOrders={onCancelAllLimitOrders}
          onToggleShowExecutions={() => onToggleShowExecutions?.()}
          onToggleAutoScale={() => onToggleAutoScale?.()}
          onRemoveAllDrawings={() => onDrawingsChange([])}
          onClearExecutionHistory={() => onClearExecutionHistory?.()}
          onOpenSettings={() => onOpenSettings?.()}
          onClose={() => setContextMenu(null)}
        />
      )}

      {editor && editorDrawing && (
        <DrawingEditor
          drawing={editorDrawing}
          x={editor.x}
          y={editor.y}
          containerWidth={sizeRef.current.width}
          containerHeight={sizeRef.current.height}
          decimals={priceDecimals}
          tickSize={tickSize}
          onChange={handleEditorChange}
          onDelete={handleEditorDelete}
          onClose={() => setEditor(null)}
        />
      )}

      {hover && (
        <div className="pointer-events-none absolute left-3 top-2 z-20 flex items-center gap-2 rounded border border-edge/70 bg-[#080d13]/85 px-2 py-1 text-[10px] tabular-nums text-slate-500">
          <span>
            {new Date(hover.time * 1000).toLocaleTimeString("en-GB", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
              timeZone: timezoneName(settings.timezone),
            })}
          </span>
          <span>
            O <span className="text-slate-200">{formatPrice(hover.open, priceDecimals)}</span>
          </span>
          <span>
            H <span className="text-slate-200">{formatPrice(hover.high, priceDecimals)}</span>
          </span>
          <span>
            L <span className="text-slate-200">{formatPrice(hover.low, priceDecimals)}</span>
          </span>
          <span>
            C <span className="text-slate-200">{formatPrice(hover.close, priceDecimals)}</span>
          </span>
          {hover.synthetic && settings.syntheticLabel && (
            <span className="rounded-sm border border-cyan-500/40 bg-cyan-500/10 px-1 py-0.5 text-[8px] font-semibold tracking-wider text-cyan-300">
              SYNTHETIC BRIDGE
            </span>
          )}
        </div>
      )}

      {settings.countdown && countdownText && (
        <div className="pointer-events-none absolute bottom-3 right-16 z-20 rounded border border-edge bg-[#080d13]/85 px-2 py-1 text-[10px] tabular-nums text-slate-300">
          close in {countdownText}
        </div>
      )}

      {loading && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="flex items-center gap-2 rounded border border-edge bg-[#0b1017]/90 px-3 py-2 text-[11px] text-muted">
            <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
            Loading {symbol} candles from yfinance…
          </div>
        </div>
      )}

      {!loading && bars.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="rounded border border-edge bg-[#0b1017]/90 px-3 py-2 text-[11px] text-muted">
            No candles yet for {symbol} ({timeframe}). Waiting for data…
          </div>
        </div>
      )}

      {!loading && bars.length > 0 && (
        <div className="pointer-events-none absolute bottom-16 left-3 z-20 text-[10px] uppercase tracking-wider text-slate-500">
          synthetic · {formatPrice(bars[bars.length - 1].close, priceDecimals)}
        </div>
      )}
    </div>
  );
}
