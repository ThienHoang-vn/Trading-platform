"""Central configuration: asset mapping (CME <-> CFD) and environment settings.

The whole platform is built around the idea that a delayed CME future and a
realtime CFD on the same underlying move almost 1:1.  We measure the constant
offset (basis) on delayed data and apply it to the realtime CFD price.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


@dataclass(frozen=True)
class SymbolSpec:
    """One tradable mapping between a CME future and a CFD quote."""

    key: str
    label: str
    cme_ticker: str          # yfinance ticker for the delayed CME contract
    cfd_symbol: str          # Finnhub / TradingView style CFD symbol
    cfd_history_ticker: str | None  # yfinance ticker used to measure the basis
    cfd_poll_ticker: str | None     # yfinance ticker polled when Finnhub is silent
    bridge_proxy_ticker: str | None = None  # ETF proxy, cold-start bridge only
    tick_size: float = 0.0
    price_decimals: int = 2

    def as_public_dict(self) -> dict:
        return {
            "key": self.key,
            "label": self.label,
            "cme_ticker": self.cme_ticker,
            "cfd_symbol": self.cfd_symbol,
            "tick_size": self.tick_size,
            "price_decimals": self.price_decimals,
        }


# Order matters: it is the order rendered in the UI.
SYMBOLS: dict[str, SymbolSpec] = {
    "ES": SymbolSpec(
        key="ES",
        label="E-mini S&P 500",
        cme_ticker="ES=F",
        cfd_symbol="OANDA:SPX500_USD",
        cfd_history_ticker=os.getenv("CFD_HISTORY_ES", "^GSPC") or None,
        cfd_poll_ticker=os.getenv("CFD_POLL_ES", "^GSPC") or None,
        # Rescaled ETF, used only on a cold start (no CFD candles persisted yet).
        bridge_proxy_ticker=os.getenv("BRIDGE_PROXY_ES", "SPY") or None,
        tick_size=0.25,
        price_decimals=2,
    ),
    "NQ": SymbolSpec(
        key="NQ",
        label="E-mini Nasdaq 100",
        cme_ticker="NQ=F",
        cfd_symbol="OANDA:NAS100_USD",
        cfd_history_ticker=os.getenv("CFD_HISTORY_NQ", "^NDX") or None,
        cfd_poll_ticker=os.getenv("CFD_POLL_NQ", "^NDX") or None,
        bridge_proxy_ticker=os.getenv("BRIDGE_PROXY_NQ", "QQQ") or None,
        tick_size=0.25,
        price_decimals=2,
    ),
    "GC": SymbolSpec(
        key="GC",
        label="Gold Futures",
        cme_ticker="GC=F",
        cfd_symbol="OANDA:XAU_USD",
        # Yahoo has no free XAU spot series (XAUUSD=X returns 404 / delisted).
        # With no basis source the synthetic quote mirrors the CFD (basis 0) and
        # is flagged basis_ready=false.  Override CFD_HISTORY_GC if you have a
        # working 1m spot ticker.
        cfd_history_ticker=os.getenv("CFD_HISTORY_GC", "") or None,
        # Poll the CME contract itself as a delayed fallback: with basis 0 this
        # is exactly the delayed future, so nothing is double counted.
        cfd_poll_ticker=os.getenv("CFD_POLL_GC", "GC=F") or None,
        bridge_proxy_ticker=os.getenv("BRIDGE_PROXY_GC", "GLD") or None,
        tick_size=0.10,
        price_decimals=2,
    ),
    "CL": SymbolSpec(
        key="CL",
        label="Crude Oil (WTI)",
        cme_ticker="CL=F",
        cfd_symbol="OANDA:WTICO_USD",
        # Yahoo has no clean WTI *spot* series, so there is no free basis source
        # by default.  Set CFD_HISTORY_CL in .env to any 1m spot series you have
        # access to (e.g. OANDA:WTICO_USD via a paid provider).  Without it the
        # synthetic price simply tracks the CFD and is flagged basis_ready=false.
        cfd_history_ticker=os.getenv("CFD_HISTORY_CL", "") or None,
        cfd_poll_ticker=os.getenv("CFD_POLL_CL", "CL=F") or None,
        bridge_proxy_ticker=os.getenv("BRIDGE_PROXY_CL", "USO") or None,
        tick_size=0.01,
        price_decimals=2,
    ),
}

# timeframe key -> (pandas rule, seconds)
TIMEFRAMES: dict[str, tuple[str, int]] = {
    "1m": ("1min", 60),
    "5m": ("5min", 300),
    "15m": ("15min", 900),
    "1H": ("1h", 3600),
}

# timeframe key -> (yfinance period, yfinance interval) for the maximum free
# history Yahoo exposes for that cadence.
TF_FETCH: dict[str, tuple[str, str]] = {
    "1m": ("7d", "1m"),
    "5m": ("60d", "5m"),
    "15m": ("60d", "15m"),
    "1H": ("730d", "1h"),
}

DEFAULT_TIMEFRAME = "1m"


@dataclass(frozen=True)
class Settings:
    finnhub_api_key: str = field(default_factory=lambda: os.getenv("FINNHUB_API_KEY", "").strip())
    finnhub_ws_url: str = field(
        default_factory=lambda: os.getenv("FINNHUB_WS_URL", "wss://ws.finnhub.io").strip()
    )
    basis_refresh_seconds: int = field(default_factory=lambda: max(60, _env_int("BASIS_REFRESH_SECONDS", 900)))
    history_default_limit: int = field(default_factory=lambda: _env_int("HISTORY_DEFAULT_LIMIT", 2000))
    history_max_limit: int = field(default_factory=lambda: _env_int("HISTORY_MAX_LIMIT", 5000))
    bridge_gap_max_seconds: int = field(
        default_factory=lambda: _env_int("BRIDGE_GAP_MAX_SECONDS", 6 * 3600)
    )
    # Realtime CFD trades are folded into 1m candles by the bar store so the
    # CME delay gap can be filled without a paid CFD history feed.
    cfd_store_path: Path = field(
        default_factory=lambda: Path(
            os.getenv("CFD_STORE_PATH", str(BASE_DIR / "data" / "cfd_1m.sqlite"))
        ).expanduser()
    )
    cfd_buffer_hours: int = field(
        default_factory=lambda: max(2, _env_int("CFD_BUFFER_HOURS", 48))
    )
    cfd_buffer_bars: int = field(
        default_factory=lambda: max(60, _env_int("CFD_BUFFER_BARS", 5000))
    )
    cfd_flush_seconds: int = field(
        default_factory=lambda: max(5, _env_int("CFD_FLUSH_SECONDS", 30))
    )
    enable_yf_fallback_poll: bool = field(
        default_factory=lambda: _env_bool("ENABLE_YF_FALLBACK_POLL", True)
    )
    fallback_poll_seconds: int = field(
        default_factory=lambda: max(5, _env_int("FALLBACK_POLL_SECONDS", 15))
    )
    finnhub_quiet_seconds: int = field(default_factory=lambda: _env_int("FINNHUB_QUIET_SECONDS", 45))
    fallback_stale_seconds: int = field(
        default_factory=lambda: _env_int("FALLBACK_STALE_SECONDS", 1800)
    )
    heartbeat_seconds: int = field(default_factory=lambda: max(1, _env_int("HEARTBEAT_SECONDS", 5)))
    log_level: str = field(default_factory=lambda: os.getenv("LOG_LEVEL", "INFO").upper())
    cors_origins: tuple[str, ...] = field(
        default_factory=lambda: tuple(
            item.strip()
            for item in os.getenv(
                "CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"
            ).split(",")
            if item.strip()
        )
    )

    @property
    def finnhub_enabled(self) -> bool:
        return bool(self.finnhub_api_key)


settings = Settings()
