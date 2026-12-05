import type { Bar, TickMessage } from "./types";

export const MAX_BARS = 5000;

export function bucketTime(unixSeconds: number, timeframeSeconds: number): number {
  return Math.floor(unixSeconds / timeframeSeconds) * timeframeSeconds;
}

function appendBar(bars: Bar[], bar: Bar, maxBars: number): Bar[] {
  const next = [...bars, bar];
  return next.length > maxBars ? next.slice(next.length - maxBars) : next;
}

function syntheticBar(time: number, price: number): Bar {
  return { time, open: price, high: price, low: price, close: price, synthetic: true };
}

/**
 * Fold a live synthetic tick into the candle series: update the active candle
 * or open a new bucket. Stale ticks (older than the newest candle) are ignored
 * so a delayed fallback poll can never rewrite history. Ticks never overwrite a
 * delayed CME candle: they open a synthetic bar next to it instead.
 */
export function mergeTick(
  bars: Bar[],
  tick: Pick<TickMessage, "price" | "bar_time">,
  timeframeSeconds: number,
  maxBars = MAX_BARS
): Bar[] {
  const price = tick.price;
  if (!Number.isFinite(price) || price <= 0) return bars;

  const bucket = bucketTime(tick.bar_time, timeframeSeconds);

  if (bars.length === 0) return [syntheticBar(bucket, price)];

  const last = bars[bars.length - 1];
  if (bucket === last.time) {
    if (!last.synthetic) return appendBar(bars, syntheticBar(bucket, price), maxBars);
    return [
      ...bars.slice(0, -1),
      {
        time: last.time,
        open: last.open,
        high: Math.max(last.high, price),
        low: Math.min(last.low, price),
        close: price,
        synthetic: true,
      },
    ];
  }

  if (bucket < last.time) return bars;
  return appendBar(bars, syntheticBar(bucket, price), maxBars);
}

export function priceChangePercent(bars: Bar[]): number | null {
  if (bars.length < 2) return null;
  const first = bars[bars.length - 1 - Math.min(bars.length - 1, 20)].close;
  const last = bars[bars.length - 1].close;
  if (!first) return null;
  return ((last - first) / first) * 100;
}
