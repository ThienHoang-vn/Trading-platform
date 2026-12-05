"""Thread-safe-enough in-memory cache shared by the two async pipelines.

The cache is deliberately tiny: basis per symbol, latest tick per symbol and a
small amount of diagnostics for the REST/status endpoints.  Because every write
happens inside the event loop (blocking yfinance work is pushed to a thread and
only the final assignment happens here), plain dicts are sufficient.
"""

from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field

from .config import SYMBOLS, SymbolSpec


@dataclass
class BasisSnapshot:
    symbol: str
    basis: float
    cme_close: float
    cfd_close: float
    bar_time: int          # unix seconds of the aligned 1m candle
    updated_at: float      # unix seconds when we computed it
    refresh_seconds: int
    source: str
    residual: float = 0.0   # newest (CME - (CFD + basis)), diagnostic
    samples: int = 1         # number of overlapping bars used for the basis

    @property
    def age_seconds(self) -> float:
        return max(0.0, time.time() - self.updated_at)

    @property
    def stale(self) -> bool:
        return self.age_seconds > self.refresh_seconds * 2.5

    def as_dict(self) -> dict:
        data = asdict(self)
        data["age_seconds"] = round(self.age_seconds, 1)
        data["stale"] = self.stale
        data["basis"] = round(self.basis, 6)
        return data


@dataclass
class TickSnapshot:
    symbol: str
    price: float            # synthetic CME price, tick-rounded
    cfd_price: float
    basis: float
    tick_size: float
    bar_time: int           # unix seconds of the feed timestamp
    received_at: float
    source: str
    basis_ready: bool

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass
class FeedHealth:
    connected: bool = False
    last_message_at: float = 0.0
    last_error: str = ""
    connect_attempts: int = 0
    fallback_last_poll_at: float = 0.0

    def as_dict(self) -> dict:
        now = time.time()
        return {
            "connected": self.connected,
            "last_message_age": round(now - self.last_message_at, 1) if self.last_message_at else None,
            "last_error": self.last_error,
            "connect_attempts": self.connect_attempts,
            "fallback_last_poll_age": (
                round(now - self.fallback_last_poll_at, 1) if self.fallback_last_poll_at else None
            ),
        }


class MarketState:
    def __init__(self) -> None:
        self.basis: dict[str, BasisSnapshot] = {}
        self.ticks: dict[str, TickSnapshot] = {}
        self.basis_errors: dict[str, str] = {}
        self.feed = FeedHealth()
        self.started_at = time.time()

    # ------------------------------------------------------------------ basis
    def set_basis(self, snapshot: BasisSnapshot) -> None:
        self.basis[snapshot.symbol] = snapshot
        self.basis_errors.pop(snapshot.symbol, None)

    def get_basis_value(self, symbol: str) -> float:
        snapshot = self.basis.get(symbol)
        return snapshot.basis if snapshot else 0.0

    # ------------------------------------------------------------------- tick
    def set_tick(self, tick: TickSnapshot) -> None:
        self.ticks[tick.symbol] = tick

    # -------------------------------------------------------------- snapshots
    def symbol_state(self, spec: SymbolSpec) -> dict:
        tick = self.ticks.get(spec.key)
        basis = self.basis.get(spec.key)
        return {
            "symbol": spec.key,
            "tick_size": spec.tick_size,
            "price_decimals": spec.price_decimals,
            "cfd_symbol": spec.cfd_symbol,
            "cme_ticker": spec.cme_ticker,
            "basis": basis.as_dict() if basis else None,
            "tick": tick.as_dict() if tick else None,
            "basis_error": self.basis_errors.get(spec.key),
        }

    def snapshot(self) -> dict:
        return {
            "server_time": int(time.time()),
            "uptime_seconds": round(time.time() - self.started_at, 1),
            "feed": self.feed.as_dict(),
            "symbols": {key: self.symbol_state(spec) for key, spec in SYMBOLS.items()},
        }
