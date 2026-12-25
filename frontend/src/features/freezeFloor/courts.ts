import type { Point } from "./types.ts";
// Floor markings differ by competition · All coordinates are feet in one shared
// frame: x runs across the baseline with the lane centred on 25, y runs from the
// baseline to midcourt
export const COURT_TYPES = [
  "nba",
  "ncaa",
  "ncaa-2008",
  "high-school",
  "fiba",
  "fiba-2004",
] as const;
export type CourtType = (typeof COURT_TYPES)[number];
export type CourtSpec = {
  label: string;
  short: string;
  width: number;
  length: number; // Baseline to midcourt
  laneWidth: number; // At the free-throw line
  laneBase: number; // At the baseline · Wider on the older FIBA trapezoid
  freeThrow: number;
  basket: number;
  threeRadius: number;
  cornerThree: number; // Corner line distance from the lane centre
  restricted: number; // Zero when the court has no restricted arc
  circle: number;
};
const M = 1 / 0.3048;
export const COURTS: Record<CourtType, CourtSpec> = {
  nba: {
    label: "NBA / WNBA",
    short: "NBA",
    width: 50,
    length: 47,
    laneWidth: 16,
    laneBase: 16,
    freeThrow: 19,
    basket: 5.25,
    threeRadius: 23.75,
    cornerThree: 22,
    restricted: 4,
    circle: 6,
  },
  ncaa: {
    label: "College · 22 ft 1¾ in arc",
    short: "College",
    width: 50,
    length: 47,
    laneWidth: 12,
    laneBase: 12,
    freeThrow: 19,
    basket: 5.25,
    threeRadius: 22 + 1.75 / 12,
    cornerThree: 21 + 7.875 / 12,
    restricted: 4,
    circle: 6,
  },
  "ncaa-2008": {
    label: "College · 20 ft 9 in arc",
    short: "College 20′9″",
    width: 50,
    length: 47,
    laneWidth: 12,
    laneBase: 12,
    freeThrow: 19,
    basket: 5.25,
    threeRadius: 20.75,
    cornerThree: 20.75,
    restricted: 3,
    circle: 6,
  },
  "high-school": {
    label: "High school · 19 ft 9 in arc",
    short: "High school",
    width: 50,
    length: 42,
    laneWidth: 12,
    laneBase: 12,
    freeThrow: 19,
    basket: 5.25,
    threeRadius: 19.75,
    cornerThree: 19.75,
    restricted: 0,
    circle: 6,
  },
  fiba: {
    label: "FIBA / international",
    short: "FIBA",
    width: 15 * M,
    length: 14 * M,
    laneWidth: 4.9 * M,
    laneBase: 4.9 * M,
    freeThrow: 5.8 * M,
    basket: 1.575 * M,
    threeRadius: 6.75 * M,
    cornerThree: 6.6 * M,
    restricted: 1.25 * M,
    circle: 1.8 * M,
  },
  "fiba-2004": {
    label: "FIBA before 2010 · Trapezoid lane",
    short: "FIBA pre-2010",
    width: 15 * M,
    length: 14 * M,
    laneWidth: 3.6 * M,
    laneBase: 6 * M,
    freeThrow: 5.8 * M,
    basket: 1.575 * M,
    threeRadius: 6.25 * M,
    cornerThree: 6.25 * M,
    restricted: 0,
    circle: 1.8 * M,
  },
};
export const isCourtType = (value: unknown): value is CourtType =>
  typeof value === "string" &&
  (COURT_TYPES as readonly string[]).includes(value);
export const CENTER_X = 25;
export const LINE_CLASSES = [
  "baseline",
  "sideline",
  "half",
  "laneside",
  "ft",
  "three",
  "ftcircle",
  "restricted",
  "center",
] as const;
export type LineClass = (typeof LINE_CLASSES)[number];
export type CourtMark = {
  line: LineClass;
  // A straight mark has two ends · An arc has a centre, radius, and sweep
  from?: Point;
  to?: Point;
  center?: Point;
  radius?: number;
  start?: number;
  end?: number;
  length: number;
  at: (distance: number) => { point: Point; tangent: Point };
};
function straight(line: LineClass, from: Point, to: Point): CourtMark {
  const length = Math.hypot(to.x - from.x, to.y - from.y),
    tangent = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  return {
    line,
    from,
    to,
    length,
    at: (d) => ({
      point: { x: from.x + tangent.x * d, y: from.y + tangent.y * d },
      tangent,
    }),
  };
}
function curve(
  line: LineClass,
  center: Point,
  radius: number,
  start: number,
  end: number,
): CourtMark {
  return {
    line,
    center,
    radius,
    start,
    end,
    length: radius * (end - start),
    at: (d) => {
      const a = start + d / radius;
      return {
        point: {
          x: center.x + radius * Math.cos(a),
          y: center.y + radius * Math.sin(a),
        },
        tangent: { x: -Math.sin(a), y: Math.cos(a) },
      };
    },
  };
}
export const arcJoin = (c: CourtSpec) =>
  c.basket + Math.sqrt(Math.max(0, c.threeRadius ** 2 - c.cornerThree ** 2));
export function courtMarks(type: CourtType): CourtMark[] {
  const c = COURTS[type],
    half = c.width / 2,
    marks: CourtMark[] = [
      straight(
        "baseline",
        { x: CENTER_X - half, y: 0 },
        { x: CENTER_X + half, y: 0 },
      ),
      straight(
        "half",
        { x: CENTER_X - half, y: c.length },
        { x: CENTER_X + half, y: c.length },
      ),
      straight(
        "ft",
        { x: CENTER_X - c.laneWidth / 2, y: c.freeThrow },
        { x: CENTER_X + c.laneWidth / 2, y: c.freeThrow },
      ),
    ];
  for (const s of [-1, 1]) {
    marks.push(
      straight(
        "sideline",
        { x: CENTER_X + s * half, y: 0 },
        { x: CENTER_X + s * half, y: c.length },
      ),
      straight(
        "laneside",
        { x: CENTER_X + (s * c.laneBase) / 2, y: 0 },
        { x: CENTER_X + (s * c.laneWidth) / 2, y: c.freeThrow },
      ),
      straight(
        "three",
        { x: CENTER_X + s * c.cornerThree, y: 0 },
        { x: CENTER_X + s * c.cornerThree, y: arcJoin(c) },
      ),
    );
  }
  const join = Math.acos(Math.min(1, c.cornerThree / c.threeRadius));
  marks.push(
    curve(
      "three",
      { x: CENTER_X, y: c.basket },
      c.threeRadius,
      join,
      Math.PI - join,
    ),
    curve(
      "ftcircle",
      { x: CENTER_X, y: c.freeThrow },
      c.circle,
      0,
      Math.PI * 2,
    ),
    curve(
      "center",
      { x: CENTER_X, y: c.length },
      c.circle,
      Math.PI,
      Math.PI * 2,
    ),
  );
  if (c.restricted)
    marks.push(
      curve(
        "restricted",
        { x: CENTER_X, y: c.basket },
        c.restricted,
        0,
        Math.PI,
      ),
    );
  return marks;
}
