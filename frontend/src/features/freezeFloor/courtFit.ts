// Turns the court network's maps into one floor homography
// 1 · RANSAC over the predicted floor coordinates finds a rough camera view
// 2 · Every supported court type is pulled onto the predicted line maps
// 3 · The best type is scored by how much of its paint the photo explains
// 4 · The photo's own pixels sharpen the winning fit
import {
  CENTER_X,
  COURTS,
  COURT_TYPES,
  LINE_CLASSES,
  courtMarks,
  type CourtMark,
  type CourtType,
} from "./courts.ts";
import type { Point } from "./types.ts";

export type CourtMaps = {
  width: number;
  height: number;
  floor: Float32Array; // Probability of visible in-bounds floor
  lines: Float32Array[]; // One probability map per LINE_CLASSES entry
  x: Float32Array; // Predicted floor position in feet
  y: Float32Array;
  spread: Float32Array; // Predicted error scale in feet
  // Photo pixels per grid cell and the photo position of the grid origin
  cell: number;
  left: number;
  top: number;
};
export type Pixels = {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  channels: 3 | 4;
};
// Homographies map court feet to photo pixels
export type CourtFit = {
  court: CourtType;
  h: number[];
  score: number;
  precision: number;
  recall: number;
  agreement: number;
  marks: number; // Distinct court markings with real support
  supported: number[]; // Their positions in courtMarks(court)
  beyond: number[]; // The same for the half past midcourt, seen from there
  directions: number;
  residual: number; // RMS distance from the paint in photo pixels
  sharpened: boolean;
};

const S = 25; // Court feet are divided by this while solving
type H = Float64Array | number[];
function apply(h: H, x: number, y: number): [number, number, number] {
  const w = h[6] * x + h[7] * y + h[8];
  return [
    (h[0] * x + h[1] * y + h[2]) / w,
    (h[3] * x + h[4] * y + h[5]) / w,
    w,
  ];
}
function solve(a: Float64Array, b: Float64Array, n: number): boolean {
  // In-place Gaussian elimination with partial pivoting · The answer lands in b
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(a[r * n + c]) > Math.abs(a[p * n + c])) p = r;
    if (Math.abs(a[p * n + c]) < 1e-12) return false;
    if (p !== c) {
      for (let k = c; k < n; k++) {
        const t = a[c * n + k];
        a[c * n + k] = a[p * n + k];
        a[p * n + k] = t;
      }
      const t = b[c];
      b[c] = b[p];
      b[p] = t;
    }
    for (let r = c + 1; r < n; r++) {
      const f = a[r * n + c] / a[c * n + c];
      if (!f) continue;
      for (let k = c; k < n; k++) a[r * n + k] -= f * a[c * n + k];
      b[r] -= f * b[c];
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    for (let k = c + 1; k < n; k++) b[c] -= a[c * n + k] * b[k];
    b[c] /= a[c * n + c];
  }
  return b.every(Number.isFinite);
}
// Four correspondences · Court x, y then image u, v
function fourPoint(p: number[][]): number[] | null {
  const a = new Float64Array(64),
    b = new Float64Array(8);
  for (let i = 0; i < 4; i++) {
    const [x, y, u, v] = p[i];
    a.set([x, y, 1, 0, 0, 0, -u * x, -u * y], i * 16);
    a.set([0, 0, 0, x, y, 1, -v * x, -v * y], i * 16 + 8);
    b[i * 2] = u;
    b[i * 2 + 1] = v;
  }
  return solve(a, b, 8) ? [...b, 1] : null;
}
const det = (h: H) =>
  h[0] * (h[4] * h[8] - h[5] * h[7]) -
  h[1] * (h[3] * h[8] - h[5] * h[6]) +
  h[2] * (h[3] * h[7] - h[4] * h[6]);
function normalized(h: H, front: Point): Float64Array | null {
  // Unit length, with the supported floor in front of the camera
  let n = Math.hypot(...h);
  if (!Number.isFinite(n) || n < 1e-12) return null;
  if (h[6] * front.x + h[7] * front.y + h[8] < 0) n = -n;
  return Float64Array.from(h, (v) => v / n);
}
type Observation = {
  x: number;
  y: number;
  u: number;
  v: number;
  // Image normal · A point observation uses two perpendicular normals
  nx: number;
  ny: number;
  w: number;
};
// One damped Gauss-Newton step on all nine entries
function step(h: Float64Array, obs: Observation[], damping: number) {
  const a = new Float64Array(81),
    b = new Float64Array(9),
    j = new Float64Array(9);
  for (const o of obs) {
    const [u, v, w] = apply(h, o.x, o.y);
    if (!(w > 1e-9)) continue;
    const r = o.nx * (o.u - u) + o.ny * (o.v - v),
      gx = o.nx / w,
      gy = o.ny / w,
      gw = -(o.nx * u + o.ny * v) / w;
    j[0] = gx * o.x;
    j[1] = gx * o.y;
    j[2] = gx;
    j[3] = gy * o.x;
    j[4] = gy * o.y;
    j[5] = gy;
    j[6] = gw * o.x;
    j[7] = gw * o.y;
    j[8] = gw;
    for (let i = 0; i < 9; i++) {
      b[i] += o.w * j[i] * r;
      for (let k = i; k < 9; k++) a[i * 9 + k] += o.w * j[i] * j[k];
    }
  }
  let trace = 0;
  for (let i = 0; i < 9; i++) trace += a[i * 9 + i];
  if (!(trace > 0)) return null;
  for (let i = 0; i < 9; i++) {
    for (let k = 0; k < i; k++) a[i * 9 + k] = a[k * 9 + i];
    a[i * 9 + i] += a[i * 9 + i] * damping + trace * 1e-11;
  }
  // Moving along h itself changes nothing · Pin that direction
  for (let i = 0; i < 9; i++)
    for (let k = 0; k < 9; k++) a[i * 9 + k] += trace * h[i] * h[k];
  if (!solve(a, b, 9)) return null;
  const next = Float64Array.from(h, (v, i) => v + b[i]),
    n = Math.hypot(...next);
  return n > 1e-12 && next.every(Number.isFinite)
    ? next.map((v) => v / n)
    : null;
}
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Vote = {
  x: number;
  y: number;
  u: number;
  v: number;
  b: number;
  w: number;
};
function votes(m: CourtMaps): Vote[] {
  const all: Vote[] = [];
  for (let gy = 0; gy < m.height; gy++)
    for (let gx = 0; gx < m.width; gx++) {
      const i = gy * m.width + gx;
      let line = 0;
      for (const l of m.lines) line = Math.max(line, l[i]);
      const evidence = Math.max(m.floor[i], line);
      if (evidence < 0.35 || m.spread[i] > 6) continue;
      all.push({
        x: (m.x[i] - CENTER_X) / S,
        y: m.y[i] / S,
        u: (gx + 0.5) / m.width,
        v: (gy + 0.5) / m.width,
        b: Math.max(0.6, m.spread[i]) / S,
        w: evidence / Math.max(0.6, m.spread[i]),
      });
    }
  return all;
}
// Rough views from the coordinate map · Both ends of a full court can appear, so
// the votes explained by one view are removed before searching for the next
function roughViews(m: CourtMaps, seed: number): Float64Array[] {
  const rand = random(seed),
    out: Float64Array[] = [];
  let pool = votes(m);
  const total = pool.reduce((s, v) => s + v.w, 0);
  for (let round = 0; round < 3 && pool.length >= 60; round++) {
    const stride = Math.max(1, pool.length / 420),
      test: Vote[] = [];
    for (let i = rand() * stride; i < pool.length; i += stride)
      test.push(pool[Math.floor(i)]);
    // Confident cells are drawn more often
    const cumulative: number[] = [];
    let sum = 0;
    for (const v of pool) cumulative.push((sum += v.w));
    const draw = () => {
      const t = rand() * sum;
      let lo = 0,
        hi = pool.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] < t) lo = mid + 1;
        else hi = mid;
      }
      return pool[lo];
    };
    let best: number[] | null = null,
      bestScore = 0;
    for (let trial = 0; trial < 700; trial++) {
      const p = [draw(), draw(), draw(), draw()];
      let spreadOut = true;
      for (let i = 0; i < 4 && spreadOut; i++)
        for (let k = i + 1; k < 4; k++)
          if (Math.hypot(p[i].x - p[k].x, p[i].y - p[k].y) < 0.12)
            spreadOut = false;
      if (!spreadOut) continue;
      const h = fourPoint(p.map((q) => [q.x, q.y, q.u, q.v]));
      if (!h) continue;
      const front = h[6] * p[0].x + h[7] * p[0].y + 1,
        d = det(h) * Math.sign(front);
      // A floor seen from above keeps one orientation
      if (!(d < 0)) continue;
      if (
        p.some(
          (q) => Math.sign(h[6] * q.x + h[7] * q.y + 1) !== Math.sign(front),
        )
      )
        continue;
      const inv = inverse(h);
      if (!inv) continue;
      let score = 0;
      for (const v of test) {
        const [x, y] = apply(inv, v.u, v.v),
          e = Math.hypot(x - v.x, y - v.y) / (1.4 * v.b);
        if (e < 1) score += v.w * (1 - e * e);
      }
      if (score > bestScore) {
        bestScore = score;
        best = h;
      }
    }
    if (!best) break;
    const inv0 = inverse(best)!;
    const inlier = (inv: number[], v: Vote, k: number) => {
      const [x, y] = apply(inv, v.u, v.v);
      return Math.hypot(x - v.x, y - v.y) < k * v.b;
    };
    let inside = pool.filter((v) => inlier(inv0, v, 1.6));
    if (inside.length < 30) break;
    let front = inside[0],
      h = normalized(best, front);
    for (let i = 0; h && i < 8; i++) {
      const next = step(
        h,
        inside.flatMap((v) => voteObservations(h!, v, 1)),
        1e-4,
      );
      if (!next) break;
      h = normalized(next, front);
      const inv = h && inverse(h);
      if (!inv) break;
      const again = pool.filter((v) => inlier(inv, v, 1.8));
      if (again.length < 30) break;
      inside = again;
      front = inside[0];
    }
    if (!h) break;
    const share = inside.reduce((s, v) => s + v.w, 0) / total;
    if (share < 0.1) break;
    if (det(h) < 0) out.push(h);
    const used = inverse(h);
    if (!used) break;
    pool = pool.filter((v) => !inlier(used, v, 3));
  }
  return out;
}
function inverse(h: H): number[] | null {
  const [a, b, c, d, e, f, g, k, i] = h;
  const out = [
    e * i - f * k,
    c * k - b * i,
    b * f - c * e,
    f * g - d * i,
    a * i - c * g,
    c * d - a * f,
    d * k - e * g,
    b * g - a * k,
    a * e - b * d,
  ];
  const n = a * out[0] + b * out[3] + c * out[6];
  return Math.abs(n) > 1e-15 && Number.isFinite(n) ? out : null;
}
function voteObservations(h: Float64Array, v: Vote, weight: number) {
  // Court-feet error is turned into image error with the local magnification
  const [u, t, w] = apply(h, v.x, v.y);
  if (!(w > 1e-6)) return [];
  const e = 0.01,
    [ux, tx] = apply(h, v.x + e, v.y),
    [uy, ty] = apply(h, v.x, v.y + e),
    // Standard error of a cell vote along each image axis
    su = Math.max(0.003, (Math.hypot(ux - u, uy - u) / e) * v.b),
    sv = Math.max(0.003, (Math.hypot(tx - t, ty - t) / e) * v.b),
    ru = (v.u - u) / su,
    rv = (v.v - t) / sv,
    robust = 1 / (1 + (ru * ru + rv * rv) / 4);
  return [
    { ...v, nx: 1, ny: 0, w: (weight * robust) / (su * su) },
    { ...v, nx: 0, ny: 1, w: (weight * robust) / (sv * sv) },
  ];
}
type Sample = {
  x: number;
  y: number;
  u: number;
  v: number;
  nx: number;
  ny: number;
  mark: number;
  line: number;
  feet: number; // Court feet per image unit across the line
};
// The far half repeats the near half turned around the centre spot, so a picture
// of the whole court gives twice the paint to match
const marksFor = new Map<CourtType, CourtMark[]>();
function marksOf(type: CourtType) {
  let m = marksFor.get(type);
  if (!m) {
    const near = courtMarks(type),
      full = COURTS[type].length * 2,
      turn = (p: Point) => ({ x: CENTER_X * 2 - p.x, y: full - p.y }),
      far = near
        .filter((k) => k.line !== "half")
        .map((k) => ({
          ...k,
          ...(k.from ? { from: turn(k.from), to: turn(k.to!) } : {}),
          ...(k.center ? { center: turn(k.center) } : {}),
          at: (d: number) => {
            const { point, tangent } = k.at(d);
            return {
              point: turn(point),
              tangent: { x: -tangent.x, y: -tangent.y },
            };
          },
        }));
    marksFor.set(type, (m = [...near, ...far]));
  }
  return m;
}
const nearMarks = (type: CourtType) => courtMarks(type).length;
// Which marking of the near half each far one repeats
const farMarks = (type: CourtType) =>
  courtMarks(type).flatMap((k, i) => (k.line === "half" ? [] : [i]));
// Gap between a predicted floor position and a cell, in either half of the court
function voteGap(v: Vote, x: number, y: number, type?: CourtType) {
  const near = Math.hypot(x - v.x, y - v.y);
  if (!type) return near;
  return Math.min(
    near,
    Math.hypot(x + v.x, y - (COURTS[type].length * 2) / S + v.y),
  );
}
// Evenly spaced positions along every marking that falls inside the picture
function samples(
  h: Float64Array,
  type: CourtType,
  spacing: number,
  aspect: number,
  margin = 0,
  // Past this foreshortening neighbouring lines merge into the horizon
  finest = 0.001,
): Sample[] {
  const out: Sample[] = [];
  marksOf(type).forEach((mark, index) => {
    let lastU = NaN,
      lastV = NaN;
    const stepFeet = 0.25;
    for (let d = 0; d <= mark.length; d += stepFeet) {
      const { point, tangent } = mark.at(d),
        x = (point.x - CENTER_X) / S,
        y = point.y / S,
        [u, v, w] = apply(h, x, y);
      if (
        !(w > 1e-6) ||
        u < -margin ||
        v < -margin ||
        u > 1 + margin ||
        v > aspect + margin
      )
        continue;
      if (Math.hypot(u - lastU, v - lastV) < spacing) continue;
      const e = 0.02,
        [tu, tv] = apply(h, x + tangent.x * e, y + tangent.y * e),
        l = Math.hypot(tu - u, tv - v);
      if (!(l > 1e-9)) continue;
      const nx = -(tv - v) / l,
        ny = (tu - u) / l,
        [au, av] = apply(h, x - tangent.y * e, y + tangent.x * e),
        across = Math.abs((au - u) * nx + (av - v) * ny) / e / S;
      if (across < finest) continue;
      lastU = u;
      lastV = v;
      out.push({
        x,
        y,
        u,
        v,
        nx,
        ny,
        mark: index,
        line: LINE_CLASSES.indexOf(mark.line),
        feet: 1 / across,
      });
    }
  });
  return out;
}
function bilinear(
  map: Float32Array,
  w: number,
  hgt: number,
  x: number,
  y: number,
) {
  const fx = x - 0.5,
    fy = y - 0.5,
    x0 = Math.floor(fx),
    y0 = Math.floor(fy);
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= hgt - 1) {
    const cx = Math.max(0, Math.min(w - 1, Math.round(fx))),
      cy = Math.max(0, Math.min(hgt - 1, Math.round(fy)));
    return x < -0.5 || y < -0.5 || x > w + 0.5 || y > hgt + 0.5
      ? 0
      : map[cy * w + cx];
  }
  const a = fx - x0,
    b = fy - y0,
    i = y0 * w + x0;
  return (
    (map[i] * (1 - a) + map[i + 1] * a) * (1 - b) +
    (map[i + w] * (1 - a) + map[i + w + 1] * a) * b
  );
}
function pullToLines(
  start: Float64Array,
  type: CourtType,
  m: CourtMaps,
  anchorVotes: Vote[],
  reach: number[],
): Float64Array {
  const aspect = m.height / m.width;
  let h = start;
  for (const range of reach) {
    const obs: Observation[] = [],
      marks = samples(h, type, 1 / m.width, aspect, 0.01);
    for (const s of marks) {
      const map = m.lines[s.line];
      let best = 0,
        offset = 0,
        peak = 0;
      for (let d = -range; d <= range; d += 0.5) {
        const value = bilinear(
          map,
          m.width,
          m.height,
          s.u * m.width + s.nx * d,
          s.v * m.width + s.ny * d,
        );
        const weighted = value * (1 - 0.35 * (d / range) ** 2);
        if (weighted > best) {
          best = weighted;
          offset = d;
          peak = value;
        }
      }
      if (peak < 0.2) continue;
      // Refine the peak below half a cell
      const at = (d: number) =>
          bilinear(
            map,
            m.width,
            m.height,
            s.u * m.width + s.nx * d,
            s.v * m.width + s.ny * d,
          ),
        l = at(offset - 0.7),
        r = at(offset + 0.7),
        curvature = l - 2 * peak + r;
      if (curvature < -1e-3)
        offset += Math.max(-0.5, Math.min(0.5, (0.35 * (l - r)) / curvature));
      const d = offset / m.width;
      obs.push({
        x: s.x,
        y: s.y,
        u: s.u + s.nx * d,
        v: s.v + s.ny * d,
        nx: s.nx,
        ny: s.ny,
        w: (peak * m.width * m.width) / (0.3 + (offset * offset) / 4),
      });
    }
    // The coordinate votes keep directions without a visible line in place
    const prior = 0.6 / Math.max(1, anchorVotes.length / 80);
    for (const v of anchorVotes) obs.push(...voteObservations(h, v, prior));
    const next = step(h, obs, 1e-3);
    if (!next || !(det(next) < 0)) break;
    h = next;
  }
  return h;
}
function evaluate(h: Float64Array, type: CourtType, m: CourtMaps, all: Vote[]) {
  const aspect = m.height / m.width,
    list = samples(h, type, 1 / m.width, aspect),
    marks = marksOf(type),
    explained = m.lines.map(() => new Uint8Array(m.width * m.height)),
    perMark = marks.map(() => ({ hit: 0, total: 0 }));
  let hit = 0,
    total = 0;
  for (const s of list) {
    const gx = s.u * m.width,
      gy = s.v * m.width,
      map = m.lines[s.line];
    let value = 0;
    for (let d = -1; d <= 1; d += 0.5)
      value = Math.max(
        value,
        bilinear(map, m.width, m.height, gx + s.nx * d, gy + s.ny * d) *
          (Math.abs(d) > 0.6 ? 0.8 : 1),
      );
    const seen = Math.min(1, value / 0.5),
      // A player standing on a line hides it without contradicting it
      open = bilinear(m.floor, m.width, m.height, gx, gy),
      w = Math.max(seen, 0.25 + 0.75 * open);
    hit += w * seen;
    total += w;
    perMark[s.mark].hit += seen;
    perMark[s.mark].total++;
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const cx = Math.floor(gx) + dx,
          cy = Math.floor(gy) + dy;
        if (cx < 0 || cy < 0 || cx >= m.width || cy >= m.height) continue;
        if (Math.hypot(cx + 0.5 - gx, cy + 0.5 - gy) < 1.9)
          explained[s.line][cy * m.width + cx] = 1;
      }
  }
  let heat = 0,
    covered = 0;
  m.lines.forEach((map, line) => {
    for (let i = 0; i < map.length; i++)
      if (map[i] > 0.35) {
        heat += map[i];
        if (explained[line][i]) covered += map[i];
      }
  });
  const inv = inverse(h);
  let agree = 0,
    voteTotal = 0;
  if (inv)
    for (const v of all) {
      voteTotal += v.w;
      const [x, y] = apply(inv, v.u, v.v);
      if (voteGap(v, x, y, type) < 2.2 * v.b) agree += v.w;
    }
  const precision = total ? hit / total : 0,
    recall = heat ? covered / heat : 0;
  const supportedMarks = perMark.flatMap((p, i) =>
    p.hit >= 5 && p.hit / p.total > 0.3 ? [i] : [],
  );
  // Straight lines along and across the court plus any arc
  const directions = new Set(
    supportedMarks.map((i) =>
      marks[i].center
        ? "arc"
        : Math.abs(marks[i].from!.y - marks[i].to!.y) < 0.01
          ? "across"
          : "along",
    ),
  );
  return {
    precision,
    recall,
    agreement: voteTotal ? agree / voteTotal : 0,
    marks: supportedMarks.length,
    supported: supportedMarks.filter((i) => i < nearMarks(type)),
    beyond: supportedMarks.flatMap((i) => {
      const n = nearMarks(type);
      if (i < n) return marks[i].line === "half" ? [i] : [];
      return [farMarks(type)[i - n]];
    }),
    directions: directions.size,
    hits: hit,
  };
}
const toPhoto = (h: Float64Array, m: CourtMaps): number[] => {
  // Scaled court units and grid-width units back to feet and photo pixels
  const k = m.width * m.cell,
    a = [
      [h[0] / S, h[1] / S, h[2] - (h[0] * CENTER_X) / S],
      [h[3] / S, h[4] / S, h[5] - (h[3] * CENTER_X) / S],
      [h[6] / S, h[7] / S, h[8] - (h[6] * CENTER_X) / S],
    ];
  return [0, 1, 2]
    .map((c) => a[0][c] * k + a[2][c] * m.left)
    .concat([0, 1, 2].map((c) => a[1][c] * k + a[2][c] * m.top))
    .concat(a[2]);
};
// Photo-space helpers for the pixel stage use the picture width as the unit
function fromPhoto(h: number[], width: number): Float64Array | null {
  const out = [
    (h[0] * S) / width,
    (h[1] * S) / width,
    (h[2] + h[0] * CENTER_X) / width,
    (h[3] * S) / width,
    (h[4] * S) / width,
    (h[5] + h[3] * CENTER_X) / width,
    h[6] * S,
    h[7] * S,
    h[8] + h[6] * CENTER_X,
  ];
  const n = Math.hypot(...out);
  return n > 1e-12 && Number.isFinite(n)
    ? Float64Array.from(out, (v) => v / n)
    : null;
}
function fromUnit(h: Float64Array, width: number): number[] {
  return toPhoto(h, { width: 1, cell: width, left: 0, top: 0 } as CourtMaps);
}
type Ridge = { sample: Sample; offset: number; strength: number };
function ridge(p: Pixels, s: Sample, range: number): Ridge | null {
  // Court paint is two inches wide · Compare a candidate stripe with both sides
  const stripe = Math.max(0.6, ((2 / 12 / s.feet) * p.width) / 2),
    side = stripe + Math.max(1.2, stripe * 0.9),
    from = Math.ceil(range + side) + 2,
    n = from * 2 + 1,
    color = new Float32Array(n * 3),
    cx = s.u * p.width,
    cy = s.v * p.width;
  for (let i = 0; i < n; i++) {
    const x = cx + s.nx * (i - from) - 0.5,
      y = cy + s.ny * (i - from) - 0.5,
      x0 = Math.floor(x),
      y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 >= p.width - 1 || y0 >= p.height - 1)
      return null;
    const a = x - x0,
      b = y - y0,
      k = (y0 * p.width + x0) * p.channels,
      row = p.width * p.channels;
    for (let c = 0; c < 3; c++)
      color[i * 3 + c] =
        (p.data[k + c] * (1 - a) + p.data[k + p.channels + c] * a) * (1 - b) +
        (p.data[k + row + c] * (1 - a) + p.data[k + row + p.channels + c] * a) *
          b;
  }
  const value = (d: number, c: number) => {
    const f = Math.max(0, Math.min(n - 1.001, d + from)),
      i = Math.floor(f),
      a = f - i;
    return color[i * 3 + c] * (1 - a) + color[(i + 1) * 3 + c] * a;
  };
  const response = (d: number) => {
    let dot = 0,
      left = 0,
      right = 0;
    for (let c = 0; c < 3; c++) {
      const middle =
          (value(d, c) * 2 +
            value(d - stripe * 0.5, c) +
            value(d + stripe * 0.5, c)) /
          4,
        l = middle - value(d - side, c),
        r = middle - value(d + side, c);
      dot += l * r;
      left += l * l;
      right += r * r;
    }
    return dot > 0 ? Math.sqrt(Math.min(left, right)) : 0;
  };
  let best = 0,
    offset = 0,
    strength = 0;
  for (let d = -range; d <= range; d += 0.5) {
    const r = response(d),
      weighted = r * (1 - 0.4 * (d / range) ** 2);
    if (weighted > best) {
      best = weighted;
      strength = r;
      offset = d;
    }
  }
  if (strength < 9) return null;
  const l = response(offset - 0.5),
    r = response(offset + 0.5),
    curvature = l - 2 * strength + r;
  if (curvature < -1e-3)
    offset += Math.max(-0.4, Math.min(0.4, (0.25 * (l - r)) / curvature));
  return { sample: s, offset, strength };
}
// Pull a fit that is already close onto the painted lines in the photograph
export function sharpen(
  photo: number[],
  type: CourtType,
  pixels: Pixels,
  options: {
    reach?: number;
    keep?: (u: number, v: number, line: number) => number;
  } = {},
): { h: number[]; residual: number; matched: number; share: number } | null {
  const width = pixels.width,
    aspect = pixels.height / width,
    first = fromPhoto(photo, width);
  if (!first) return null;
  let h: Float64Array = first;
  const reach = options.reach ?? Math.max(5, width * 0.008),
    ranges = [1, 1, 0.75, 0.6, 0.45, 0.35, 0.3, 0.3].map((r) =>
      Math.max(2.5, r * reach),
    ),
    // Two inches of paint must cover about a third of a pixel to be found
    finest = Math.max(0.001, 2 / width),
    start = samples(h, type, 6 / width, aspect, 0, finest),
    front = start[0];
  if (start.length < 24) return null;
  let final: Ridge[] = [],
    count = 0;
  for (const range of ranges) {
    const list = samples(
      h,
      type,
      Math.max(4, width / 320) / width,
      aspect,
      0,
      finest,
    );
    count = list.length;
    const found: Ridge[] = [];
    for (const s of list) {
      const keep = options.keep ? options.keep(s.u, s.v / aspect, s.line) : 1;
      if (keep < 0.15) continue;
      const r = ridge(pixels, s, range);
      if (r) found.push(r);
    }
    if (found.length < 16) return null;
    const obs: Observation[] = found.map(({ sample: s, offset, strength }) => {
      const d = offset / width;
      return {
        x: s.x,
        y: s.y,
        u: s.u + s.nx * d,
        v: s.v + s.ny * d,
        nx: s.nx,
        ny: s.ny,
        // Strong paint counts more, and lone distant matches count less
        w:
          (Math.min(1, strength / 40) * width * width) /
          (1 + (offset * offset) / Math.max(1, (range * range) / 9)),
      };
    });
    // Hold the previous fit where no paint is visible
    for (
      let i = 0;
      i < start.length;
      i += Math.max(1, Math.floor(start.length / 40))
    ) {
      const s = start[i],
        [u, v, w] = apply(first, s.x, s.y);
      if (!(w > 1e-6)) continue;
      const weight =
        (0.02 * found.length * width * width) / 40 / (reach * reach);
      obs.push({ x: s.x, y: s.y, u, v, nx: 1, ny: 0, w: weight });
      obs.push({ x: s.x, y: s.y, u, v, nx: 0, ny: 1, w: weight });
    }
    const next = step(h, obs, 1e-4);
    if (!next || !(det(next) < 0)) return null;
    const again = normalized(next, { x: front.x, y: front.y });
    if (!again) return null;
    h = again;
    final = found;
  }
  // Reject a sharpened fit that wandered away from the view it started from
  let moved = 0;
  for (const s of start) {
    const [u, v] = apply(h, s.x, s.y);
    moved += Math.hypot(u - s.u, v - s.v) ** 2;
  }
  moved = Math.sqrt(moved / start.length) * width;
  if (!(moved < reach * 2.2)) return null;
  const near = final
    .map((r) => {
      const { sample: s } = r,
        [u, v] = apply(h, s.x, s.y);
      return (
        (s.u + (s.nx * r.offset) / width - u) * s.nx +
        (s.v + (s.ny * r.offset) / width - v) * s.ny
      );
    })
    .map((d) => d * width)
    .filter((d) => Math.abs(d) < 3);
  if (near.length < 14) return null;
  return {
    h: fromUnit(h, width),
    residual: Math.sqrt(near.reduce((s, d) => s + d * d, 0) / near.length),
    matched: near.length,
    share: near.length / Math.max(1, count),
  };
}
export function fitCourt(
  m: CourtMaps,
  pixels?: Pixels,
  only?: CourtType,
): CourtFit[] {
  const all = votes(m),
    fits: (CourtFit & { rough: number })[] = [],
    keepVotes: Vote[] = [];
  const stride = Math.max(1, all.length / 240);
  for (let i = 0; i < all.length; i += stride)
    keepVotes.push(all[Math.floor(i)]);
  roughViews(m, 0x51ed27).forEach((view, rough) => {
    const inv = inverse(view);
    if (!inv) return;
    const mine = keepVotes.filter((v) => {
      const [x, y] = apply(inv, v.u, v.v);
      return Math.hypot(x - v.x, y - v.y) < 3 * v.b;
    });
    for (const type of only ? [only] : COURT_TYPES) {
      const h = pullToLines(
          view,
          type,
          m,
          mine,
          [5, 5, 4, 3, 3, 2, 2, 1.5, 1.5, 1.5],
        ),
        e = evaluate(h, type, m, all);
      const f =
        e.precision + e.recall
          ? (2 * e.precision * e.recall) / (e.precision + e.recall)
          : 0;
      fits.push({
        court: type,
        h: toPhoto(h, m),
        precision: e.precision,
        recall: e.recall,
        agreement: e.agreement,
        marks: e.marks,
        supported: e.supported,
        beyond: e.beyond,
        directions: e.directions,
        score: f,
        residual: m.cell,
        sharpened: false,
        rough,
      });
    }
  });
  // Both ends of a full court score alike · The end seen better comes first
  const value = (f: (typeof fits)[number]) => f.score - 0.03 * f.rough;
  fits.sort((a, b) => value(b) - value(a));
  // The best view of each court type, most convincing first
  const best = fits.filter(
    (f, i) =>
      f.score > fits[0].score - 0.15 &&
      fits.findIndex((g) => g.court === f.court) === i,
  );
  for (const fit of best) {
    if (!pixels) break;
    const sharp = sharpen(fit.h, fit.court, pixels, {
      reach: Math.max(4, m.cell * 1.6),
      keep: (u, v, line) => {
        const gx = (u * pixels.width - m.left) / m.cell,
          gy = (v * pixels.height - m.top) / m.cell;
        return bilinear(m.lines[line], m.width, m.height, gx, gy);
      },
    });
    if (!sharp) continue;
    fit.h = sharp.h;
    fit.residual = sharp.residual;
    fit.sharpened = true;
  }
  return best.map(({ rough: _rough, ...fit }) => fit);
}
// Paint near the other basket, not only the midcourt lines both halves share
export function showsOtherHalf(fit: CourtFit) {
  const marks = courtMarks(fit.court),
    basket = fit.beyond.filter(
      (i) => !["half", "center", "sideline"].includes(marks[i].line),
    );
  return fit.beyond.length >= 4 && basket.length >= 2;
}
// The same view described from the other basket
export function turnFit(fit: CourtFit): CourtFit {
  const [a, b, c, d, e, f, g, h, i] = fit.h,
    length = COURTS[fit.court].length * 2,
    turned = (p: number, q: number, r: number) =>
      [-p, -q, r + p * CENTER_X * 2 + q * length] as const;
  return {
    ...fit,
    h: [...turned(a, b, c), ...turned(d, e, f), ...turned(g, h, i)],
    supported: fit.beyond,
    beyond: fit.supported,
  };
}
export function courtLabel(type: CourtType) {
  return COURTS[type].label;
}
