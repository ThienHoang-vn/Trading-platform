export type LineStyleKey = "solid" | "dashed" | "dotted";
export type CrosshairStyleKey = "solid" | "dashed" | "dotted";
export type TimezoneKey = "exchange" | "local" | "utc";

export interface ChartSettings {
  upColor: string;
  downColor: string;
  upBorderColor: string;
  downBorderColor: string;
  wickUpColor: string;
  wickDownColor: string;
  priceLineVisible: boolean;
  priceLineStyle: LineStyleKey;
  syntheticOpacity: number;
  syntheticLabel: boolean;
  vertLines: boolean;
  horzLines: boolean;
  gridColor: string;
  gridOpacity: number;
  crosshairStyle: CrosshairStyleKey;
  autoScale: boolean;
  countdown: boolean;
  timezone: TimezoneKey;
}

export const DEFAULT_CHART_SETTINGS: ChartSettings = {
  upColor: "#16c784",
  downColor: "#ea3943",
  upBorderColor: "#16c784",
  downBorderColor: "#ea3943",
  wickUpColor: "#21e19a",
  wickDownColor: "#ff5c66",
  priceLineVisible: true,
  priceLineStyle: "dotted",
  syntheticOpacity: 1,
  syntheticLabel: true,
  vertLines: true,
  horzLines: true,
  gridColor: "#1a2432",
  gridOpacity: 0.6,
  crosshairStyle: "dashed",
  autoScale: true,
  countdown: false,
  timezone: "utc",
};

const STORAGE_KEY = "cme-synth-chart-settings:v1";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function loadChartSettings(): ChartSettings {
  if (typeof window === "undefined") return { ...DEFAULT_CHART_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHART_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ChartSettings>;
    return {
      ...DEFAULT_CHART_SETTINGS,
      ...parsed,
      syntheticOpacity: clamp(Number(parsed.syntheticOpacity ?? DEFAULT_CHART_SETTINGS.syntheticOpacity), 0.1, 1),
      gridOpacity: clamp(Number(parsed.gridOpacity ?? DEFAULT_CHART_SETTINGS.gridOpacity), 0, 1),
    };
  } catch {
    return { ...DEFAULT_CHART_SETTINGS };
  }
}

export function saveChartSettings(settings: ChartSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore quota/private-mode errors; settings still apply in memory.
  }
}

export function resetChartSettings(): ChartSettings {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return { ...DEFAULT_CHART_SETTINGS };
}

export function timezoneName(key: TimezoneKey): string {
  if (key === "exchange") return "America/New_York";
  if (key === "local") return "Asia/Ho_Chi_Minh";
  return "UTC";
}

export function lineStyleToLwc(style: LineStyleKey): number {
  // Lightweight Charts LineStyle enum: Solid=0, Dashed=1, Dotted=2.
  if (style === "solid") return 0;
  if (style === "dashed") return 1;
  return 2;
}

export function formatTimeInZone(unixSeconds: number | null | undefined, key: TimezoneKey): string {
  if (!unixSeconds) return "—";
  try {
    return new Date(unixSeconds * 1000).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: timezoneName(key),
    });
  } catch {
    return new Date(unixSeconds * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  let r = 0;
  let g = 0;
  let b = 0;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  }
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
