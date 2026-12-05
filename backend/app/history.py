"""History API: 200+ delayed CME candles plus a continuous synthetic tail.

yfinance 1m data is delayed ~10-15 minutes, so the newest CME candle is always
"in the past".  Left alone that leaves an empty rectangle between the last CME
candle and *now*.  To close it we reuse the realtime CFD candles collected by
:mod:`app.bar_store` (trades folded into 1m OHLC), add the cached basis and
insert those synthetic candles into every bucket the CME series is missing.

Rules that keep the bridge honest:

* it only runs when the delay gap is positive and within
  ``BRIDGE_GAP_MAX_SECONDS`` (6h), so a weekend or a Yahoo outage never
  fabricates days of candles,
* buckets inside the daily Globex halt (17:00-18:00 ET) stay empty, because both
  CME and the CFD are closed there and a candle would be fiction,
* synthetic candles are flagged ``is_synthetic`` and keep ``volume = 0`` so the
  UI can render them dimmer than exchange data.
"""

from __future__ import annotations

import asyncio
import logging
import statistics
import time
from datetime import datetime, timedelta, timezone

import pandas as pd

from .bar_store import BAR_SECONDS, CfdBar, CfdBarStore
from .config import SymbolSpec, TF_FETCH, TIMEFRAMES, settings
from .market_state import BasisSnapshot
from .yf_client import fetch_intraday

logger = logging.getLogger(__name__)

_OHLC = ("Open", "High", "Low", "Close")


def _resample(frame: pd.DataFrame, rule: str) -> pd.DataFrame:
    if frame.empty:
        return frame
    if "Volume" not in frame.columns:
        frame = frame.assign(Volume=0.0)
    out = frame.resample(rule, label="left", closed="left").agg(
        {"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}
    )
    return out.dropna(subset=list(_OHLC))


def _to_bars(frame: pd.DataFrame, decimals: int, synthetic: set[int]) -> list[dict]:
    bars: list[dict] = []
    for ts, row in frame.iterrows():
        try:
            seconds = int(ts.timestamp())
            bars.append(
                {
                    "time": seconds,
                    "open": round(float(row["Open"]), decimals),
                    "high": round(float(row["High"]), decimals),
                    "low": round(float(row["Low"]), decimals),
                    "close": round(float(row["Close"]), decimals),
                    "volume": float(row["Volume"]) if pd.notna(row["Volume"]) else 0.0,
                    "is_synthetic": seconds in synthetic,
                }
            )
        except (TypeError, ValueError, OverflowError):
            continue
    return bars


# --------------------------------------------------------------- market hours
def _nth_sunday_utc(year: int, month: int, n: int, hour: int) -> int:
    first = datetime(year, month, 1, hour, tzinfo=timezone.utc)
    offset = (6 - first.weekday()) % 7  # Monday=0 ... Sunday=6
    return int((first + timedelta(days=offset + 7 * (n - 1))).timestamp())


def _et_offset_seconds(ts: int) -> int:
    """UTC-5 (EST) or UTC-4 (EDT) — US Eastern, computed without tzdata."""
    year = datetime.fromtimestamp(ts, tz=timezone.utc).year
    dst_start = _nth_sunday_utc(year, 3, 2, 7)   # 2nd Sunday of March, 07:00 UTC
    dst_end = _nth_sunday_utc(year, 11, 1, 6)    # 1st Sunday of November, 06:00 UTC
    return -4 * 3600 if dst_start <= ts < dst_end else -5 * 3600


def _in_maintenance_window(ts: int) -> bool:
    """True for the daily 17:00-18:00 ET halt shared by CME and the CFDs."""
    return datetime.fromtimestamp(ts + _et_offset_seconds(ts), tz=timezone.utc).hour == 17


# ---------------------------------------------------------------------- bridge
def _aggregate_cfd(by_ts: dict[int, CfdBar], bucket: int, seconds: int) -> tuple[float, float, float, float] | None:
    window = [by_ts[ts] for ts in range(bucket, bucket + seconds, BAR_SECONDS) if ts in by_ts]
    if not window:
        return None
    return (
        window[0].open,
        max(bar.high for bar in window),
        min(bar.low for bar in window),
        window[-1].close,
    )


def _collect_synthetic(
    store: CfdBarStore,
    spec: SymbolSpec,
    basis: float,
    seconds: int,
    first_ts: int,
    present: set[int],
) -> dict[int, tuple[float, float, float, float]]:
    """Bridge candles for every output bucket the CME series cannot fill."""
    first_bucket = first_ts // seconds * seconds
    last_bucket = int(time.time()) // seconds * seconds
    by_ts = {bar.ts: bar for bar in store.slice(spec.key, first_bucket, last_bucket + seconds)}

    synthetic: dict[int, tuple[float, float, float, float]] = {}
    bucket = first_bucket
    while bucket <= last_bucket:
        if bucket not in present and not _in_maintenance_window(bucket):
            ohlc = _aggregate_cfd(by_ts, bucket, seconds)
            if ohlc is not None:
                open_, high, low, close = ohlc
                synthetic[bucket] = (
                    open_ + basis,
                    high + basis,
                    low + basis,
                    close + basis,
                )
        bucket += seconds
    return synthetic


def _first_run_proxy(
    spec: SymbolSpec,
    seconds: int,
    cme: pd.DataFrame,
    present: set[int],
) -> dict[int, tuple[float, float, float, float]]:
    """Cold-start only: bridge candles from a rescaled US ETF.

    On the very first run the CFD store has no candles yet, so the newest CME
    candles would still be followed by an empty delay gap.  SPY/QQQ/GLD/USO quote
    the extended session (04:00-20:00 ET) and Yahoo keeps their 1m history, so
    scaling the ETF to the CME level closes most of the gap until enough real CFD
    ticks are persisted.  Once the store has data this path is never used again.
    """
    if not spec.bridge_proxy_ticker:
        return {}

    proxy = fetch_intraday(spec.bridge_proxy_ticker, "2d", prepost=True)
    proxy_close = proxy["Close"].dropna()
    cme_close = cme["Close"].dropna()
    if proxy_close.empty or cme_close.empty:
        return {}

    common = cme_close.index.intersection(proxy_close.index)
    ratios = [
        float(cme_close.loc[ts]) / float(proxy_close.loc[ts])
        for ts in list(common)[-30:]
        if float(proxy_close.loc[ts]) > 0
    ]
    if not ratios:
        return {}
    scale = statistics.median(ratios)

    grouped: dict[int, list[pd.Series]] = {}
    for ts, row in proxy.iterrows():
        bucket = int(ts.timestamp()) // seconds * seconds
        grouped.setdefault(bucket, []).append(row)

    first_bucket = int(cme_close.index.max().timestamp()) // seconds * seconds + seconds
    last_bucket = int(time.time()) // seconds * seconds
    synthetic: dict[int, tuple[float, float, float, float]] = {}
    for bucket, rows in grouped.items():
        if bucket < first_bucket or bucket > last_bucket:
            continue
        if bucket in present or _in_maintenance_window(bucket):
            continue
        synthetic[bucket] = (
            float(rows[0]["Open"]) * scale,
            float(max(row["High"] for row in rows)) * scale,
            float(min(row["Low"] for row in rows)) * scale,
            float(rows[-1]["Close"]) * scale,
        )
    return synthetic


def _build_sync(
    spec: SymbolSpec,
    timeframe: str,
    limit: int,
    basis: float | None,
    bridge: bool,
    store: CfdBarStore | None,
) -> dict:
    rule, seconds = TIMEFRAMES[timeframe]
    period, interval = TF_FETCH.get(timeframe, ("5d", "1m"))
    frame = fetch_intraday(spec.cme_ticker, period=period, interval=interval)
    cme_last = frame.index.max()
    cme_last_ts = int(cme_last.timestamp())

    resampled = _resample(frame, rule)
    synthetic: dict[int, tuple[float, float, float, float]] = {}
    bridge_error: str | None = None
    gap_seconds = time.time() - cme_last_ts

    if bridge and store is not None and 0 < gap_seconds <= settings.bridge_gap_max_seconds:
        present = {int(ts.timestamp()) // seconds * seconds for ts in resampled.index}
        cme_last_bucket = int(frame.index.max().timestamp()) // seconds * seconds
        store_oldest = store.oldest(spec.key)
        # The store cannot cover the whole delay gap on the first run (only the
        # minutes since boot) or after a long outage: the head of the gap is then
        # bridged from a rescaled ETF.  Real CFD candles always win a bucket.
        covered = store_oldest is not None and store_oldest.ts <= cme_last_bucket
        # Without a basis source (GC/CL before any tick lands) the synthetic
        # price simply mirrors the CFD, exactly like the live tick stream does.
        bridge_basis = basis if basis is not None else 0.0
        try:
            synthetic = _collect_synthetic(
                store,
                spec,
                bridge_basis,
                seconds,
                int(frame.index.min().timestamp()),
                present,
            )
        except Exception as exc:  # noqa: BLE001 - bridge is best effort
            bridge_error = str(exc)
            synthetic = {}
            logger.info("Bridge skipped for %s: %s", spec.key, exc)

        if not covered and spec.bridge_proxy_ticker:
            try:
                proxy = _first_run_proxy(spec, seconds, frame, present)
                if proxy:
                    # Real CFD candles always win a bucket over the ETF proxy.
                    proxy.update(synthetic)
                    synthetic = proxy
                    logger.info(
                        "Cold-start bridge for %s from %s: %s bars",
                        spec.key,
                        spec.bridge_proxy_ticker,
                        len(synthetic),
                    )
            except Exception as exc:  # noqa: BLE001 - optional fallback
                logger.info("Cold-start proxy skipped for %s: %s", spec.key, exc)

    merged = resampled
    if synthetic:
        rows = [
            (pd.Timestamp(bucket, unit="s", tz="UTC"), *values, 0.0)
            for bucket, values in sorted(synthetic.items())
        ]
        synthetic_frame = pd.DataFrame(
            rows, columns=["ts", "Open", "High", "Low", "Close", "Volume"]
        ).set_index("ts")
        # The delayed CME candle always wins a duplicated bucket.
        # The delayed CME candle always wins a duplicated bucket: only add
        # synthetic bars for buckets the CME series does not already cover, so
        # no sort/dedup ordering can accidentally drop a real CME candle.
        synthetic_frame = synthetic_frame[~synthetic_frame.index.isin(resampled.index)]
        merged = pd.concat([resampled, synthetic_frame]).sort_index()

    if merged.empty:
        return {
            "symbol": spec.key,
            "timeframe": timeframe,
            "timeframe_seconds": seconds,
            "tick_size": spec.tick_size,
            "price_decimals": spec.price_decimals,
            "cme_ticker": spec.cme_ticker,
            "cfd_symbol": spec.cfd_symbol,
            "bars": [],
            "bridged_bars": 0,
            "bridge_error": bridge_error,
            "basis": basis,
            "last_bar_time": None,
            "served_at": int(time.time()),
        }

    tail = merged.tail(limit)
    synthetic_ts = set(synthetic)
    bars = _to_bars(tail, spec.price_decimals, synthetic_ts)
    return {
        "symbol": spec.key,
        "timeframe": timeframe,
        "timeframe_seconds": seconds,
        "tick_size": spec.tick_size,
        "price_decimals": spec.price_decimals,
        "cme_ticker": spec.cme_ticker,
        "cfd_symbol": spec.cfd_symbol,
        "bars": bars,
        "bridged_bars": sum(1 for bar in bars if bar["is_synthetic"]),
        "bridge_error": bridge_error,
        "basis": basis,
        "delay_minutes": round(max(0.0, (time.time() - cme_last_ts) / 60.0), 1),
        "last_bar_time": cme_last_ts,
        "served_at": int(time.time()),
    }


async def build_history(
    spec: SymbolSpec,
    timeframe: str,
    limit: int,
    basis_snapshot: BasisSnapshot | None,
    bridge: bool = True,
    store: CfdBarStore | None = None,
) -> dict:
    basis = basis_snapshot.basis if basis_snapshot else None
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_build_sync, spec, timeframe, limit, basis, bridge, store),
            timeout=180,
        )
    except asyncio.TimeoutError as exc:
        raise RuntimeError("yfinance timed out while building history") from exc
