import type { Anchor, Drawing, SymbolKey } from "./types";

const STORAGE_ROOT = "cme-synth-drawings:v1";

function storageKey(symbol: SymbolKey): string {
  return `${STORAGE_ROOT}:${symbol}`;
}

function isAnchor(value: unknown): value is Anchor {
  if (typeof value !== "object" || value === null) return false;
  const anchor = value as Partial<Anchor>;
  return Number.isFinite(anchor.time) && Number.isFinite(anchor.price);
}

function isDrawing(value: unknown): value is Drawing {
  if (typeof value !== "object" || value === null) return false;
  const drawing = value as Partial<Drawing>;
  return (
    typeof drawing.id === "string" &&
    typeof drawing.tool === "string" &&
    Array.isArray(drawing.points) &&
    drawing.points.length > 0 &&
    drawing.points.every(isAnchor) &&
    typeof drawing.color === "string" &&
    Number.isFinite(drawing.width) &&
    Number.isFinite(drawing.opacity)
  );
}

export function loadDrawings(symbol: SymbolKey): Drawing[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(symbol));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isDrawing).map((drawing) => ({
      ...drawing,
      opacity: typeof drawing.opacity === "number" ? drawing.opacity : 1,
    }));
  } catch {
    return [];
  }
}

export function saveDrawings(symbol: SymbolKey, drawings: Drawing[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(symbol), JSON.stringify(drawings));
  } catch {
    // Quota or private mode: keep working in memory.
  }
}
