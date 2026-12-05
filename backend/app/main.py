"""FastAPI application wiring the two data pipelines and the browser feed."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from .bar_store import CfdBarStore
from .basis_engine import BasisEngine
from .config import DEFAULT_TIMEFRAME, SYMBOLS, TIMEFRAMES, settings
from .history import build_history
from .market_state import BasisSnapshot, MarketState
from .realtime import (
    Broadcaster,
    FallbackPoller,
    FinnhubStream,
    PriceEngine,
    build_status_payload,
)

logging.basicConfig(
    level=getattr(logging, settings.log_level, logging.INFO),
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
)
logger = logging.getLogger("cme_basis")


def _symbol_snapshot(state: MarketState, symbol: str) -> dict:
    spec = SYMBOLS[symbol]
    return {
        "type": "snapshot",
        "symbol": symbol,
        "tick_size": spec.tick_size,
        "price_decimals": spec.price_decimals,
        "cfd_symbol": spec.cfd_symbol,
        "cme_ticker": spec.cme_ticker,
        "basis": state.basis[symbol].as_dict() if symbol in state.basis else None,
        "tick": state.ticks[symbol].as_dict() if symbol in state.ticks else None,
        "basis_error": state.basis_errors.get(symbol),
    }


async def _heartbeat(
    state: MarketState,
    broadcaster: Broadcaster,
) -> None:
    while True:
        try:
            await asyncio.sleep(settings.heartbeat_seconds)
            if broadcaster.client_count == 0:
                continue
            await broadcaster.broadcast(build_status_payload(state, settings))
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Heartbeat failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    state = MarketState()
    broadcaster = Broadcaster()
    engine = PriceEngine(state, broadcaster)

    # Fold live CFD trades into 1m candles.  The persisted window is what
    # closes the CME delay gap and supplies the basis for GC/CL.
    store = CfdBarStore(
        settings.cfd_store_path,
        SYMBOLS,
        buffer_hours=settings.cfd_buffer_hours,
        buffer_bars=settings.cfd_buffer_bars,
        flush_seconds=settings.cfd_flush_seconds,
    )
    restored = await asyncio.to_thread(store.load)
    store.start()

    async def on_basis(snapshot: BasisSnapshot) -> None:
        await broadcaster.broadcast(
            {"type": "basis", "symbol": snapshot.symbol, "basis": snapshot.as_dict()},
            symbol=snapshot.symbol,
        )

    basis_engine = BasisEngine(
        state, settings.basis_refresh_seconds, on_basis, store=store
    )
    finnhub = FinnhubStream(settings, state, engine, broadcaster, store=store)
    fallback = FallbackPoller(settings, state, engine)

    app.state.market = state
    app.state.broadcaster = broadcaster
    app.state.basis_engine = basis_engine
    app.state.cfd_store = store

    basis_engine.start()
    finnhub.start()
    fallback.start()
    heartbeat_task = asyncio.create_task(_heartbeat(state, broadcaster), name="heartbeat")

    logger.info(
        "Started: symbols=%s | basis refresh=%ss | finnhub=%s | yf poll=%s",
        ", ".join(SYMBOLS),
        settings.basis_refresh_seconds,
        "on" if settings.finnhub_enabled else "off (missing FINNHUB_API_KEY)",
        "on" if settings.enable_yf_fallback_poll else "off",
    )
    logger.info(
        "CFD 1m store: %s restored bars (last %sh) at %s, flushing every %ss",
        restored,
        settings.cfd_buffer_hours,
        settings.cfd_store_path,
        settings.cfd_flush_seconds,
    )

    try:
        yield
    finally:
        heartbeat_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await heartbeat_task
        await fallback.stop()
        await finnhub.stop()
        await basis_engine.stop()
        await store.stop()
        logger.info("Shutdown complete")


app = FastAPI(
    title="CME Synthetic Realtime Feed",
    description=(
        "Synthesizes realtime CME futures quotes from a delayed CME basis plus a "
        "realtime CFD stream, and streams candles to TradingView Lightweight Charts."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
async def root() -> dict:
    return {
        "name": "CME Synthetic Realtime Feed",
        "docs": "/docs",
        "health": "/health",
        "symbols": [spec.as_public_dict() for spec in SYMBOLS.values()],
        "timeframes": list(TIMEFRAMES.keys()),
    }


@app.get("/health")
async def health() -> dict:
    state: MarketState = app.state.market
    return {
        "status": "ok",
        "server_time": int(time.time()),
        "uptime_seconds": state.snapshot()["uptime_seconds"],
        "feed_connected": state.feed.connected,
        "symbols_with_basis": sorted(state.basis.keys()),
        "clients": app.state.broadcaster.client_count,
        "cfd_store": app.state.cfd_store.stats(),
    }


@app.get("/api/symbols")
async def list_symbols() -> dict:
    return {
        "symbols": [spec.as_public_dict() for spec in SYMBOLS.values()],
        "timeframes": list(TIMEFRAMES.keys()),
        "default_timeframe": DEFAULT_TIMEFRAME,
        "basis_refresh_seconds": settings.basis_refresh_seconds,
        "finnhub_configured": settings.finnhub_enabled,
    }


@app.get("/api/state")
async def market_state() -> dict:
    state: MarketState = app.state.market
    payload = state.snapshot()
    payload["finnhub_configured"] = settings.finnhub_enabled
    payload["clients"] = app.state.broadcaster.client_count
    return payload


@app.get("/api/basis/{symbol}")
async def symbol_basis(symbol: str) -> dict:
    key = symbol.upper()
    if key not in SYMBOLS:
        return {"error": f"Unknown symbol '{symbol}'", "symbols": list(SYMBOLS)}
    state: MarketState = app.state.market
    snapshot = await app.state.basis_engine.ensure_basis(key)
    return {
        "symbol": key,
        "basis": snapshot.as_dict() if snapshot else None,
        "tick": state.ticks[key].as_dict() if key in state.ticks else None,
        "error": state.basis_errors.get(key),
    }


@app.get("/api/history")
async def history(
    symbol: str = Query("ES", description="ES | NQ | GC | CL"),
    timeframe: str = Query(DEFAULT_TIMEFRAME, description="1m | 5m | 15m | 1H"),
    limit: int = Query(settings.history_default_limit, ge=20, le=settings.history_max_limit),
    bridge: bool = Query(True, description="Append CFD-projected candles up to now"),
) -> dict:
    key = symbol.upper()
    if key not in SYMBOLS:
        return {"error": f"Unknown symbol '{symbol}'", "symbols": list(SYMBOLS), "bars": []}
    if timeframe not in TIMEFRAMES:
        return {"error": f"Unknown timeframe '{timeframe}'", "timeframes": list(TIMEFRAMES), "bars": []}

    basis_snapshot = None
    if bridge:
        try:
            basis_snapshot = await app.state.basis_engine.ensure_basis(key)
        except Exception as exc:  # noqa: BLE001 - still serve delayed candles
            logger.warning("Basis unavailable before history for %s: %s", key, exc)

    try:
        return await build_history(
            SYMBOLS[key],
            timeframe,
            limit,
            basis_snapshot,
            bridge=bridge,
            store=app.state.cfd_store,
        )
    except Exception as exc:  # noqa: BLE001 - return JSON, never a bare 500
        logger.warning("History build failed for %s %s: %s", key, timeframe, exc)
        return {
            "error": f"History build failed: {exc}",
            "symbol": key,
            "timeframe": timeframe,
            "bars": [],
            "tick_size": SYMBOLS[key].tick_size,
            "price_decimals": SYMBOLS[key].price_decimals,
        }


@app.websocket("/ws/price")
async def price_feed(websocket: WebSocket) -> None:
    state: MarketState = app.state.market
    broadcaster: Broadcaster = app.state.broadcaster

    await websocket.accept()
    await broadcaster.connect(websocket)
    logger.info("Browser connected (%s clients)", broadcaster.client_count)

    try:
        await broadcaster.send(
            websocket,
            {
                "type": "hello",
                "symbols": [spec.as_public_dict() for spec in SYMBOLS.values()],
                "timeframes": list(TIMEFRAMES.keys()),
                "server_time": build_status_payload(state, settings)["server_time"],
                "finnhub_configured": settings.finnhub_enabled,
                "feed": state.feed.as_dict(),
            },
        )

        while True:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                continue

            action = str(message.get("action", "")).lower()
            symbol = str(message.get("symbol", "")).upper()

            if action == "subscribe" and symbol in SYMBOLS:
                broadcaster.subscribe(websocket, symbol)
                await broadcaster.send(websocket, _symbol_snapshot(state, symbol))
            elif action == "unsubscribe" and symbol in SYMBOLS:
                broadcaster.unsubscribe(websocket, symbol)
            elif action == "ping":
                await broadcaster.send(websocket, {"type": "pong"})
    except WebSocketDisconnect:
        logger.info("Browser disconnected")
    except Exception:  # noqa: BLE001 - a broken client must not break the server
        logger.exception("Websocket error")
    finally:
        broadcaster.disconnect(websocket)
