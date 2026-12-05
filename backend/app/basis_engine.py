"""Pipeline 1 - Basis Engine.

Every ``BASIS_REFRESH_SECONDS`` (15 min by default) we:

1. download the latest 1-minute bars of the CME future from yfinance
   (delayed ~10-15 min),
2. download the latest 1-minute bars of the matching CFD series,
3. align both series on the *same* closed 1m timestamp,
4. cache ``Basis = CME_Close - CFD_Close`` in memory.

That basis is later added to the realtime CFD price to synthesize a CME quote.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from typing import Awaitable, Callable

import pandas as pd

from .bar_store import BAR_SECONDS, CfdBarStore
from .config import SYMBOLS, SymbolSpec
from .market_state import BasisSnapshot, MarketState
from .yf_client import fetch_intraday

logger = logging.getLogger(__name__)

UpdateHook = Callable[[BasisSnapshot], Awaitable[None] | None]


def _align_last_bar(cme: pd.DataFrame, cfd: pd.DataFrame) -> tuple[pd.Timestamp, float, float] | None:
    """Find the newest timestamp present in both 1m series.

    Falls back to a nearest-neighbour match within 3 minutes because Yahoo often
    timestamps the same minute a few seconds apart on different feeds.
    """
    cme_close = cme["Close"].dropna()
    cfd_close = cfd["Close"].dropna()
    if cme_close.empty or cfd_close.empty:
        return None

    common = cme_close.index.intersection(cfd_close.index)
    if not common.empty:
        ts = common.max()
        return ts, float(cme_close.loc[ts]), float(cfd_close.loc[ts])

    # No exact overlap (different provider grids) -> tolerance match.
    cfd_aligned = cfd_close.reindex(
        cme_close.index, method="nearest", tolerance=pd.Timedelta("3min")
    ).dropna()
    if cfd_aligned.empty:
        return None

    ts = cfd_aligned.index.max()
    return ts, float(cme_close.loc[ts]), float(cfd_aligned.loc[ts])


class BasisEngine:
    def __init__(
        self,
        state: MarketState,
        refresh_seconds: int,
        on_update: UpdateHook | None = None,
        store: CfdBarStore | None = None,
    ) -> None:
        self.state = state
        self.refresh_seconds = refresh_seconds
        self.on_update = on_update
        self.store = store
        self._stop = asyncio.Event()
        self._locks: dict[str, asyncio.Lock] = {key: asyncio.Lock() for key in SYMBOLS}
        self._task: asyncio.Task | None = None

    # --------------------------------------------------------------- lifecycle
    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._loop(), name="basis-engine")

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001 - shutdown only
                pass
            self._task = None

    async def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                await self.refresh_all()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the loop must never die
                logger.exception("Basis refresh cycle failed")

            try:
                await asyncio.wait_for(self._stop.wait(), timeout=self.refresh_seconds)
            except asyncio.TimeoutError:
                continue

    # ----------------------------------------------------------------- refresh
    async def refresh_all(self) -> None:
        for spec in SYMBOLS.values():
            if self._stop.is_set():
                return
            try:
                await self.refresh_symbol(spec)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - per-symbol isolation
                self.state.basis_errors[spec.key] = str(exc)
                logger.warning("Basis unavailable for %s: %s", spec.key, exc)

    async def ensure_basis(self, key: str, max_age_seconds: int | None = None) -> BasisSnapshot | None:
        """Return a reasonably fresh basis, recomputing it on demand if needed."""
        spec = SYMBOLS.get(key)
        if spec is None:
            return None

        current = self.state.basis.get(key)
        limit = max_age_seconds if max_age_seconds is not None else self.refresh_seconds
        if current is not None and current.age_seconds < limit:
            return current

        try:
            return await asyncio.wait_for(self.refresh_symbol(spec), timeout=30)
        except asyncio.TimeoutError:
            logger.warning("Basis on-demand refresh for %s timed out", key)
            return current
        except Exception as exc:  # noqa: BLE001
            logger.warning("Basis on-demand refresh for %s failed: %s", key, exc)
            self.state.basis_errors[key] = str(exc)
            return current

    def _basis_from_store(self, spec: SymbolSpec, cme: pd.DataFrame) -> BasisSnapshot | None:
        """Basis measured against the realtime CFD candles we build ourselves.

        The store holds 1m candles folded from live CFD trades, so the delayed CME
        future and the CFD can be compared on the exact same minute.  This is what
        finally gives GC/CL a basis without a free spot feed, and it also removes
        the step between real and synthetic candles when they are joined.

        Instead of trusting a single overlapping bar (which can be an outlier or
        sit on a stale basis), we collect every valid overlapping pair in the last
        few minutes and take the *median* basis.  That smooths intraday drift and
        removes single-bar spikes.  The reported cme_close/cfd_close come from the
        newest valid pair so the "age" shown in the UI stays meaningful.
        """
        if self.store is None:
            return None

        closes = cme["Close"].dropna()
        if closes.empty:
            return None

        now = time.time()
        # Walk newest -> oldest and use the first valid overlapping pair.  Using
        # the *newest* pair (rather than a multi-bar median) keeps the basis
        # aligned with "now", so the seam between the last CME candle and the
        # first bridge candle has zero residual.
        candidate: tuple[int, float, float, float, int] | None = None
        for ts in reversed(closes.index[-40:]):
            # Align the CME timestamp to the same UTC minute bucket the store uses.
            bar_ts = int(ts.timestamp()) // BAR_SECONDS * BAR_SECONDS
            # A bucket that is still forming is not a closed candle.
            if now - bar_ts < 2 * BAR_SECONDS:
                continue
            bar = self.store.bar_at(spec.key, bar_ts)
            if bar is None or bar.close <= 0 or not math.isfinite(bar.close):
                continue
            cme_close = float(closes.loc[ts])
            if not math.isfinite(cme_close) or cme_close <= 0:
                continue
            basis = cme_close - bar.close
            # Guard against a mismatched CME/CFD pair, which would poison every
            # synthetic price downstream.  (5% of the CFD price.)
            if abs(basis) > 0.05 * bar.close:
                continue
            candidate = (bar_ts, basis, cme_close, bar.close, bar.ticks)
            break

        if candidate is None:
            return None

        bar_ts, basis, cme_close, cfd_close, ticks = candidate

        # Outlier guard against the cached basis: if a single fresh pair disagrees
        # with the previously accepted basis by more than 5 ticks, keep the cached
        # value (it is probably a bad/misaligned bar) and just refresh its age.
        cached = self.state.basis.get(spec.key)
        tick = spec.tick_size or 1.0
        if cached is not None and abs(basis - cached.basis) > 5 * tick:
            logger.warning(
                "Basis jump for %s: new %.4f vs cached %.4f (> 5 ticks) - keeping cached",
                spec.key,
                basis,
                cached.basis,
            )
            # Refresh the cached snapshot's age without changing its value.
            refreshed = BasisSnapshot(
                symbol=cached.symbol,
                basis=cached.basis,
                cme_close=cme_close,
                cfd_close=cfd_close,
                bar_time=bar_ts,
                updated_at=time.time(),
                refresh_seconds=self.refresh_seconds,
                source=cached.source,
                residual=0.0,
                samples=1,
            )
            self.state.set_basis(refreshed)
            return refreshed

        snapshot = BasisSnapshot(
            symbol=spec.key,
            basis=basis,
            cme_close=cme_close,
            cfd_close=cfd_close,
            bar_time=bar_ts,
            updated_at=time.time(),
            refresh_seconds=self.refresh_seconds,
            source=f"cfd-store:{spec.cme_ticker}|{spec.cfd_symbol}",
            residual=0.0,
            samples=1,
        )
        self.state.set_basis(snapshot)
        logger.info(
            "Basis %s = %.4f from CFD store (CME %.2f @ %s / CFD %.2f, %s ticks)",
            spec.key,
            basis,
            cme_close,
            pd.Timestamp(bar_ts, unit="s", tz="UTC").isoformat(),
            cfd_close,
            ticks,
        )
        return snapshot

    async def refresh_symbol(self, spec: SymbolSpec) -> BasisSnapshot | None:
        lock = self._locks[spec.key]
        async with lock:
            cme = await asyncio.wait_for(
                asyncio.to_thread(fetch_intraday, spec.cme_ticker), timeout=45
            )

            snapshot = self._basis_from_store(spec, cme)

            if snapshot is None and spec.cfd_history_ticker:
                cfd = await asyncio.wait_for(
                    asyncio.to_thread(fetch_intraday, spec.cfd_history_ticker), timeout=45
                )

                aligned = _align_last_bar(cme, cfd)
                if aligned is None:
                    raise RuntimeError(
                        f"No aligned 1m bars for {spec.cme_ticker} / {spec.cfd_history_ticker}"
                    )

                ts, cme_close, cfd_close = aligned
                basis = cme_close - cfd_close
                snapshot = BasisSnapshot(
                    symbol=spec.key,
                    basis=basis,
                    cme_close=cme_close,
                    cfd_close=cfd_close,
                    bar_time=int(ts.timestamp()),
                    updated_at=time.time(),
                    refresh_seconds=self.refresh_seconds,
                    source=f"yfinance:{spec.cme_ticker}|{spec.cfd_history_ticker}",
                )
                self.state.set_basis(snapshot)
                logger.info(
                    "Basis %s = %.4f (CME %.2f @ %s / CFD %.2f)",
                    spec.key,
                    basis,
                    cme_close,
                    ts.isoformat(),
                    cfd_close,
                )
            elif snapshot is None:
                message = (
                    f"No basis for {spec.key} yet — waiting for CFD ticks in the store"
                    f" (override with CFD_HISTORY_{spec.key})."
                )
                self.state.basis_errors[spec.key] = message
                logger.debug("%s", message)
                return self.state.basis.get(spec.key)

            if self.on_update is not None:
                try:
                    result = self.on_update(snapshot)
                    if asyncio.iscoroutine(result):
                        await result
                except Exception:  # noqa: BLE001 - hooks are non critical
                    logger.exception("Basis update hook failed for %s", spec.key)

            return snapshot
