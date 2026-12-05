"""Tick -> 1m CFD candle aggregator with a SQLite ring buffer.

The Finnhub websocket already delivers a realtime CFD trade tape, so there is no
need for a paid CFD *history* provider (Finnhub's candle endpoint is not part of
the free plan and Yahoo has no free XAU/WTI/SPX-CFD series).  We fold those
trades into 1-minute candles ourselves:

* buckets are aligned to UTC minutes, so they line up 1:1 with yfinance CME
  bars and can be subtracted to measure the basis,
* the newest ``CFD_BUFFER_HOURS`` stay in memory for cheap lookups,
* every touched bucket is mirrored to SQLite, so a restart keeps the candles
  that fill the 10-15 minute CME delay gap.

Only CFD trades may enter this store.  ``FallbackPoller`` publishes *delayed CME*
prices, and feeding those in would double count the basis.
"""

from __future__ import annotations

import asyncio
import logging
import math
import sqlite3
import threading
import time
from pathlib import Path
from typing import Iterable, NamedTuple

logger = logging.getLogger(__name__)

BAR_SECONDS = 60

_SCHEMA = """
CREATE TABLE IF NOT EXISTS cfd_1m (
    symbol TEXT NOT NULL,
    ts     INTEGER NOT NULL,
    open   REAL NOT NULL,
    high   REAL NOT NULL,
    low    REAL NOT NULL,
    close  REAL NOT NULL,
    ticks  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (symbol, ts)
);
CREATE INDEX IF NOT EXISTS cfd_1m_ts ON cfd_1m(ts);
"""

_UPSERT = (
    "INSERT OR REPLACE INTO cfd_1m (symbol, ts, open, high, low, close, ticks) "
    "VALUES (?, ?, ?, ?, ?, ?, ?)"
)


class CfdBar(NamedTuple):
    ts: int
    open: float
    high: float
    low: float
    close: float
    ticks: int


class CfdBarStore:
    """In-memory 1m CFD candles with periodic SQLite persistence."""

    def __init__(
        self,
        path: str | Path,
        symbols: Iterable[str],
        buffer_hours: int = 48,
        buffer_bars: int = 5000,
        flush_seconds: int = 30,
    ) -> None:
        self.path = Path(path)
        # Hold at least `buffer_bars` 1m candles (and honour the legacy hours
        # setting when it is larger).
        self.buffer_seconds = max(buffer_hours * 3600, max(1, buffer_bars) * BAR_SECONDS)
        self.flush_seconds = max(5, flush_seconds)
        # ts -> [open, high, low, close, tick_count]
        self._bars: dict[str, dict[int, list[float]]] = {key: {} for key in symbols}
        self._dirty: set[tuple[str, int]] = set()
        self._lock = threading.Lock()
        self._schema_ready = False
        self._stop = asyncio.Event()
        self._task: asyncio.Task | None = None
        self.loaded_rows = 0
        self.last_flush_at = 0.0
        self.last_flush_count = 0

    # ------------------------------------------------------------------ schema
    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=10.0)
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        return connection

    def _ensure_schema(self) -> None:
        connection = self._connect()
        try:
            connection.executescript(_SCHEMA)
            connection.commit()
            self._schema_ready = True
        finally:
            connection.close()

    # --------------------------------------------------------------- lifecycle
    def load(self) -> int:
        """Restore the persisted window into memory.  Blocking: call in a thread."""
        try:
            self._ensure_schema()
            cutoff = int(time.time()) - self.buffer_seconds
            connection = self._connect()
            try:
                rows = connection.execute(
                    "SELECT symbol, ts, open, high, low, close, ticks FROM cfd_1m WHERE ts >= ?",
                    (cutoff,),
                ).fetchall()
            finally:
                connection.close()
        except Exception as exc:  # noqa: BLE001 - a broken file must not stop the app
            logger.warning("CFD store could not be loaded (%s): %s", self.path, exc)
            return 0

        restored = 0
        with self._lock:
            for symbol, ts, open_, high, low, close, ticks in rows:
                bucket = self._bars.setdefault(symbol, {})
                if bucket.get(ts) is None:
                    restored += 1
                bucket[int(ts)] = [float(open_), float(high), float(low), float(close), int(ticks or 0)]
        self.loaded_rows = restored
        if restored:
            logger.info(
                "CFD store restored %s bars (last %sh) from %s",
                restored,
                self.buffer_seconds // 3600,
                self.path.name,
            )
        return restored

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._loop(), name="cfd-store-flush")

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001 - shutdown only
                pass
            self._task = None
        await self.flush()

    async def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=self.flush_seconds)
            except asyncio.TimeoutError:
                pass
            try:
                await self.flush()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - persistence is best effort
                logger.exception("CFD store flush loop failed")

    # ------------------------------------------------------------------ ingest
    def ingest(self, symbol: str, price: float, timestamp: float) -> None:
        """Fold one CFD trade into its UTC-aligned 1m and sub-minute buckets."""
        if not math.isfinite(price) or price <= 0:
            return
        bar_ts = int(timestamp) // BAR_SECONDS * BAR_SECONDS

        with self._lock:
            bucket = self._bars.setdefault(symbol, {})
            bar = bucket.get(bar_ts)
            if bar is None:
                bucket[bar_ts] = [price, price, price, price, 1]
            else:
                if price > bar[1]:
                    bar[1] = price
                if price < bar[2]:
                    bar[2] = price
                bar[3] = price
                bar[4] += 1
            self._dirty.add((symbol, bar_ts))
            self._trim(symbol)

    def _trim(self, symbol: str) -> None:
        bucket = self._bars.get(symbol)
        if not bucket:
            return
        # A tick always lands on "now", so the newest key is a safe reference.
        cutoff = max(bucket) - self.buffer_seconds
        stale = [ts for ts in bucket if ts < cutoff]
        for ts in stale:
            del bucket[ts]

    # ------------------------------------------------------------------ queries
    def slice(self, symbol: str, start_ts: int, end_ts: int) -> list[CfdBar]:
        """Bars with ``start_ts <= ts < end_ts`` in ascending order."""
        with self._lock:
            bucket = self._bars.get(symbol) or {}
            items = [
                CfdBar(ts, bar[0], bar[1], bar[2], bar[3], int(bar[4]))
                for ts, bar in sorted(bucket.items())
                if start_ts <= ts < end_ts
            ]
        return items

    def bar_at(self, symbol: str, ts: int) -> CfdBar | None:
        with self._lock:
            bar = (self._bars.get(symbol) or {}).get(ts)
            if bar is None:
                return None
            return CfdBar(ts, bar[0], bar[1], bar[2], bar[3], int(bar[4]))

    def oldest(self, symbol: str) -> CfdBar | None:
        with self._lock:
            bucket = self._bars.get(symbol) or {}
            if not bucket:
                return None
            ts = min(bucket)
            bar = bucket[ts]
            return CfdBar(ts, bar[0], bar[1], bar[2], bar[3], int(bar[4]))

    def latest(self, symbol: str) -> CfdBar | None:
        with self._lock:
            bucket = self._bars.get(symbol) or {}
            if not bucket:
                return None
            ts = max(bucket)
            bar = bucket[ts]
            return CfdBar(ts, bar[0], bar[1], bar[2], bar[3], int(bar[4]))

    def stats(self) -> dict:
        now = int(time.time())
        with self._lock:
            snapshot = {
                key: {
                    "bars": len(bucket),
                    "oldest_age": (now - min(bucket)) if bucket else None,
                    "newest_age": (now - max(bucket)) if bucket else None,
                }
                for key, bucket in self._bars.items()
            }
        return {
            "path": str(self.path),
            "buffer_hours": self.buffer_seconds // 3600,
            "symbols": snapshot,
            "dirty": len(self._dirty),
            "last_flush_age": round(now - self.last_flush_at, 1) if self.last_flush_at else None,
            "last_flush_rows": self.last_flush_count,
        }

    # ------------------------------------------------------------------- flush
    def _write_sync(self, rows: list[tuple]) -> None:
        if not self._schema_ready:
            self._ensure_schema()
        cutoff = int(time.time()) - self.buffer_seconds
        connection = self._connect()
        try:
            connection.executemany(_UPSERT, rows)
            connection.execute("DELETE FROM cfd_1m WHERE ts < ?", (cutoff,))
            connection.commit()
        finally:
            connection.close()


    async def flush(self) -> int:
        with self._lock:
            if not self._dirty:
                return 0
            pending = list(self._dirty)
            self._dirty.clear()
            rows = []
            for symbol, ts in pending:
                bar = (self._bars.get(symbol) or {}).get(ts)
                if bar is not None:
                    rows.append((symbol, ts, bar[0], bar[1], bar[2], bar[3], int(bar[4])))

        if not rows:
            return 0
        try:
            await asyncio.to_thread(self._write_sync, rows)
        except Exception as exc:  # noqa: BLE001 - retry on the next cycle
            logger.warning("CFD store write failed, will retry: %s", exc)
            with self._lock:
                self._dirty.update((row[0], row[1]) for row in rows)
            return 0

        self.last_flush_at = time.time()
        self.last_flush_count = len(rows)
        logger.debug("CFD store flushed %s bars", len(rows))
        return len(rows)
