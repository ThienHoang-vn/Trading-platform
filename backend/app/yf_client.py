"""Blocking yfinance helpers (always called through ``asyncio.to_thread``).

yfinance is slow and occasionally rate-limited, so every fetch is wrapped in a
small TTL cache and every failure is turned into a normal exception that the
async callers can catch.  Nothing here touches the event loop directly.
"""

from __future__ import annotations

import logging
import threading
import time

import pandas as pd
import yfinance as yf

logger = logging.getLogger(__name__)

_OHLC = ["Open", "High", "Low", "Close", "Volume"]
_cache: dict[str, tuple[float, pd.DataFrame]] = {}
_cache_lock = threading.Lock()
_CACHE_TTL = 20.0  # seconds


def _empty_frame() -> pd.DataFrame:
    return pd.DataFrame(columns=_OHLC)


def fetch_intraday(
    ticker: str,
    period: str = "5d",
    interval: str = "1m",
    use_cache: bool = True,
    prepost: bool = False,
) -> pd.DataFrame:
    """Return OHLCV bars for ``ticker`` with a UTC DatetimeIndex.

    ``prepost`` asks Yahoo for the extended session of US ETFs, the only free
    proxy available before the cash open when the CFD tape has no history yet.

    Raises ``RuntimeError`` when Yahoo returns nothing usable, so callers can
    report the failure instead of silently using an empty frame.
    """
    key = f"{ticker}:{period}:{interval}:{'prepost' if prepost else 'regular'}"
    now = time.time()
    if use_cache:
        with _cache_lock:
            cached = _cache.get(key)
        if cached and now - cached[0] < _CACHE_TTL:
            return cached[1]

    try:
        frame = yf.Ticker(ticker).history(
            period=period,
            interval=interval,
            prepost=prepost,
            auto_adjust=False,
            actions=False,
        )
    except Exception as exc:  # yfinance raises a zoo of exception types
        raise RuntimeError(f"yfinance failed for {ticker}: {exc}") from exc

    frame = _normalize(frame)
    if frame.empty:
        raise RuntimeError(f"yfinance returned no 1m bars for {ticker}")

    if use_cache:
        with _cache_lock:
            _cache[key] = (now, frame)
    return frame


def _normalize(frame: pd.DataFrame | None) -> pd.DataFrame:
    if frame is None or frame.empty:
        return _empty_frame()

    if isinstance(frame.columns, pd.MultiIndex):
        frame.columns = [str(col[0]) for col in frame.columns]

    missing = [col for col in ("Open", "High", "Low", "Close") if col not in frame.columns]
    if missing:
        return _empty_frame()

    if "Volume" not in frame.columns:
        frame["Volume"] = 0

    out = frame[_OHLC].copy()
    index = pd.to_datetime(out.index, utc=True, errors="coerce")
    out.index = index
    out = out[~out.index.isna()]
    out = out[~out["Close"].isna()]
    out = out[~out.index.duplicated(keep="last")]
    out = out.sort_index()
    return out
