import { CENTER_X, COURTS, type CourtType } from "./courts.ts";
import {
  inCourt,
  project,
  readFloor,
  supported,
  type Alignment,
} from "./geometry.ts";
import type { Contact, FloorProject, Point } from "./types.ts";

const KEY = "arc-freeze-floor-player-labels-v1";
// Labels start on · Only a choice to hide them is worth remembering
export function loadPlayerLabels() {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}
export function savePlayerLabels(on: boolean) {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    // The choice still holds for this visit without storage
  }
}

// The basketball name of a floor position · Left and right face the basket
export function courtSpot(p: Point, type: CourtType = "nba"): string {
  const c = COURTS[type],
    half = c.width / 2,
    lane = c.laneWidth / 2,
    dx = Math.abs(p.x - CENTER_X),
    side = p.x < CENTER_X ? "Left" : "Right";
  if (!inCourt(p, type)) {
    // A few feet cover people on the line and the projection's own error
    if (dx > half + 4 || p.y < -4) return "Off the court";
    if (p.y > c.length)
      return p.y - c.length <= 4 ? "Near half court" : "Other half";
    return p.y < 0 ? "Baseline" : `${side} sideline`;
  }
  const { zone } = readFloor(p, type),
    angle = (Math.atan2(dx, p.y - c.basket) * 180) / Math.PI;
  if (zone === "Corner three") return `${side} corner`;
  if (zone === "Above-the-arc three")
    return c.length - p.y <= 10
      ? "Near half court"
      : angle <= 22.5
        ? "Top of the key"
        : `${side} wing`;
  if (zone === "Mid-range") {
    if (Math.hypot(dx - lane, p.y - c.freeThrow) <= 3) return `${side} elbow`;
    if (dx <= lane && p.y > c.freeThrow)
      return p.y - c.freeThrow <= 3 ? "Free-throw line" : "High post";
    return angle > 67.5 ? `${side} baseline` : `${side} mid-range`;
  }
  return zone;
}

export type PlayerSpot = {
  // Null until a court match says where the floor is
  spot: string | null;
  // From the hoop, once the overlay is confirmed
  distance: string | null;
  // False when the feet or the floor under them are not well supported
  sure: boolean;
};
export function playerSpot(
  p: Pick<FloorProject, "units">,
  alignment: Alignment,
  contact: Pick<Contact, "image" | "status">,
): PlayerSpot {
  const floor = alignment.inverse
    ? project(alignment.inverse, contact.image)
    : null;
  if (!floor) return { spot: null, distance: null, sure: false };
  const planted = contact.status !== "hidden" && contact.status !== "airborne",
    sure = planted && supported(floor, alignment),
    { hoop } = readFloor(floor, alignment.court);
  return {
    spot: courtSpot(floor, alignment.court),
    distance:
      sure && alignment.status === "ready"
        ? p.units === "m"
          ? `${(hoop * 0.3048).toFixed(1)} m`
          : `${Math.round(hoop)} ft`
        : null,
    sure,
  };
}

// Arial Bold advance widths, close enough to size a background without a canvas
export function textWidth(text: string, size: number) {
  let em = 0;
  for (const c of text)
    em += /[iljI.,'|· ]/.test(c)
      ? 0.3
      : /[frt()-]/.test(c)
        ? 0.37
        : /[mwMW]/.test(c)
          ? 0.88
          : /[A-Z]/.test(c)
            ? 0.71
            : 0.58;
  return em * size;
}

export type Rect = { x: number; y: number; w: number; h: number };
export type LabelRequest = {
  id: string;
  // The person in the picture, or a small area around a marker without a box
  body: Rect;
  w: number;
  h: number;
};
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
// Puts every label above its own player, moving it aside when players bunch up
export function placeLabels(
  requests: LabelRequest[],
  bounds: { w: number; h: number },
  gap: number,
  // Marks that should stay visible, and how strongly
  keepClear: (Rect & { weight: number })[] = [],
): Map<string, Rect> {
  const placed = new Map<string, Rect>(),
    faces = requests.map(({ id, body }) => ({
      id,
      x: body.x + body.w * 0.2,
      y: body.y,
      w: body.w * 0.6,
      h: Math.min(body.h * 0.2, body.w),
    })),
    // Players farther up the picture first, so that their labels go up and away
    order = [...requests].sort(
      (a, b) => a.body.y - b.body.y || a.body.x - b.body.x,
    );
  const best = (r: LabelRequest) => {
    const x = r.body.x + r.body.w / 2 - r.w / 2,
      step = r.h + gap / 2,
      above = r.body.y - gap - r.h,
      below = r.body.y + r.body.h + gap,
      area = r.w * r.h;
    let choice: Rect | null = null,
      least = Infinity;
    const consider = (cx: number, cy: number) => {
      const rect = {
        x: Math.max(0, Math.min(bounds.w - r.w, cx)),
        y: Math.max(0, Math.min(bounds.h - r.h, cy)),
        w: r.w,
        h: r.h,
      };
      const padded = {
        x: rect.x - gap / 4,
        y: rect.y - gap / 4,
        w: rect.w + gap / 2,
        h: rect.h + gap / 2,
      };
      let cost = (Math.abs(rect.x - x) + Math.abs(rect.y - above)) / r.h;
      for (const [id, other] of placed)
        if (id !== r.id) cost += (overlap(padded, other) / area) * 200;
      for (const other of keepClear)
        cost += (overlap(padded, other) / area) * other.weight;
      for (const { id, body } of requests)
        if (id !== r.id) cost += (overlap(rect, body) / area) * 6;
      for (const face of faces)
        cost += (overlap(rect, face) / area) * (face.id === r.id ? 40 : 25);
      if (cost < least - 1e-9) {
        least = cost;
        choice = rect;
      }
    };
    for (let row = 0; row <= 9; row++)
      for (const shift of [0, -0.3, 0.3, -0.6, 0.6, -1, 1, -1.4, 1.4]) {
        consider(x + shift * r.w, above - row * step);
        if (row <= 3) consider(x + shift * r.w, below + row * step);
      }
    return choice!;
  };
  // A second look settles early labels around the ones placed after them
  for (let pass = 0; pass < 2; pass++)
    for (const request of order) placed.set(request.id, best(request));
  return placed;
}
