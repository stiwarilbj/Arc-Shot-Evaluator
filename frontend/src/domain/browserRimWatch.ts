import type { BrowserRimFrame, ShotOutcomeAssessment, ShotPrediction } from "./analysisTypes";
import { median } from "./browserRim.ts";

/** Grayscale pixels around the hoop. `scale` is source pixels per crop pixel. */
export interface RimWatchCrop {
  x: number;
  y: number;
  scale: number;
  width: number;
  height: number;
  data: Uint8Array;
}

export interface RimWatchFrame extends Pick<BrowserRimFrame, "balls" | "rim"> {
  time: number;
  crop?: RimWatchCrop;
}

/** Positions use the hoop box width as the unit. y is 0 at the top of the hoop and grows downward. */
interface RimPoint {
  t: number;
  x: number;
  y: number;
  confidence: number;
}

interface HoopPosition {
  x: number;
  top: number;
  width: number;
}

export interface ApproachPath {
  /** When the ball's centre reaches rim height. */
  crossingTime: number;
  crossingX: number;
  /** Position along the shot's own direction · negative is long, positive is short. */
  along: number;
  /** False when the camera looks along the shot, where short and long cannot be told apart. */
  sideways: boolean;
  entryAngle: number;
  points: RimPoint[];
  x(t: number): number;
  y(t: number): number;
}

export interface RimWatchResult {
  prediction: ShotPrediction;
  actual: ShotOutcomeAssessment;
  approach: ApproachPath;
  /** Where the arc puts the ball in source pixels, while the hoop is in view. */
  ballAt(time: number): { x: number; y: number; hoopWidth: number } | null;
  /** The result can still change until this time, so keep watching the ball until then. */
  settledAt: number;
  /** How far the net's appearance changed, from 0 (still) to about 1 · null when it could not be compared. */
  netMovement: number | null;
}

/** The ball's centre is level with the rim about this far below the top of the hoop box. */
const RIM_PLANE = 0.12;
const NET = { left: -0.40, right: 0.40, top: 0.34, bottom: 0.86 };
const SAMPLES_PER_WIDTH = 32;

function hoopPositions(frames: RimWatchFrame[]) {
  const seen = frames.flatMap(({ time, rim }) => rim && rim[2] >= 0.3 && rim[3] >= 8 ? [{ time, rim }] : []);
  if (seen.length < 3) return [];
  return frames.map(({ time }): HoopPosition | null => {
    const near = seen.filter((item) => Math.abs(item.time - time) <= 0.3)
      .sort((a, b) => Math.abs(a.time - time) - Math.abs(b.time - time)).slice(0, 7);
    if (near.length < 2) return null;
    const width = median(near.map(({ rim }) => rim[3]));
    const steady = near.filter(({ rim }) => Math.abs(rim[3] / width - 1) <= 0.3);
    if (steady.length < 2) return null;
    return {
      x: median(steady.map(({ rim }) => rim[0])),
      top: median(steady.map(({ rim }) => rim[1] - rim[4] / 2)),
      width,
    };
  });
}

function rimRows(frames: RimWatchFrame[], hoops: Array<HoopPosition | null>) {
  return frames.map(({ time, balls }, index): RimPoint[] => {
    const hoop = hoops[index];
    if (!hoop) return [];
    return balls.filter(([, , confidence, width]) => confidence >= 0.12
      && width >= hoop.width * 0.2 && width <= hoop.width * 1.1).map(([x, y, confidence]) => ({
      t: time, x: (x - hoop.x) / hoop.width, y: (y - hoop.top) / hoop.width, confidence,
    }));
  });
}

function quadratic(points: RimPoint[], value: (point: RimPoint) => number) {
  const mean = points.reduce((sum, point) => sum + point.t, 0) / points.length;
  // Normal equations around the mean time keep the solve well conditioned.
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, b0 = 0, b1 = 0, b2 = 0;
  for (const point of points) {
    const t = point.t - mean;
    const v = value(point);
    s0 += 1; s1 += t; s2 += t * t; s3 += t ** 3; s4 += t ** 4;
    b0 += v; b1 += v * t; b2 += v * t * t;
  }
  const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2);
  if (Math.abs(det) < 1e-12) return null;
  const c = (b0 * (s2 * s4 - s3 * s3) - s1 * (b1 * s4 - b2 * s3) + s2 * (b1 * s3 - b2 * s2)) / det;
  const b = (s0 * (b1 * s4 - b2 * s3) - b0 * (s1 * s4 - s2 * s3) + s2 * (s1 * b2 - s2 * b1)) / det;
  const a = (s0 * (s2 * b2 - s3 * b1) - s1 * (s1 * b2 - s2 * b1) + b0 * (s1 * s3 - s2 * s2)) / det;
  return { a, b, at: (t: number) => a * (t - mean) ** 2 + b * (t - mean) + c, slope: (t: number) => 2 * a * (t - mean) + b, mean, c };
}

function linear(points: RimPoint[], value: (point: RimPoint) => number) {
  const mean = points.reduce((sum, point) => sum + point.t, 0) / points.length;
  const average = points.reduce((sum, point) => sum + value(point), 0) / points.length;
  const spread = points.reduce((sum, point) => sum + (point.t - mean) ** 2, 0);
  const slope = spread ? points.reduce((sum, point) => sum + (point.t - mean) * (value(point) - average), 0) / spread : 0;
  return { slope, at: (t: number) => average + slope * (t - mean) };
}

/** Find the free-flight arc into the hoop. Loose balls, heads and logos do not follow one. */
function findApproach(rows: RimPoint[][]): ApproachPath | undefined {
  const flat = rows.flat().filter((point) => Math.abs(point.x) < 9 && point.y > -5 && point.y < 3);
  let best: { inliers: RimPoint[]; score: number } | undefined;
  const times = rows.flatMap((row) => row.length ? [row[0].t] : []);
  if (times.length < 4) return undefined;

  function follow(start: RimPoint, middle: RimPoint, end: RimPoint) {
    const vertical = quadratic([start, middle, end], (point) => point.y);
    if (!vertical || vertical.a < 3.6 || vertical.a > 13) return;
    const slopeX = (end.x - start.x) / (end.t - start.t);
    if (Math.abs(slopeX) > 16) return;
    const expected = start.x + slopeX * (middle.t - start.t);
    if (Math.abs(expected - middle.x) > 0.16 || vertical.slope(end.t) <= 0.4) return;
    // The ball has to travel toward the hoop rather than away from a rebound.
    if (Math.abs(slopeX) >= 0.8 && Math.abs(start.x) < Math.abs(end.x) + 0.3) return;
    const inliers: RimPoint[] = [];
    let error = 0;
    for (const row of rows) {
      if (!row.length) continue;
      const t = row[0].t;
      const x = start.x + slopeX * (t - start.t);
      const y = vertical.at(t);
      let closest: RimPoint | undefined;
      let distance = 0.13;
      for (const point of row) {
        const gap = Math.hypot(point.x - x, point.y - y);
        if (gap < distance) { closest = point; distance = gap; }
      }
      if (closest) { inliers.push(closest); error += distance; }
    }
    // A bounce off the rim is also an arc, but it starts at the hoop. A shot comes
    // in from outside it, or from high above when the camera looks along its path.
    if (!inliers.some((point) => point.y <= 0.3 && (Math.abs(point.x) >= 1.15 || point.y <= -1.2))) return;
    const score = inliers.length - error * 2;
    if (inliers.length >= 4 && (!best || score > best.score)) best = { inliers, score };
  }

  const usable = flat.filter((point) => point.y <= 0.3);
  for (const start of usable) for (const end of usable) {
    const span = end.t - start.t;
    if (span < 0.2 || span > 0.85) continue;
    for (const middle of usable) {
      if (middle.t - start.t < span * 0.3 || end.t - middle.t < span * 0.3) continue;
      follow(start, middle, end);
    }
  }
  if (!best) return undefined;
  // The last moments before contact matter most, and the box jitters least there.
  const lastTime = best.inliers[best.inliers.length - 1].t;
  let points = best.inliers.filter((point) => point.t >= lastTime - 0.75 && point.y <= 0.12);
  if (points.length < 4) return undefined;
  let horizontal = linear(points, (point) => point.x);
  let vertical = quadratic(points, (point) => point.y);
  if (!vertical) return undefined;
  const fit = vertical;
  const firm = points.filter((point) => Math.hypot(point.x - horizontal.at(point.t), point.y - fit.at(point.t)) <= 0.10);
  if (firm.length >= 4) {
    points = firm;
    horizontal = linear(points, (point) => point.x);
    vertical = quadratic(points, (point) => point.y) ?? vertical;
  }
  const drop = vertical.b ** 2 - 4 * vertical.a * (vertical.c - RIM_PLANE);
  if (vertical.a <= 0 || drop <= 0) return undefined;
  const crossingTime = vertical.mean + (-vertical.b + Math.sqrt(drop)) / (2 * vertical.a);
  const crossingX = horizontal.at(crossingTime);
  if (crossingTime - points[points.length - 1].t > 0.4 || Math.abs(crossingX) > 4.5) return undefined;
  const { at, slope } = vertical;
  return {
    crossingTime,
    crossingX,
    along: crossingX * -Math.sign(horizontal.slope || 1),
    sideways: Math.abs(horizontal.slope) >= 1.5,
    entryAngle: Math.atan2(slope(crossingTime), Math.abs(horizontal.slope)) * 180 / Math.PI,
    points,
    x: horizontal.at,
    y: at,
  };
}

function positionAt(hoop: HoopPosition, approach: ApproachPath, time: number) {
  return { x: hoop.x + approach.x(time) * hoop.width, y: hoop.top + approach.y(time) * hoop.width, hoopWidth: hoop.width };
}

/** Follow the ball after it reaches the rim, allowing for the moment it is hidden by the net. */
function followBall(rows: RimPoint[][], approach: ApproachPath) {
  const known = new Set(approach.points);
  const start = approach.crossingTime - 0.12;
  const settled = rows.flat().filter((point) => point.t < start - 0.1 && !known.has(point));
  const track: RimPoint[] = approach.points.filter((point) => point.t < start + 0.12).slice(-3);
  if (!track.length) return track;
  for (const row of rows) {
    const last = track[track.length - 1];
    if (!row.length || row[0].t <= last.t) continue;
    const gap = row[0].t - last.t;
    if (gap > 0.62) break;
    const previous = track.length > 1 ? track[track.length - 2] : undefined;
    const recent = previous && last.t - previous.t <= 0.12;
    const vx = recent ? (last.x - previous.x) / (last.t - previous.t) : 0;
    const vy = recent ? (last.y - previous.y) / (last.t - previous.t) : 0;
    const reach = 0.28 + 6.5 * Math.min(gap, 0.3);
    let choice: RimPoint | undefined;
    let cheapest = Infinity;
    for (const point of row) {
      // Something that was already sitting there before the shot arrived is not the ball.
      if (settled.filter((other) => Math.hypot(other.x - point.x, other.y - point.y) < 0.16).length >= 3) continue;
      const distance = Math.hypot(point.x - last.x, point.y - last.y);
      if (distance > reach) continue;
      const expected = Math.hypot(point.x - last.x - vx * Math.min(gap, 0.1), point.y - last.y - vy * Math.min(gap, 0.1));
      const cost = distance * 0.5 + expected * 0.5 - point.confidence * 0.2;
      if (cost < cheapest) { choice = point; cheapest = cost; }
    }
    if (choice) track.push(choice);
  }
  return track;
}

interface Patch { values: Float32Array; columns: number; rows: number }

function sample(crop: RimWatchCrop, hoop: HoopPosition, left: number, right: number, top: number, bottom: number): Patch | null {
  const columns = Math.round((right - left) * SAMPLES_PER_WIDTH);
  const rows = Math.round((bottom - top) * SAMPLES_PER_WIDTH);
  const values = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const y = (hoop.top + (top + (row + 0.5) / SAMPLES_PER_WIDTH) * hoop.width - crop.y) / crop.scale - 0.5;
    const y0 = Math.floor(y);
    if (y0 < 0 || y0 + 1 >= crop.height) return null;
    for (let column = 0; column < columns; column++) {
      const x = (hoop.x + (left + (column + 0.5) / SAMPLES_PER_WIDTH) * hoop.width - crop.x) / crop.scale - 0.5;
      const x0 = Math.floor(x);
      if (x0 < 0 || x0 + 1 >= crop.width) return null;
      const i = y0 * crop.width + x0;
      const fx = x - x0;
      const fy = y - y0;
      values[row * columns + column] = (crop.data[i] * (1 - fx) + crop.data[i + 1] * fx) * (1 - fy)
        + (crop.data[i + crop.width] * (1 - fx) + crop.data[i + crop.width + 1] * fx) * fy;
    }
  }
  return { values, columns, rows };
}

function difference(first: Patch, second: Patch) {
  let offset = 0;
  for (let i = 0; i < first.values.length; i++) offset += second.values[i] - first.values[i];
  offset /= first.values.length;
  let total = 0;
  for (let i = 0; i < first.values.length; i++) total += Math.abs(second.values[i] - first.values[i] - offset);
  return total / first.values.length;
}

/** Pattern match that ignores overall brightness and contrast · 1 is identical. */
function similarity(first: Patch, second: Patch) {
  const mean = ({ values }: Patch) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const a = mean(first);
  const b = mean(second);
  let shared = 0;
  let spreadA = 0;
  let spreadB = 0;
  for (let i = 0; i < first.values.length; i++) {
    const da = first.values[i] - a;
    const db = second.values[i] - b;
    shared += da * db;
    spreadA += da * da;
    spreadB += db * db;
  }
  return shared / Math.sqrt(spreadA * spreadB + 1e-6);
}

/** Line up the rim and backboard edge so camera movement is not mistaken for a moving net. */
function aligned(crop: RimWatchCrop, hoop: HoopPosition, reference: Patch) {
  let best: { hoop: HoopPosition; error: number } | undefined;
  const search = (center: HoopPosition, step: number, reach: number) => {
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const moved = { ...center, x: center.x + dx * step * center.width, top: center.top + dy * step * center.width };
      const patch = sample(crop, moved, -0.7, 0.7, -0.1, 0.24);
      if (!patch) continue;
      const error = difference(reference, patch);
      if (!best || error < best.error) best = { hoop: moved, error };
    }
  };
  search(hoop, 0.04, 3);
  if (best) search(best.hoop, 0.015, 2);
  return best?.hoop ?? hoop;
}

/**
 * Compare the net just before the ball drops with the net just after it is gone.
 * A ball that goes through throws the net out of place. A ball that falls in
 * front of or behind the net leaves it where it was.
 */
function netMovement(frames: RimWatchFrame[], hoops: Array<HoopPosition | null>, track: RimPoint[], from: number, to: number) {
  const views = frames.flatMap(({ time, crop }, index) => {
    const hoop = hoops[index];
    return crop && hoop ? [{ time, crop, hoop }] : [];
  });
  const clear = (time: number) => {
    const near = track.reduce<RimPoint | undefined>((best, point) =>
      Math.abs(point.t - time) <= 0.05 && (!best || Math.abs(point.t - time) < Math.abs(best.t - time)) ? point : best, undefined);
    return !near || near.y <= NET.top - 0.26 || near.y >= NET.bottom + 0.24 || Math.abs(near.x) >= NET.right + 0.26;
  };
  const before = views.filter(({ time }) => time <= from && time >= from - 0.42 && clear(time)).slice(-6);
  const after = views.filter(({ time }) => time >= to && time <= to + 0.42 && clear(time)).slice(0, 9);
  if (before.length < 2 || after.length < 2) return null;
  const anchor = before[before.length - 1];
  const reference = sample(anchor.crop, anchor.hoop, -0.7, 0.7, -0.1, 0.24);
  if (!reference) return null;
  const net = ({ crop, hoop }: typeof anchor) => sample(crop, aligned(crop, hoop, reference), NET.left, NET.right, NET.top, NET.bottom);
  const still = before.flatMap((view) => net(view) ?? []);
  const later = after.flatMap((view) => net(view) ?? []);
  if (still.length < 2 || later.length < 2) return null;
  const usual = { ...still[0], values: still[0].values.map((_, i) => median(still.map((patch) => patch.values[i]))) };
  const steady = median(still.map((patch) => similarity(usual, patch)));
  // Without a repeatable view of the net beforehand, a change afterwards means nothing.
  if (steady < 0.6) return null;
  const matches = later.map((patch) => similarity(usual, patch)).sort((a, b) => a - b);
  return Math.max(0, 1 - matches[Math.floor((matches.length - 1) / 4)] / steady);
}

/** The final time the ball drops from rim height, and where it is once it is below the net. */
function finalDrop(track: RimPoint[]) {
  const level = 0.26;
  for (let index = track.length - 1; index > 0; index--) {
    const from = track[index - 1];
    const next = track[index];
    if (from.y > level || next.y <= level) continue;
    const below = track.slice(index).find((point) => point.y >= 0.55 && point.t - from.t <= 0.65);
    if (!below) continue;
    return {
      from, below,
      x: from.x + (next.x - from.x) * (level - from.y) / (next.y - from.y),
      clearAt: track.slice(index).find((point) => point.y >= NET.bottom + 0.22)?.t ?? below.t + 0.12,
    };
  }
  return undefined;
}

// Balls through the hoop change the net by 0.35 or more in the reference clips.
// Balls falling in front of or behind it stay at or below 0.12.
const NET_MOVED = 0.27;
const NET_STILL = 0.19;
// A bounce can nudge the net by itself, so ask for a clearer change after one.
const NET_MOVED_AFTER_BOUNCE = 0.36;
// A ball about half as wide as the hoop needs its centre this close to the middle to fit.
const CLEAR_ENTRY = 0.28;

function predict({ along, crossingX, sideways, points }: ApproachPath): ShotPrediction {
  const offset = Math.abs(crossingX);
  const make = offset <= CLEAR_ENTRY;
  const side = !sideways ? "side" : along > 0 ? "front" : "back";
  const wide = { front: "short of", back: "past", side: "wide of" }[side];
  const path = make ? "The ball’s path lined up with the hoop."
    : offset > 0.75 ? `The ball’s path was heading well ${wide} the hoop.`
      : `The ball’s path was heading for the ${side} of the rim.`;
  return {
    outcome: make ? "make" : "miss",
    basis: Math.abs(offset - CLEAR_ENTRY) < 0.08 ? `${path} It was a close call.` : path,
    rim_offset: Number((sideways ? along : crossingX).toFixed(2)),
    ball_samples: points.length,
  };
}

export const NO_PREDICTION: ShotPrediction = {
  outcome: "review", basis: "Not enough of the ball’s flight was visible to project it.", rim_offset: null, ball_samples: 0,
};

export const NOT_OBSERVED: ShotOutcomeAssessment = {
  outcome: "review", source: "insufficient",
  basis: "The ball, rim, and net were not visible together when the ball arrived.", crossing_frame: null,
};

export interface RimArrival {
  /** When a ball was first seen near the hoop, and when it was closest to it. */
  first: number;
  closest: number;
}

/**
 * Times when a ball was near the top of the hoop. Works on a sparse scan, and
 * over-reports on purpose: assessRimWatch rejects anything without a shot's arc.
 */
export function findRimArrivals(frames: RimWatchFrame[]) {
  const ordered = [...frames].sort((a, b) => a.time - b.time);
  const rows = rimRows(ordered, hoopPositions(ordered));
  const near = rows.flatMap((row) => row.filter((point) =>
    Math.abs(point.x) <= 3.4 && point.y >= -2.2 && point.y <= 0.45)
    .filter((point) => {
      // Logos, lights and heads stay put while a ball moves on.
      const others = rows.filter((other) => other.length && Math.abs(other[0].t - point.t) <= 2.5
        && Math.abs(other[0].t - point.t) > 0.3);
      const repeats = others.filter((other) =>
        other.some((item) => Math.hypot(item.x - point.x, item.y - point.y) < 0.2)).length;
      return repeats < Math.max(2, others.length * 0.3);
    }));
  const arrivals: RimArrival[] = [];
  let group: RimPoint[] = [];
  const settle = () => {
    // One group can hold a miss and a second attempt, so keep looking after the first arrival.
    while (group.length) {
      const first = group[0].t;
      const best = group.filter((point) => point.t <= first + 0.9)
        .reduce((a, b) => Math.hypot(b.x, b.y) < Math.hypot(a.x, a.y) - 0.05 ? b : a);
      arrivals.push({ first, closest: best.t });
      group = group.filter((point) => point.t > best.t + 1.1);
    }
  };
  for (const point of near) {
    if (group.length && point.t - group[group.length - 1].t > 0.9) settle();
    group.push(point);
  }
  settle();
  return arrivals;
}

/** Find every shot at the hoop in a set of ball and hoop samples. */
export function watchRim(frames: RimWatchFrame[], fps: number, cuts: number[] = []) {
  const shots: Array<{ frames: RimWatchFrame[]; result: RimWatchResult }> = [];
  for (const { first, closest } of findRimArrivals(frames)) {
    // The hoop jumps to a new place in the picture at a camera cut, so stay within one shot of the camera.
    const start = Math.max(first - 1.6, ...cuts.filter((cut) => cut <= closest + 0.01));
    const end = Math.min(closest + 1.2, ...cuts.filter((cut) => cut > closest + 0.01).map((cut) => cut - 0.001));
    const nearby = frames.filter(({ time }) => time >= start - 0.001 && time <= end);
    const result = assessRimWatch(nearby, fps);
    if (!result || shots.some((shot) => Math.abs(shot.result.approach.crossingTime - result.approach.crossingTime) < 0.6)) continue;
    shots.push({ frames: nearby, result });
  }
  return shots.sort((a, b) => a.result.approach.crossingTime - b.result.approach.crossingTime);
}

export const RIM_LOOKS = 4;

/**
 * Choose which moments to look at closely, so little time goes on frames that
 * cannot change the answer. Call once per look with everything read so far: a
 * short look confirms a shot, and later ones follow the ball until it settles.
 */
export function rimWindows(look: number, arrivals: RimArrival[], frames: RimWatchFrame[], fps: number, cuts: number[] = []) {
  if (look === 0) {
    return arrivals.map(({ first, closest }) => ({ start: Math.min(first - 0.15, closest - 0.55), end: closest + 0.2 }));
  }
  const shots = watchRim(frames, fps, cuts).map(({ result }) => result);
  const following = shots.map(({ approach: { crossingTime }, settledAt }) => ({
    start: crossingTime - 0.5, end: Math.min(settledAt, crossingTime + (look === 1 ? 0.6 : 1.2)),
  }));
  // A small or blurred ball can need more of its flight before the arc shows.
  const unclear = look === 1 ? arrivals.filter(({ first, closest }) => !shots.some(({ approach: { crossingTime } }) =>
    crossingTime >= first - 0.3 && crossingTime <= closest + 0.7)) : [];
  return [...following, ...unclear.map(({ first, closest }) => ({ start: first - 0.6, end: closest + 0.6 }))];
}

/** Read one shot from closely spaced frames covering the ball's arrival and the moment after. */
export function assessRimWatch(frames: RimWatchFrame[], fps: number): RimWatchResult | undefined {
  const ordered = [...frames].sort((a, b) => a.time - b.time);
  const hoops = hoopPositions(ordered);
  const rows = rimRows(ordered, hoops);
  const approach = findApproach(rows);
  return approach && readRim(ordered, hoops, rows, approach, fps);
}

function readRim(ordered: RimWatchFrame[], hoops: Array<HoopPosition | null>, rows: RimPoint[][], approach: ApproachPath, fps: number): RimWatchResult {
  const track = followBall(rows, approach);
  const drop = finalDrop(track);
  const lastAtRim = [...track].reverse().find((point) => point.y <= 0.26) ?? track[track.length - 1];
  const from = drop?.from.t ?? Math.max(lastAtRim.t, approach.crossingTime - 0.05);
  const moved = netMovement(ordered, hoops, track, from, drop?.clearAt ?? from + 0.3);
  const bounced = from > approach.crossingTime + 0.12;
  const throughNet = moved != null && moved >= (bounced ? NET_MOVED_AFTER_BOUNCE : NET_MOVED);
  const netStill = moved != null && moved <= NET_STILL;
  const observed = (outcome: "make" | "miss", basis: string): ShotOutcomeAssessment => ({
    outcome, source: "observed", basis, crossing_frame: Math.round(approach.crossingTime * fps),
  });

  const last = track[track.length - 1];
  const away = drop ? undefined : track.find((point) => point.t > approach.crossingTime + 0.05
    && (Math.abs(point.x) > 1.05 || (point.y < -0.75 && point.t === last.t)));
  const settledAt = drop ? drop.clearAt + 0.35
    : away && Math.abs(away.x) > 1.05 ? away.t
      : approach.crossingTime + (Math.abs(approach.crossingX) > 0.8 ? 0.35 : 1.15);

  function actual(): ShotOutcomeAssessment {
    if (drop) {
      if (Math.abs(drop.x) > 0.66 || Math.abs(drop.below.x) > 0.95) {
        return observed("miss", Math.abs(approach.crossingX) > 0.75
          ? "The ball came down without reaching the hoop." : "The ball came off the rim and fell outside the hoop.");
      }
      if (throughNet) return observed("make", "The ball dropped through the hoop and moved the net.");
      if (netStill) {
        return observed("miss", "The ball fell in front of or behind the hoop and the net stayed still.");
      }
      // A ball that never slowed at the rim and came out below it went through.
      if (drop.from.t <= approach.crossingTime + 0.07 && drop.below.t - drop.from.t <= 0.34) {
        return observed("make", "The ball dropped straight through the hoop.");
      }
      return { ...NOT_OBSERVED, basis: "The ball dropped below the rim but the net was too hard to see to be sure." };
    }
    if (away) {
      return observed("miss", "The ball bounced away from the hoop.");
    }
    if (Math.abs(approach.crossingX) > 0.8) return observed("miss", "The ball came down without reaching the hoop.");
    if (throughNet) return observed("make", "The ball disappeared into the hoop and moved the net.");
    // A ball out of sight above the rim can still drop in, so keep watching the net for it.
    const later = netMovement(ordered, hoops, track, from, from + 0.7);
    if (later != null && later >= NET_MOVED_AFTER_BOUNCE) return observed("make", "The ball bounced on the rim, then dropped in and moved the net.");
    if (netStill && later != null && later <= NET_STILL) return observed("miss", "The net never moved after the ball reached the rim.");
    const end = ordered[ordered.length - 1].time;
    return end < approach.crossingTime + 0.45
      ? { ...NOT_OBSERVED, basis: "The video ends before the ball leaves the rim." } : NOT_OBSERVED;
  }

  function ballAt(time: number) {
    let hoop: HoopPosition | null = null;
    let distance = 0.4;
    ordered.forEach((frame, index) => {
      const gap = Math.abs(frame.time - time);
      if (hoops[index] && gap < distance) { hoop = hoops[index]; distance = gap; }
    });
    const seen: HoopPosition | null = hoop;
    return seen && positionAt(seen, approach, time);
  }

  return { prediction: predict(approach), actual: actual(), approach, ballAt, settledAt, netMovement: moved };
}
