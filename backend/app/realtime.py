"""Pipeline 2 - Price Synthesizer.

A single Finnhub websocket gives us realtime CFD trades.  For every trade we

    Synthetic_CME_Price = CFD_Price + Basis

then snap it to the CME tick grid and broadcast it to the browser.  If Finnhub
is unavailable (free tier does not always stream OANDA CFD symbols), an optional
yfinance poller keeps a slow but usable quote flowing so the UI never freezes.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import time
from typing import Any

from fastapi import WebSocket

try:  # websockets >= 13
    from websockets.asyncio.client import connect as ws_connect
except ImportError:  # pragma: no cover - older websockets
    from websockets.client import connect as ws_connect  # type: ignore

from .bar_store import CfdBarStore
from .config import SYMBOLS, Settings, SymbolSpec
from .market_state import MarketState, TickSnapshot
from .yf_client import fetch_intraday

logger = logging.getLogger(__name__)


def decimals_for_tick(tick_size: float) -> int:
    if tick_size <= 0:
        return 2
    return max(0, int(math.ceil(-math.log10(tick_size) - 1e-9)))


def round_to_tick(price: float, tick_size: float) -> float:
    if tick_size <= 0 or not math.isfinite(price):
        return price
    ticks = round(price / tick_size)
    return round(ticks * tick_size, decimals_for_tick(tick_size) + 2)


class Broadcaster:
    """Minimal per-symbol fan-out to browser websockets."""

    def __init__(self) -> None:
        self._clients: dict[WebSocket, set[str]] = {}

    @property
    def client_count(self) -> int:
        return len(self._clients)

    async def connect(self, websocket: WebSocket) -> None:
        self._clients[websocket] = set()

    def disconnect(self, websocket: WebSocket) -> None:
        self._clients.pop(websocket, None)

    def subscribe(self, websocket: WebSocket, symbol: str) -> None:
        if symbol in SYMBOLS and websocket in self._clients:
            self._clients[websocket].add(symbol)

    def unsubscribe(self, websocket: WebSocket, symbol: str) -> None:
        if websocket in self._clients:
            self._clients[websocket].discard(symbol)

    async def send(self, websocket: WebSocket, payload: dict) -> None:
        try:
            await websocket.send_text(json.dumps(payload, default=str))
        except Exception:  # noqa: BLE001 - client vanished mid-send
            self.disconnect(websocket)

    async def broadcast(self, payload: dict, symbol: str | None = None) -> None:
        message = json.dumps(payload, default=str)
        dead: list[WebSocket] = []
        for websocket, subscriptions in list(self._clients.items()):
            if symbol is not None and symbol not in subscriptions:
                continue
            try:
                await websocket.send_text(message)
            except Exception:  # noqa: BLE001
                dead.append(websocket)
        for websocket in dead:
            self.disconnect(websocket)


class PriceEngine:
    """Turns CFD trades into tick-rounded synthetic CME prices."""

    def __init__(self, state: MarketState, broadcaster: Broadcaster) -> None:
        self.state = state
        self.broadcaster = broadcaster
        self._pending: dict[str, tuple[float, int]] = {}

    async def on_cfd_price(
        self,
        symbol: str,
        cfd_price: float,
        timestamp: float,
        source: str,
    ) -> None:
        spec = SYMBOLS.get(symbol)
        if spec is None or not math.isfinite(cfd_price) or cfd_price <= 0:
            return

        basis_snapshot = self.state.basis.get(symbol)
        basis = basis_snapshot.basis if basis_snapshot else 0.0
        synthetic = round_to_tick(cfd_price + basis, spec.tick_size)

        if not math.isfinite(synthetic) or synthetic <= 0:
            return

        bar_time = int(timestamp)
        # Drop repeated prices inside the same second: tick rounding otherwise
        # produces a lot of identical frames on low-volatility symbols.
        previous = self._pending.get(symbol)
        if previous and previous[0] == synthetic and bar_time - previous[1] < 2:
            return
        self._pending[symbol] = (synthetic, bar_time)

        tick = TickSnapshot(
            symbol=symbol,
            price=synthetic,
            cfd_price=round(cfd_price, spec.price_decimals + 2),
            basis=round(basis, 6),
            tick_size=spec.tick_size,
            bar_time=bar_time,
            received_at=time.time(),
            source=source,
            basis_ready=basis_snapshot is not None,
        )
        self.state.set_tick(tick)

        await self.broadcaster.broadcast(
            {
                "type": "tick",
                **tick.as_dict(),
            },
            symbol=symbol,
        )


class FinnhubStream:
    def __init__(
        self,
        settings: Settings,
        state: MarketState,
        engine: PriceEngine,
        broadcaster: Broadcaster,
        store: CfdBarStore | None = None,
    ) -> None:
        self.settings = settings
        self.state = state
        self.engine = engine
        self.broadcaster = broadcaster
        self.store = store
        self._stop = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._cfd_to_symbol = {spec.cfd_symbol: spec.key for spec in SYMBOLS.values()}
        self._symbols = list(self._cfd_to_symbol.keys())

    # --------------------------------------------------------------- lifecycle
    def start(self) -> None:
        if not self.settings.finnhub_enabled:
            self.state.feed.last_error = "FINNHUB_API_KEY is not set"
            logger.warning("Finnhub stream disabled: FINNHUB_API_KEY missing")
            return
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._run(), name="finnhub-stream")

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None
        self.state.feed.connected = False

    # -------------------------------------------------------------------- loop
    async def _run(self) -> None:
        delay = 2.0
        while not self._stop.is_set():
            connected_at = time.time()
            try:
                await self._connect_once()
                if self._stop.is_set():
                    break
                # A long-lived session that ends cleanly should reconnect quickly;
                # do not carry over any backoff from an earlier failure.
                delay = 2.0
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - never let the task die
                self.state.feed.connected = False
                self.state.feed.last_error = f"{type(exc).__name__}: {exc}"
                logger.warning("Finnhub socket error: %s", exc)
                # Back off only for connections that fail immediately (bad token,
                # network, rate limit).  Routine drops after a healthy session
                # reconnect with a short delay so the UI does not stay amber.
                if time.time() - connected_at < 15:
                    delay = min(max(delay * 2, 2.0), 30.0)
                else:
                    delay = 2.0

            if self._stop.is_set():
                break
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=delay)
            except asyncio.TimeoutError:
                pass

    async def _connect_once(self) -> None:
        url = f"{self.settings.finnhub_ws_url}?token={self.settings.finnhub_api_key}"
        self.state.feed.connect_attempts += 1
        logger.info("Connecting to Finnhub websocket (attempt %s)", self.state.feed.connect_attempts)

        async with ws_connect(url, ping_interval=None, ping_timeout=None, open_timeout=15) as websocket:
            self.state.feed.connected = True
            self.state.feed.last_error = ""
            logger.info("Finnhub connected, subscribing %s", ", ".join(self._symbols))
            for symbol in self._symbols:
                await websocket.send(json.dumps({"type": "subscribe", "symbol": symbol}))
            await self.broadcaster.broadcast(
                {"type": "status", "finnhub_connected": True, "reason": "connected"}
            )

            async for raw in websocket:
                if self._stop.is_set():
                    break
                try:
                    await self._handle_message(raw)
                except Exception:  # noqa: BLE001 - one bad frame must not kill the feed
                    logger.exception("Failed to handle Finnhub frame")

        logger.info("Finnhub socket closed by server")
        return

    async def _handle_message(self, raw: str | bytes) -> None:
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="ignore")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            return

        message_type = payload.get("type")
        if message_type == "trade":
            self.state.feed.last_message_at = time.time()
            trades = payload.get("data") or []
            for trade in trades:
                symbol = self._cfd_to_symbol.get(str(trade.get("s", "")))
                price = trade.get("p")
                if symbol is None or not isinstance(price, (int, float)):
                    continue
                ts = trade.get("t")
                seconds = float(ts) / 1000.0 if isinstance(ts, (int, float)) else time.time()
                # Raw CFD trades feed the 1m candle store; the synthetic price is
                # a separate concern.  Only Finnhub trades may land here.
                if self.store is not None:
                    self.store.ingest(symbol, float(price), seconds)
                await self.engine.on_cfd_price(symbol, float(price), seconds, "finnhub")
        elif message_type == "ping":
            return
        elif message_type == "error":
            self.state.feed.last_error = str(payload.get("msg") or payload)
            logger.warning("Finnhub error frame: %s", self.state.feed.last_error)


class FallbackPoller:
    """Keep quotes flowing from yfinance when Finnhub is silent or unconfigured.

    Yahoo's CFD proxy is the same series used by the basis engine, so the
    synthetic price stays internally consistent (only latency suffers).
    """

    def __init__(
        self,
        settings: Settings,
        state: MarketState,
        engine: PriceEngine,
    ) -> None:
        self.settings = settings
        self.state = state
        self.engine = engine
        self._stop = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._last_poll: dict[str, float] = {}

    def start(self) -> None:
        if not self.settings.enable_yf_fallback_poll:
            logger.info("yfinance fallback poller disabled by configuration")
            return
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._run(), name="yf-fallback-poller")

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None

    def _feed_is_fresh(self, symbol: str) -> bool:
        if not self.state.feed.connected:
            return False
        tick = self.state.ticks.get(symbol)
        if tick is None:
            return False
        return time.time() - tick.received_at < self.settings.finnhub_quiet_seconds

    async def _run(self) -> None:
        await asyncio.sleep(3)
        while not self._stop.is_set():
            for spec in SYMBOLS.values():
                if spec.cfd_poll_ticker is None or self._feed_is_fresh(spec.key):
                    continue
                try:
                    await self._poll_symbol(spec)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    logger.debug("Fallback poll failed for %s: %s", spec.key, exc)
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=self.settings.fallback_poll_seconds)
            except asyncio.TimeoutError:
                pass

    async def _poll_symbol(self, spec: SymbolSpec) -> None:
        frame = await asyncio.wait_for(
            asyncio.to_thread(fetch_intraday, spec.cfd_poll_ticker, "2d"), timeout=30
        )
        if frame.empty:
            return
        last = frame.iloc[-1]
        price = float(last["Close"])
        if not math.isfinite(price) or price <= 0:
            return

        # Stamp the tick with the *bar* time, never with now(): a closed market
        # must not paint a flat line into the future.  Bars older than the
        # staleness window are ignored entirely.
        bar_time = float(frame.index[-1].timestamp())
        if time.time() - bar_time > self.settings.fallback_stale_seconds:
            return

        self._last_poll[spec.key] = time.time()
        self.state.feed.fallback_last_poll_at = time.time()
        await self.engine.on_cfd_price(spec.key, price, bar_time, "yfinance-poll")


def build_status_payload(state: MarketState, settings: Settings, extra: dict[str, Any] | None = None) -> dict:
    payload: dict[str, Any] = {
        "type": "status",
        "server_time": int(time.time()),
        "finnhub_configured": settings.finnhub_enabled,
        "feed": state.feed.as_dict(),
        "basis": {key: snapshot.as_dict() for key, snapshot in state.basis.items()},
        "basis_errors": state.basis_errors,
    }
    if extra:
        payload.update(extra)
    return payload
