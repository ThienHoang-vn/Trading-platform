import { formatPrice } from "./format";
import type { Anchor, Drawing, DrawingTool } from "./types";

export interface Projection {
  xOfTime(time: number): number | null;
  yOfPrice(price: number): number | null;
  priceAtY(y: number): number | null;
  timeAtX(x: number): number | null;
}

export interface Viewport {
  width: number;
  height: number;
  /** Chart width minus the right price scale, so overlays stop before the axis. */
  plotRight: number;
  decimals: number;
}

export interface DrawOptions {
  selectedId: string | null;
  hoverId: string | null;
  preview: boolean;
}

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const ACCENT = "#e2e8f0";

export function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `d_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function createDrawing(
  tool: DrawingTool,
  points: Anchor[],
  style: { color: string; width: number; opacity: number }
): Drawing {
  return {
    id: makeId(),
    tool,
    points,
    color: style.color,
    width: style.width,
    opacity: style.opacity,
    riskRatio: tool === "position" ? 2 : undefined,
  };
}

export function positionGeometry(entry: number, target: number, riskRatio?: number) {
  const direction = target >= entry ? 1 : -1;
  const reward = Math.abs(target - entry);
  const rr = riskRatio && riskRatio > 0 ? riskRatio : 1;
  const risk = reward / rr;
  return {
    direction,
    entry,
    target,
    stop: entry - direction * risk,
    reward,
    risk,
    rr,
  };
}

export interface MeasureResult {
  ticks: number;
  points: number;
  percent: number;
}

export function measureBetween(a: Anchor, b: Anchor, tickSize: number): MeasureResult {
  const points = b.price - a.price;
  const ticks = tickSize > 0 ? points / tickSize : 0;
  const percent = a.price !== 0 ? (points / a.price) * 100 : 0;
  return { ticks, points, percent };
}

/* -------------------------------------------------------------------------- */
/*                                    utils                                   */
/* -------------------------------------------------------------------------- */

function withAlpha(color: string, alpha: number): string {
  if (!color) return `rgba(226, 232, 240, ${alpha})`;
  if (color.startsWith("rgba") || color.startsWith("rgb")) return color;
  const hex = color.replace("#", "");
  const normalized =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  if (normalized.length !== 6) return `rgba(226, 232, 240, ${alpha})`;
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function setLine(ctx: CanvasRenderingContext2D, color: string, width: number, dash?: number[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ?? []);
}

function line(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width: number,
  dash?: number[]
) {
  setLine(ctx, color, width, dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function rect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string | null,
  stroke: string | null,
  width = 1,
  dash?: number[]
) {
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
  }
  if (stroke) {
    setLine(ctx, stroke, width, dash);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  }
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#0b1017";
  ctx.stroke();
}

function pill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  align: "left" | "right" = "right",
  background = "rgba(9, 14, 21, 0.92)"
) {
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  const width = ctx.measureText(text).width + 10;
  const height = 17;
  const left = align === "right" ? x - width : x;
  const top = y - height / 2;
  ctx.fillStyle = background;
  ctx.fillRect(left, top, width, height);
  ctx.strokeStyle = withAlpha(color, 0.45);
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, top + 0.5, width - 1, height - 1);
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, left + 5, top + height / 2 + 0.5);
}

function handles(ctx: CanvasRenderingContext2D, points: Array<{ x: number; y: number }>) {
  for (const point of points) {
    ctx.fillStyle = "#0b1017";
    ctx.fillRect(point.x - 4, point.y - 4, 8, 8);
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(point.x - 4, point.y - 4, 8, 8);
  }
}

/* -------------------------------------------------------------------------- */
/*                                  rendering                                 */
/* -------------------------------------------------------------------------- */

export function drawDrawing(
  ctx: CanvasRenderingContext2D,
  proj: Projection,
  drawing: Drawing,
  viewport: Viewport,
  options: DrawOptions
): void {
  const points = drawing.points;
  if (points.length === 0) return;

  const selected = options.selectedId === drawing.id;
  const hovered = options.hoverId === drawing.id;
  const width = drawing.width + (selected ? 0.5 : 0);
  const color = drawing.color || ACCENT;
  const alpha = drawing.opacity;

  ctx.save();
  ctx.globalAlpha = 1;

  if (drawing.tool === "hline") {
    const y = proj.yOfPrice(points[0].price);
    if (y === null) {
      ctx.restore();
      return;
    }
    const extended = options.preview ? [5, 4] : selected || hovered ? [] : undefined;
    line(ctx, 0, y, viewport.plotRight, y, color, width, extended);
    pill(ctx, `${formatPrice(points[0].price, viewport.decimals)}`, viewport.plotRight - 4, y, color);
  }

  if (drawing.tool === "trendline") {
    if (points.length < 2) {
      ctx.restore();
      return;
    }
    const x1 = proj.xOfTime(points[0].time);
    const y1 = proj.yOfPrice(points[0].price);
    const x2 = proj.xOfTime(points[1].time);
    const y2 = proj.yOfPrice(points[1].price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) {
      ctx.restore();
      return;
    }
    line(ctx, x1, y1, x2, y2, color, width, options.preview ? [5, 4] : undefined);
    if (!options.preview) {
      dot(ctx, x1, y1, color);
      dot(ctx, x2, y2, color);
    }
    if (selected) handles(ctx, [{ x: x1, y: y1 }, { x: x2, y: y2 }]);
  }

  if (drawing.tool === "rect") {
    if (points.length < 2) {
      ctx.restore();
      return;
    }
    const x1 = proj.xOfTime(points[0].time);
    const y1 = proj.yOfPrice(points[0].price);
    const x2 = proj.xOfTime(points[1].time);
    const y2 = proj.yOfPrice(points[1].price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) {
      ctx.restore();
      return;
    }
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);
    rect(
      ctx,
      left,
      top,
      w,
      h,
      withAlpha(color, Math.max(0.04, alpha)),
      withAlpha(color, selected ? 1 : 0.75),
      width,
      options.preview ? [5, 4] : undefined
    );
    if (selected) handles(ctx, [{ x: x1, y: y1 }, { x: x2, y: y2 }]);
  }

  if (drawing.tool === "fib") {
    if (points.length < 2) {
      ctx.restore();
      return;
    }
    const x1 = proj.xOfTime(points[0].time);
    const x2 = proj.xOfTime(points[1].time);
    if (x1 === null || x2 === null) {
      ctx.restore();
      return;
    }
    const left = Math.max(0, Math.min(x1, x2));
    const right = viewport.plotRight;
    const start = points[0].price;
    const end = points[1].price;

    for (const level of FIB_LEVELS) {
      const price = start + (end - start) * level;
      const y = proj.yOfPrice(price);
      if (y === null) continue;
      const emphasis = level === 0.5 || level === 0.618;
      line(
        ctx,
        left,
        y,
        right,
        y,
        withAlpha(color, emphasis ? 0.95 : 0.6),
        emphasis ? Math.max(1.5, width) : width,
        emphasis ? undefined : [4, 4]
      );
      pill(
        ctx,
        `${level.toFixed(3)}  ${formatPrice(price, viewport.decimals)}`,
        right - 4,
        y,
        withAlpha(color, emphasis ? 1 : 0.85)
      );
    }

    if (x1 !== x2) {
      const y1 = proj.yOfPrice(start);
      const y2 = proj.yOfPrice(end);
      if (y1 !== null && y2 !== null) {
        line(ctx, x1, y1, x2, y2, withAlpha(color, 0.35), 1, [2, 4]);
        if (!options.preview) {
          dot(ctx, x1, y1, color);
          dot(ctx, x2, y2, color);
        }
        if (selected) handles(ctx, [{ x: x1, y: y1 }, { x: x2, y: y2 }]);
      }
    }
  }

  if (drawing.tool === "position") {
    if (points.length < 2) {
      ctx.restore();
      return;
    }
    const x1 = proj.xOfTime(points[0].time);
    const x2 = proj.xOfTime(points[1].time);
    const entryY = proj.yOfPrice(points[0].price);
    const targetY = proj.yOfPrice(points[1].price);
    if (x1 === null || x2 === null || entryY === null || targetY === null) {
      ctx.restore();
      return;
    }
    const geometry = positionGeometry(points[0].price, points[1].price, drawing.riskRatio);
    const stopY = proj.yOfPrice(geometry.stop);
    if (stopY === null) {
      ctx.restore();
      return;
    }
    const left = Math.max(0, Math.min(x1, x2));
    const right = viewport.plotRight;
    const zoneAlpha = Math.max(0.08, Math.min(0.35, alpha));

    // Reward zone (green) between entry and take profit.
    rect(
      ctx,
      left,
      Math.min(entryY, targetY),
      right - left,
      Math.abs(targetY - entryY),
      `rgba(22, 199, 132, ${zoneAlpha})`,
      `rgba(22, 199, 132, ${selected ? 1 : 0.7})`,
      1,
      options.preview ? [5, 4] : undefined
    );

    // Risk zone (red) between entry and stop loss.
    rect(
      ctx,
      left,
      Math.min(entryY, stopY),
      right - left,
      Math.abs(stopY - entryY),
      `rgba(234, 57, 67, ${zoneAlpha})`,
      `rgba(234, 57, 67, ${selected ? 1 : 0.7})`,
      1,
      options.preview ? [5, 4] : undefined
    );

    line(ctx, left, entryY, right, entryY, ACCENT, Math.max(1, width));

    const rewardTicks = geometry.reward;
    pill(ctx, `TP ${formatPrice(points[1].price, viewport.decimals)}`, right - 4, targetY, "#34d399");
    pill(ctx, `SL ${formatPrice(geometry.stop, viewport.decimals)}`, right - 4, stopY, "#f87171");
    pill(ctx, `ENTRY ${formatPrice(points[0].price, viewport.decimals)}`, right - 4, entryY, ACCENT);

    const rrText = `R:R 1:${geometry.rr.toFixed(2).replace(/\.00$/, "")}  ·  +${rewardTicks.toFixed(
      viewport.decimals
    )} / -${geometry.risk.toFixed(viewport.decimals)}`;
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const labelWidth = ctx.measureText(rrText).width + 12;
    const labelX = Math.min(right - labelWidth - 8, left + 8);
    const labelY = geometry.direction > 0 ? Math.min(entryY, targetY) - 10 : Math.max(entryY, targetY) + 10;
    ctx.fillStyle = "rgba(9, 14, 21, 0.94)";
    ctx.fillRect(labelX, labelY - 9, labelWidth, 18);
    ctx.strokeStyle = withAlpha(color, 0.5);
    ctx.lineWidth = 1;
    ctx.strokeRect(labelX + 0.5, labelY - 8.5, labelWidth - 1, 17);
    ctx.fillStyle = withAlpha(color, 1);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(rrText, labelX + 6, labelY + 0.5);

    if (selected) handles(ctx, [{ x: x1, y: entryY }, { x: x2, y: targetY }]);
  }

  ctx.restore();
}

export function drawMeasure(
  ctx: CanvasRenderingContext2D,
  proj: Projection,
  viewport: Viewport,
  a: Anchor,
  b: Anchor,
  tickSize: number
): void {
  const x1 = proj.xOfTime(a.time);
  const y1 = proj.yOfPrice(a.price);
  const x2 = proj.xOfTime(b.time);
  const y2 = proj.yOfPrice(b.price);
  if (x1 === null || y1 === null || x2 === null || y2 === null) return;

  const info = measureBetween(a, b, tickSize);
  const up = info.points >= 0;
  const color = up ? "#34d399" : "#f87171";

  rect(
    ctx,
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.abs(x2 - x1),
    Math.abs(y2 - y1),
    withAlpha(color, 0.12),
    withAlpha(color, 0.9),
    1,
    [4, 3]
  );
  line(ctx, x1, y1, x2, y2, withAlpha(color, 0.9), 1, [4, 3]);
  dot(ctx, x1, y1, color);
  dot(ctx, x2, y2, color);

  const ticksText = `${info.ticks >= 0 ? "+" : ""}${info.ticks.toFixed(1)} ticks`;
  const percentText = `${info.percent >= 0 ? "+" : ""}${info.percent.toFixed(2)}%`;
  const pointsText = `${info.points >= 0 ? "+" : ""}${info.points.toFixed(viewport.decimals)} pts`;

  const text = `${ticksText}   ${pointsText}   ${percentText}`;
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  const width = ctx.measureText(text).width + 14;
  let left = x2 + 12;
  if (left + width > viewport.plotRight) left = x2 - width - 12;
  left = Math.max(4, left);
  const top = Math.max(4, Math.min(viewport.height - 26, y2 - 30));

  ctx.fillStyle = "rgba(9, 14, 21, 0.95)";
  ctx.fillRect(left, top, width, 22);
  ctx.strokeStyle = withAlpha(color, 0.6);
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, top + 0.5, width - 1, 21);
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, left + 7, top + 11.5);
}

/* -------------------------------------------------------------------------- */
/*                                  hit tests                                 */
/* -------------------------------------------------------------------------- */

function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export interface HitResult {
  id: string;
  handle: number | null;
}

export function drawingScreenPoints(
  proj: Projection,
  drawing: Drawing
): Array<{ x: number; y: number }> {
  return drawing.points
    .map((point) => {
      const x = proj.xOfTime(point.time);
      const y = proj.yOfPrice(point.price);
      return x === null || y === null ? null : { x, y };
    })
    .filter((point): point is { x: number; y: number } => point !== null);
}

export function hitTestDrawings(
  mouse: { x: number; y: number },
  proj: Projection,
  viewport: Viewport,
  drawings: Drawing[],
  selectedId: string | null
): HitResult | null {
  const tolerance = 7;

  // 1) Handles of the selected drawing win over everything else.
  if (selectedId) {
    const selected = drawings.find((drawing) => drawing.id === selectedId);
    if (selected) {
      const screen = drawingScreenPoints(proj, selected);
      for (let index = 0; index < screen.length; index += 1) {
        if (Math.hypot(mouse.x - screen[index].x, mouse.y - screen[index].y) <= tolerance + 2) {
          return { id: selected.id, handle: index };
        }
      }
    }
  }

  // 2) Topmost drawing body.
  for (let index = drawings.length - 1; index >= 0; index -= 1) {
    const drawing = drawings[index];
    const screen = drawingScreenPoints(proj, drawing);
    if (screen.length === 0) continue;

    if (drawing.tool === "hline") {
      const y = screen[0].y;
      if (Math.abs(mouse.y - y) <= tolerance && mouse.x <= viewport.plotRight) {
        return { id: drawing.id, handle: null };
      }
    }

    if (drawing.tool === "trendline" && screen.length >= 2) {
      const distance = distanceToSegment(mouse.x, mouse.y, screen[0].x, screen[0].y, screen[1].x, screen[1].y);
      if (distance <= tolerance) return { id: drawing.id, handle: null };
    }

    if (drawing.tool === "rect" && screen.length >= 2) {
      const left = Math.min(screen[0].x, screen[1].x);
      const right = Math.max(screen[0].x, screen[1].x);
      const top = Math.min(screen[0].y, screen[1].y);
      const bottom = Math.max(screen[0].y, screen[1].y);
      const inside = mouse.x >= left && mouse.x <= right && mouse.y >= top && mouse.y <= bottom;
      const nearBorder =
        (Math.abs(mouse.x - left) <= tolerance || Math.abs(mouse.x - right) <= tolerance) &&
        mouse.y >= top - tolerance &&
        mouse.y <= bottom + tolerance;
      const nearTopBottom =
        (Math.abs(mouse.y - top) <= tolerance || Math.abs(mouse.y - bottom) <= tolerance) &&
        mouse.x >= left - tolerance &&
        mouse.x <= right + tolerance;
      if (inside || nearBorder || nearTopBottom) return { id: drawing.id, handle: null };
    }

    if (drawing.tool === "fib" && screen.length >= 2) {
      const start = drawing.points[0].price;
      const end = drawing.points[1].price;
      for (const level of FIB_LEVELS) {
        const y = proj.yOfPrice(start + (end - start) * level);
        if (y === null) continue;
        if (Math.abs(mouse.y - y) <= tolerance && mouse.x >= Math.min(screen[0].x, screen[1].x) - tolerance) {
          return { id: drawing.id, handle: null };
        }
      }
    }

    if (drawing.tool === "position" && screen.length >= 2) {
      const geometry = positionGeometry(drawing.points[0].price, drawing.points[1].price, drawing.riskRatio);
      const lines = [
        proj.yOfPrice(drawing.points[0].price),
        proj.yOfPrice(drawing.points[1].price),
        proj.yOfPrice(geometry.stop),
      ];
      for (const y of lines) {
        if (y !== null && Math.abs(mouse.y - y) <= tolerance) return { id: drawing.id, handle: null };
      }
    }
  }

  return null;
}
