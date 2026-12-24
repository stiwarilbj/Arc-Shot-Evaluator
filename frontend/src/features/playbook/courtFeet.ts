import { COURT_SCALE, COURT_VIEWBOX, NBA_COURT_GEOMETRY, courtSvgToPoint } from "./courtGeometry.ts";
import type { CourtPoint } from "./types.ts";

/** Shared court measurements for the simulation engine and its offense and
 * defense planners. Saved points are 0–100 percentages; distances are feet. */
const courtUnitsPerPoint = {
  x: (COURT_VIEWBOX.width / 100) / COURT_SCALE,
  y: (COURT_VIEWBOX.height / 100) / COURT_SCALE,
};
/** Center of the rim every play attacks. */
export const HOOP_POINT = courtSvgToPoint(NBA_COURT_GEOMETRY.basket.center);
const courtBounds = {
  left: courtSvgToPoint({ x: NBA_COURT_GEOMETRY.boundary.left, y: 0 }).x,
  right: courtSvgToPoint({ x: NBA_COURT_GEOMETRY.boundary.right, y: 0 }).x,
  top: courtSvgToPoint({ x: 0, y: NBA_COURT_GEOMETRY.boundary.top }).y,
  bottom: courtSvgToPoint({ x: 0, y: NBA_COURT_GEOMETRY.boundary.bottom }).y,
};
export const courtBoundsFeet = Object.freeze({
  left: courtBounds.left * courtUnitsPerPoint.x,
  right: courtBounds.right * courtUnitsPerPoint.x,
  top: courtBounds.top * courtUnitsPerPoint.y,
  bottom: courtBounds.bottom * courtUnitsPerPoint.y,
});

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function clampCourt(point: CourtPoint): CourtPoint {
  return {
    x: clamp(point.x, courtBounds.left, courtBounds.right),
    y: clamp(point.y, courtBounds.top, courtBounds.bottom),
  };
}

export function pointDistanceFeet(a: CourtPoint, b: CourtPoint) {
  return Math.hypot((a.x - b.x) * courtUnitsPerPoint.x, (a.y - b.y) * courtUnitsPerPoint.y);
}

export function toCourtFeet(point: CourtPoint): CourtPoint {
  return { x: point.x * courtUnitsPerPoint.x, y: point.y * courtUnitsPerPoint.y };
}

export function fromCourtFeet(point: CourtPoint): CourtPoint {
  return { x: point.x / courtUnitsPerPoint.x, y: point.y / courtUnitsPerPoint.y };
}

export function addFeet(point: CourtPoint, offset: CourtPoint): CourtPoint {
  const feet = toCourtFeet(point);
  return clampCourt(fromCourtFeet({ x: feet.x + offset.x, y: feet.y + offset.y }));
}

export function pointToward(from: CourtPoint, to: CourtPoint, distanceFeet: number): CourtPoint {
  const a = toCourtFeet(from);
  const b = toCourtFeet(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.001) return { ...from };
  return addFeet(from, { x: (dx / length) * distanceFeet, y: (dy / length) * distanceFeet });
}

export function segmentClearanceFeet(start: CourtPoint, end: CourtPoint, markers: readonly CourtPoint[]) {
  if (!markers.length) return 20;
  const from = toCourtFeet(start);
  const to = toCourtFeet(end);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  return Math.min(...markers.map((marker) => {
    const point = toCourtFeet(marker);
    const progress = lengthSquared > 0
      ? clamp(((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared, 0, 1)
      : 0;
    return Math.hypot(point.x - (from.x + dx * progress), point.y - (from.y + dy * progress));
  }));
}
