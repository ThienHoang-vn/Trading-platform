"use client";

import { useEffect, useReducer, useRef } from "react";

import { WS_URL } from "./constants";
import type {
  BasisMeta,
  ConnectionStatus,
  ServerMessage,
  StatusMessage,
  SymbolKey,
  TickMessage,
} from "./types";

interface FeedSnapshot {
  status: ConnectionStatus;
  tick: TickMessage | null;
  basis: BasisMeta | null;
  basisError: string | null;
  feed: StatusMessage["feed"] | null;
  finnhubConfigured: boolean;
  lastMessageAt: number | null;
}

type Action =
  | { type: "connecting" }
  | { type: "open" }
  | { type: "closed" }
  | { type: "error" }
  | { type: "reset" }
  | { type: "message"; message: ServerMessage; symbol: SymbolKey };

const initialState: FeedSnapshot = {
  status: "connecting",
  tick: null,
  basis: null,
  basisError: null,
  feed: null,
  finnhubConfigured: false,
  lastMessageAt: null,
};

function reducer(state: FeedSnapshot, action: Action): FeedSnapshot {
  switch (action.type) {
    case "connecting":
      return { ...state, status: state.status === "open" ? "open" : "connecting" };
    case "open":
      return { ...state, status: "open" };
    case "closed":
      return { ...state, status: "closed" };
    case "error":
      return { ...state, status: "error" };
    case "reset":
      return { ...initialState };
    case "message": {
      const message = action.message;
      const symbol = action.symbol;
      const now = Date.now();
      switch (message.type) {
        case "tick":
          if (message.symbol !== symbol) return state;
          return { ...state, tick: message, lastMessageAt: now };
        case "snapshot":
          if (message.symbol !== symbol) return state;
          return {
            ...state,
            basis: message.basis ?? state.basis,
            basisError: message.basis_error ?? state.basisError,
            tick: message.tick ?? state.tick,
            lastMessageAt: now,
          };
        case "basis": {
          if (message.symbol !== symbol) return state;
          if (state.basis && state.basis.updated_at > message.basis.updated_at) return state;
          return { ...state, basis: message.basis, basisError: null, lastMessageAt: now };
        }
        case "status": {
          const nextBasis = message.basis?.[symbol];
          return {
            ...state,
            status: message.finnhub_connected ? "open" : state.status,
            feed: message.feed ?? state.feed,
            finnhubConfigured: message.finnhub_configured ?? state.finnhubConfigured,
            basis: nextBasis && (!state.basis || nextBasis.updated_at >= state.basis.updated_at) ? nextBasis : state.basis,
            basisError: message.basis_errors?.[symbol] ?? state.basisError,
            lastMessageAt: now,
          };
        }
        case "hello":
          return {
            ...state,
            finnhubConfigured: message.finnhub_configured ?? state.finnhubConfigured,
            feed: message.feed ?? state.feed,
            lastMessageAt: now,
          };
        default:
          return state;
      }
    }
    default:
      return state;
  }
}

export interface PriceFeed extends FeedSnapshot {
  connected: boolean;
}

/**
 * One websocket per browser tab. Reconnects with linear backoff, resubscribes on
 * every (re)connect and on symbol switches, and keeps the feed state per symbol.
 */
export function usePriceFeed(symbol: SymbolKey): PriceFeed {
  const [state, dispatch] = useReducer(reducer, initialState);
  const symbolRef = useRef<SymbolKey>(symbol);
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let attempts = 0;
    let cancelled = false;
    let retryTimer: number | null = null;
    let pingTimer: number | null = null;

    const clearTimers = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const subscribe = () => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ action: "subscribe", symbol: symbolRef.current }));
      }
    };

    const scheduleRetry = () => {
      if (cancelled) return;
      attempts += 1;
      const delay = Math.min(1000 * attempts, 8000);
      retryTimer = window.setTimeout(connect, delay);
    };

    const connect = () => {
      if (cancelled) return;
      dispatch({ type: "connecting" });

      try {
        socket = new WebSocket(WS_URL);
        socketRef.current = socket;
      } catch {
        dispatch({ type: "error" });
        scheduleRetry();
        return;
      }

      socket.onopen = () => {
        if (cancelled) {
          socket?.close();
          return;
        }
        attempts = 0;
        dispatch({ type: "open" });
        subscribe();
        pingTimer = window.setInterval(() => {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ action: "ping" }));
          }
        }, 20000);
      };

      socket.onmessage = (event: MessageEvent<string>) => {
        if (cancelled) return;
        try {
          const message = JSON.parse(event.data) as ServerMessage;
          if (message.type === "pong") return;
          dispatch({ type: "message", message, symbol: symbolRef.current });
        } catch {
          // Ignore malformed frames.
        }
      };

      socket.onerror = () => {
        if (cancelled) return;
        dispatch({ type: "error" });
      };

      socket.onclose = () => {
        if (cancelled) return;
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        dispatch({ type: "closed" });
        scheduleRetry();
      };
    };

    connect();

    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (!socket || socket.readyState === WebSocket.CLOSED) {
        attempts = 0;
        connect();
      } else if (socket.readyState === WebSocket.OPEN) {
        subscribe();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimers();
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
      }
      socket = null;
      socketRef.current = null;
    };
  }, []);

  // Symbol switch: reset per-symbol state, unsubscribe the previous symbol and
  // subscribe the new one so the server fans out only what we render.
  useEffect(() => {
    const previous = symbolRef.current;
    if (previous !== symbol) {
      symbolRef.current = symbol;
      dispatch({ type: "reset" });
      const socket = socketRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ action: "unsubscribe", symbol: previous }));
        socket.send(JSON.stringify({ action: "subscribe", symbol }));
      }
    }
  }, [symbol]);

  return { ...state, connected: state.status === "open" };
}
