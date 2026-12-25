// Runs the court network over a picture and returns the best floor view
// The same code runs in the browser worker and in the offline evaluation
import { CENTER_X, COURTS, LINE_CLASSES, type CourtType } from "./courts.ts";
import {
  fitCourt,
  type CourtFit,
  type CourtMaps,
  type Pixels,
} from "./courtFit.ts";
import { fitLevel } from "./autoAnchors.ts";

export const NET_CHANNELS = LINE_CLASSES.length + 4;
export type Window = {
  left: number;
  top: number;
  width: number;
  height: number;
};
export type NetInput = { data: Float32Array; width: number; height: number };
export type NetRun = (input: NetInput) => Promise<Float32Array>;
const LONG_SIDE = 512;

// Area averaging when shrinking and linear blending when enlarging
export function resample(
  source: Pixels,
  window: Window,
  width: number,
  height: number,
  paddedWidth = width,
  paddedHeight = height,
): Float32Array {
  const plane = paddedWidth * paddedHeight,
    out = new Float32Array(plane * 3).fill(114 / 255);
  const axis = (from: number, size: number, count: number, limit: number) => {
    const scale = size / count,
      reach = Math.max(1, scale);
    return Array.from({ length: count }, (_, i) => {
      const center = from + (i + 0.5) * scale - 0.5,
        first = Math.max(0, Math.ceil(center - reach)),
        last = Math.min(limit - 1, Math.floor(center + reach));
      const weights: number[] = [];
      let total = 0;
      for (let k = first; k <= last; k++) {
        const w = Math.max(0, 1 - Math.abs(k - center) / reach);
        weights.push(w);
        total += w;
      }
      return total > 0
        ? { first, weights: weights.map((w) => w / total) }
        : {
            first: Math.max(0, Math.min(limit - 1, Math.round(center))),
            weights: [1],
          };
    });
  };
  const columns = axis(window.left, window.width, width, source.width),
    rows = axis(window.top, window.height, height, source.height),
    { data, channels } = source,
    // Horizontal pass first · Only the rows a later step reads are computed
    lines = new Map<number, Float32Array>();
  const line = (y: number) => {
    let row = lines.get(y);
    if (row) return row;
    row = new Float32Array(width * 3);
    for (let x = 0; x < width; x++) {
      const { first, weights } = columns[x];
      let r = 0,
        g = 0,
        b = 0;
      for (let k = 0; k < weights.length; k++) {
        const at = (y * source.width + first + k) * channels,
          w = weights[k];
        r += data[at] * w;
        g += data[at + 1] * w;
        b += data[at + 2] * w;
      }
      row[x * 3] = r;
      row[x * 3 + 1] = g;
      row[x * 3 + 2] = b;
    }
    lines.set(y, row);
    return row;
  };
  for (let y = 0; y < height; y++) {
    const { first, weights } = rows[y];
    for (const key of lines.keys()) if (key < first) lines.delete(key);
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 3; c++) out[c * plane + y * paddedWidth + x] = 0;
    for (let k = 0; k < weights.length; k++) {
      const row = line(first + k),
        w = weights[k] / 255;
      for (let x = 0; x < width; x++)
        for (let c = 0; c < 3; c++)
          out[c * plane + y * paddedWidth + x] += row[x * 3 + c] * w;
    }
  }
  return out;
}
async function look(
  pixels: Pixels,
  window: Window,
  longSide: number,
  run: NetRun,
): Promise<CourtMaps> {
  const scale = longSide / Math.max(window.width, window.height),
    w = Math.max(32, Math.round(window.width * scale)),
    h = Math.max(32, Math.round(window.height * scale)),
    pw = Math.ceil(w / 32) * 32,
    ph = Math.ceil(h / 32) * 32,
    raw = await run({
      data: resample(pixels, window, w, h, pw, ph),
      width: pw,
      height: ph,
    }),
    gw = pw / 4,
    gh = ph / 4,
    n = gw * gh;
  if (raw.length !== n * NET_CHANNELS || !raw.every(Number.isFinite))
    throw Error("Invalid court predictions · Retry or align by hand");
  const channel = (k: number) => raw.subarray(k * n, (k + 1) * n),
    chance = (k: number) => channel(k).map((v) => 1 / (1 + Math.exp(-v))),
    lines = LINE_CLASSES.length;
  // Padding holds no picture, so nothing found there counts
  const maps: CourtMaps = {
    width: gw,
    height: gh,
    floor: chance(0),
    lines: LINE_CLASSES.map((_, k) => chance(k + 1)),
    x: channel(lines + 1).map((v) => v * 25 + CENTER_X),
    y: channel(lines + 2).map((v) => v * 25),
    spread: channel(lines + 3).map(
      (v) => Math.exp(Math.max(-5, Math.min(2, v))) * 25,
    ),
    cell: (4 * window.width) / w,
    left: window.left,
    top: window.top,
  };
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++)
      if (x * 4 >= w || y * 4 >= h) {
        const i = y * gw + x;
        maps.floor[i] = 0;
        for (const l of maps.lines) l[i] = 0;
      }
  return maps;
}
// The part of the picture holding court, grown a little on every side
export function courtWindow(m: CourtMaps, pixels: Pixels): Window | null {
  const columns = new Float32Array(m.width),
    rows = new Float32Array(m.height);
  let total = 0;
  for (let y = 0; y < m.height; y++)
    for (let x = 0; x < m.width; x++) {
      const i = y * m.width + x;
      let v = m.floor[i];
      for (const l of m.lines) v = Math.max(v, l[i]);
      if (v < 0.4) continue;
      columns[x] += v;
      rows[y] += v;
      total += v;
    }
  if (total < 40) return null;
  const range = (a: Float32Array) => {
    let sum = 0,
      from = 0,
      to = a.length;
    for (let i = 0; i < a.length; i++) {
      if (sum <= total * 0.01) from = i;
      sum += a[i];
      if (sum >= total * 0.99) {
        to = i + 1;
        break;
      }
    }
    return [from, to];
  };
  const [x0, x1] = range(columns),
    [y0, y1] = range(rows),
    grow = 0.06 * Math.max(x1 - x0, y1 - y0),
    left = Math.max(0, m.left + (x0 - grow) * m.cell),
    top = Math.max(0, m.top + (y0 - grow) * m.cell),
    right = Math.min(pixels.width, m.left + (x1 + grow) * m.cell),
    bottom = Math.min(pixels.height, m.top + (y1 + grow) * m.cell);
  return right - left > 48 && bottom - top > 32
    ? { left, top, width: right - left, height: bottom - top }
    : null;
}
/** How much court floor the network saw around someone's feet, from 0 to 1 */
export function floorNear(
  views: CourtMaps[],
  foot: { x: number; y: number }, // Photo pixels
  height: number, // The person's height in photo pixels
) {
  let best = 0;
  for (const m of views) {
    const seen: number[] = [];
    for (let down = -3; down <= 5; down++)
      for (let side = -6; side <= 6; side++) {
        const x = Math.round(
            (foot.x + side * 0.05 * height - m.left) / m.cell - 0.5,
          ),
          y = Math.round(
            (foot.y + down * 0.02 * height - m.top) / m.cell - 0.5,
          );
        if (x >= 0 && y >= 0 && x < m.width && y < m.height)
          seen.push(m.floor[y * m.width + x]);
      }
    // Shoes and shadows hide part of the floor, so most of it is enough
    seen.sort((a, b) => a - b);
    best = Math.max(best, seen[Math.floor(seen.length * 0.7)] ?? 0);
  }
  return best;
}
// Where people on the court can appear · The visible floor plus a body's height
export function courtArea(fit: CourtFit, pixels: Pixels): Window | null {
  const xs: number[] = [],
    ys: number[] = [],
    c = COURTS[fit.court];
  for (let x = -c.width / 2; x <= c.width / 2; x += 2.5)
    for (let y = 0; y <= c.length; y += 2.5) {
      const px = CENTER_X + x,
        w = fit.h[6] * px + fit.h[7] * y + fit.h[8];
      if (!(w > 1e-9)) continue;
      const u = (fit.h[0] * px + fit.h[1] * y + fit.h[2]) / w,
        v = (fit.h[3] * px + fit.h[4] * y + fit.h[5]) / w;
      if (u < 0 || v < 0 || u > pixels.width || v > pixels.height) continue;
      xs.push(u);
      ys.push(v);
    }
  if (xs.length < 6) return null;
  const left = Math.min(...xs),
    right = Math.max(...xs),
    bottom = Math.min(pixels.height, Math.max(...ys) + pixels.height * 0.03),
    top = Math.max(0, Math.min(...ys) - (right - left) * 0.12);
  return right - left > 48 && bottom - top > 48
    ? { left, top, width: right - left, height: bottom - top }
    : null;
}
export type CourtSearch = {
  fit: CourtFit | null;
  close: CourtType | null; // Another court type that explains the lines as well
  looks: number;
  views: CourtMaps[]; // What the network saw, from the widest look to the closest
};
const rank = { strong: 3, fair: 2, weak: 1 } as const;
// NBA and FIBA courts differ by about 2% · A near tie goes to the common one,
// and the page names the other
const typeBonus = (type: CourtType, likely?: CourtType) =>
  likely ? (type === likely ? 0.04 : 0) : type === "nba" ? 0.012 : 0;
const worth = (f: CourtFit, likely?: CourtType) => {
  const level = fitLevel(f);
  return (
    (level ? rank[level] : 0) * 0.15 +
    f.score +
    Math.min(f.marks, 8) * 0.01 +
    typeBonus(f.court, likely)
  );
};
export async function searchCourt(
  pixels: Pixels,
  run: NetRun,
  only?: CourtType,
  likely?: CourtType,
): Promise<CourtSearch> {
  const whole = { left: 0, top: 0, width: pixels.width, height: pixels.height },
    found: CourtFit[] = [];
  const first = await look(pixels, whole, LONG_SIDE, run);
  found.push(...fitCourt(first, pixels, only));
  const views = [first];
  const window = courtWindow(first, pixels),
    strong = found[0] && fitLevel(found[0]) === "strong";
  // A closer look helps when the court fills only part of the picture
  if (
    window &&
    Math.max(window.width, window.height) <
      (strong ? 0.6 : 0.8) * Math.max(pixels.width, pixels.height)
  ) {
    const second = await look(pixels, window, LONG_SIDE, run);
    found.push(...fitCourt(second, pixels, only));
    views.push(second);
  }
  found.sort((a, b) => worth(b, likely) - worth(a, likely));
  const best = found[0];
  if (!best || !fitLevel(best))
    return { fit: null, close: null, looks: views.length, views };
  const rival = found.find((f) => f.court !== best.court);
  return {
    fit: best,
    close:
      rival &&
      fitLevel(rival) &&
      worth(best, likely) - worth(rival, likely) < 0.02
        ? rival.court
        : null,
    looks: views.length,
    views,
  };
}
