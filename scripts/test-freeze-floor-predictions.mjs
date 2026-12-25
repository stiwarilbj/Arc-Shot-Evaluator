import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createContext, Script } from "node:vm";
import * as autoAnchors from "../frontend/src/features/freezeFloor/autoAnchors.ts";
import * as courts from "../frontend/src/features/freezeFloor/courts.ts";
import * as courtFit from "../frontend/src/features/freezeFloor/courtFit.ts";
import * as courtSearch from "../frontend/src/features/freezeFloor/courtSearch.ts";
import * as geometry from "../frontend/src/features/freezeFloor/geometry.ts";
import * as people from "../frontend/src/features/freezeFloor/people.ts";
import { COURT_MODEL, PERSON_MODEL, PLAYER_MODEL } from "../frontend/src/features/freezeFloor/model.ts";
import { courtSpot, loadPlayerLabels, placeLabels, playerSpot, savePlayerLabels } from "../frontend/src/features/freezeFloor/playerLabels.ts";
import { newProject, validateProject, validResponse } from "../frontend/src/features/freezeFloor/types.ts";

const { COURTS, COURT_TYPES, LINE_CLASSES, CENTER_X, courtMarks } = courts;
const { fitCourt } = courtFit;
const { NET_CHANNELS, resample, searchCourt, courtWindow, courtArea, floorNear } = courtSearch;
const { anchorsFromFit, fitLevel, snapToPaint } = autoAnchors;
const { align, alignProject, invert, project, LANDMARKS, landmarksFor, readFloor } = geometry;
const near = (a, b, t, what) => assert.ok(Math.abs(a - b) <= t, `${what ?? ""} ${a} is not within ${t} of ${b}`);

// A camera above the floor · Court feet to photo pixels, as a real lens sees them
function camera({ eye, look, focal, width = 1280, height = 720 }) {
  const minus = (a, b) => a.map((v, i) => v - b[i]),
    cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    unit = (a) => a.map((v) => v / Math.hypot(...a)),
    forward = unit(minus(look, eye)),
    // Court x and y with the height pointing up form a left-handed frame
    right = unit(cross([0, 0, 1], forward)),
    down = unit(cross(right, forward).map((v) => -v)),
    row = (axis) => [axis[0], axis[1], -(axis[0] * eye[0] + axis[1] * eye[1] + axis[2] * eye[2])],
    r = row(right), d = row(down), f = row(forward);
  return [
    ...r.map((v, i) => v * focal * width + (f[i] * width) / 2),
    ...d.map((v, i) => v * focal * width + (f[i] * height) / 2),
    ...f,
  ];
}
const place = (h, x, y) => {
  const w = h[6] * x + h[7] * y + h[8];
  return w > 1e-6 ? [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w] : null;
};
// What a perfect court network would report for a known camera
function maps(h, type, width, height, long = 448) {
  const scale = long / Math.max(width, height),
    gw = Math.ceil((width * scale) / 32) * 8,
    gh = Math.ceil((height * scale) / 32) * 8,
    cell = 4 / scale,
    n = gw * gh,
    floor = new Float32Array(n), x = new Float32Array(n), y = new Float32Array(n),
    spread = new Float32Array(n).fill(40),
    lines = LINE_CLASSES.map(() => new Float32Array(n)),
    inverse = invert(h), c = COURTS[type];
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      const i = gy * gw + gx, u = (gx + 0.5) * cell, v = (gy + 0.5) * cell,
        p = project(inverse, { x: u, y: v });
      if (!p || u > width || v > height || h[6] * p.x + h[7] * p.y + h[8] <= 0) continue;
      const far = p.y > c.length, q = far ? { x: 50 - p.x, y: 2 * c.length - p.y } : p;
      x[i] = q.x;
      y[i] = q.y;
      if (Math.abs(q.x - CENTER_X) <= c.width / 2 && q.y >= 0) {
        floor[i] = 0.98;
        spread[i] = 0.6;
      }
    }
  for (const mark of courtMarks(type))
    for (let d = 0; d <= mark.length; d += 0.1) {
      const { point } = mark.at(d);
      for (const [px, py] of [[point.x, point.y], [50 - point.x, 2 * c.length - point.y]]) {
        const at = place(h, px, py);
        if (!at || at[0] > width || at[1] > height) continue;
        const cx = at[0] / cell, cy = at[1] / cell, map = lines[LINE_CLASSES.indexOf(mark.line)];
        for (let gy = Math.floor(cy) - 2; gy <= cy + 2; gy++)
          for (let gx = Math.floor(cx) - 2; gx <= cx + 2; gx++) {
            if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
            const r = Math.hypot(gx + 0.5 - cx, gy + 0.5 - cy), i = gy * gw + gx;
            map[i] = Math.max(map[i], Math.exp(-(r * r) / 1.125));
          }
      }
    }
  return { width: gw, height: gh, floor, lines, x, y, spread, cell, left: 0, top: 0 };
}
// The same picture as raw network output
function raw(m) {
  const n = m.width * m.height, out = new Float32Array(n * NET_CHANNELS),
    logit = (p) => Math.log(Math.max(1e-4, Math.min(1 - 1e-4, p)) / (1 - Math.max(1e-4, Math.min(1 - 1e-4, p))));
  out.set(m.floor.map(logit), 0);
  m.lines.forEach((l, k) => out.set(l.map(logit), n * (k + 1)));
  out.set(m.x.map((v) => (v - 25) / 25), n * 10);
  out.set(m.y.map((v) => v / 25), n * 11);
  out.set(m.spread.map((v) => Math.log(v / 25)), n * 12);
  return out;
}
// Typical distance in feet between two views over the visible near half
function gap(found, truth, type, width, height) {
  const inverse = invert(found), errors = [];
  for (let x = -22; x <= 22; x += 4)
    for (let y = 1; y <= 40; y += 4) {
      const at = place(truth, 25 + x, y);
      if (!at || at[0] < 0 || at[1] < 0 || at[0] > width || at[1] > height) continue;
      const p = project(inverse, { x: at[0], y: at[1] }), L = COURTS[type].length;
      errors.push(Math.min(Math.hypot(p.x - 25 - x, p.y - y), Math.hypot(25 - p.x - x, 2 * L - p.y - y)));
    }
  errors.sort((a, b) => a - b);
  assert.ok(errors.length > 8, "the test camera must see the floor");
  return errors[Math.floor(errors.length / 2)];
}
const VIEWS = {
  "sideline broadcast": { eye: [-45, 30, 26], look: [22, 21, 0], focal: 0.95 },
  "behind the baseline": { eye: [38, -32, 15], look: [24, 16, 0], focal: 0.85 },
  "upper stands corner": { eye: [105, 75, 55], look: [24, 22, 0], focal: 1.5 },
};
for (const type of COURT_TYPES)
  for (const [name, view] of Object.entries(VIEWS)) {
    const h = camera(view), fits = fitCourt(maps(h, type, 1280, 720)), best = fits[0];
    assert.ok(best, `${type} · ${name} has no fit`);
    assert.equal(best.court, type, `${name} · court type`);
    assert.ok(best.score > 0.9, `${type} · ${name} score ${best.score}`);
    near(gap(best.h, h, type, 1280, 720), 0, 0.6, `${type} · ${name}`);
  }
// A picked court type is the only one tried
{
  const h = camera(VIEWS["sideline broadcast"]);
  assert.ok(fitCourt(maps(h, "nba", 1280, 720), undefined, "fiba").every((f) => f.court === "fiba"));
}
// Nothing on the floor means nothing is offered
{
  const blank = maps(camera(VIEWS["sideline broadcast"]), "nba", 1280, 720);
  blank.floor.fill(0.02);
  blank.lines.forEach((l) => l.fill(0.02));
  assert.deepEqual(fitCourt(blank), []);
  assert.equal(courtWindow(blank, { width: 1280, height: 720 }), null);
}
// Real paint in the pixels pulls a rough view onto the lines
function painted(h, type, width, height) {
  const data = new Uint8ClampedArray(width * height * 4), inverse = invert(h), c = COURTS[type], marks = courtMarks(type);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, p = project(inverse, { x: x + 0.5, y: y + 0.5 });
      let paint = 0;
      if (p && h[6] * p.x + h[7] * p.y + h[8] > 0) {
        const q = project(inverse, { x: x + 1.5, y: y + 0.5 }), r = project(inverse, { x: x + 0.5, y: y + 1.5 }),
          blur = Math.max(0.02, Math.hypot(q.x - p.x, q.y - p.y, r.x - p.x, r.y - p.y) / 2);
        for (const m of marks) {
          let away;
          if (m.center) {
            const a = Math.atan2(p.y - m.center.y, p.x - m.center.x), full = m.end - m.start > 6;
            if (!full && ![a, a + Math.PI * 2].some((t) => t >= m.start && t <= m.end)) continue;
            away = Math.abs(Math.hypot(p.x - m.center.x, p.y - m.center.y) - m.radius);
          } else {
            const t = ((p.x - m.from.x) * (m.to.x - m.from.x) + (p.y - m.from.y) * (m.to.y - m.from.y)) / m.length;
            if (t < 0 || t > m.length) continue;
            const at = m.at(t).point;
            away = Math.hypot(p.x - at.x, p.y - at.y);
          }
          paint = Math.max(paint, Math.min(1, Math.max(0, (1 / 12 - away) / blur + 0.5)));
        }
        if (Math.abs(p.x - 25) > c.width / 2 + 6 || p.y < -6) paint = 0;
      }
      data[i] = 176 + 74 * paint;
      data[i + 1] = 126 + 124 * paint;
      data[i + 2] = 74 + 176 * paint;
      data[i + 3] = 255;
    }
  return { data, width, height, channels: 4 };
}
{
  const h = camera({ ...VIEWS["behind the baseline"], width: 960, height: 540 }), pixels = painted(h, "nba", 960, 540),
    rough = camera({ eye: [38.6, -32.5, 15.3], look: [24.2, 16.1, 0], focal: 0.855, width: 960, height: 540 }),
    before = gap(rough, h, "nba", 960, 540), sharp = courtFit.sharpen(rough, "nba", pixels, { reach: 12 });
  assert.ok(sharp, "visible paint must be found");
  const after = gap(sharp.h, h, "nba", 960, 540);
  assert.ok(after < 0.12 && after < before / 2, `sharpening went from ${before} to ${after} feet`);
  // The manual button does the same to placed landmarks and never invents them
  const scale = (m) => m.map((v, i) => v / (i < 3 ? 960 : i < 6 ? 540 : 1)),
    anchors = landmarksFor("nba").flatMap((l) => {
      const at = place(rough, l.court.x, l.court.y);
      return at && at[0] > 0 && at[1] > 0 && at[0] < 960 && at[1] < 540
        ? [{ id: l.id, landmark: l.id, image: { x: at[0] / 960, y: at[1] / 540 }, enabled: true, origin: "manual", confidence: 1 }]
        : [];
    }),
    p = { ...newProject(960, 540, "Snap"), anchors, court: "nba" },
    frozen = structuredClone(p),
    snapped = snapToPaint(p, alignProject(p).h, pixels);
  assert.ok(snapped);
  assert.deepEqual(p, frozen, "snapping does not change the project it was given");
  assert.ok(snapped.anchors.every((a) => a.origin === "manual" && anchors.some((b) => b.id === a.id)));
  const again = alignProject({ ...p, anchors: snapped.anchors });
  near(gap(again.h.map((v, i) => v * (i < 3 ? 960 : i < 6 ? 540 : 1)), h, "nba", 960, 540), 0, 0.12, "snapped landmarks");
  assert.equal(snapToPaint(p, scale(rough), { ...pixels, data: new Uint8ClampedArray(960 * 540 * 4).fill(120) }), null,
    "a floor without paint leaves the landmarks alone");
}
// Automatic landmarks reproduce the fitted view inside the same alignment code
for (const type of COURT_TYPES) {
  const h = camera(VIEWS["sideline broadcast"]), fit = fitCourt(maps(h, type, 1280, 720), undefined, type)[0],
    anchors = anchorsFromFit(fit, 1280, 720),
    p = { ...newProject(1280, 720, "Automatic"), anchors, court: type };
  assert.ok(anchors.length >= 6 && anchors.length <= 40);
  assert.ok(validateProject(p), `${type} landmarks must be storable`);
  assert.ok(anchors.every((a) => a.origin === "model" && a.enabled && a.error >= 0));
  const alignment = alignProject(p);
  assert.equal(alignment.status, "review", "automatic alignments always need a person");
  assert.equal(alignment.rejected.length, 0);
  assert.ok(alignment.rms > 0, "agreement between fitted landmarks is not reported as zero error");
  near(gap(alignment.h.map((v, i) => v * (i < 3 ? 1280 : i < 6 ? 720 : 1)), h, type, 1280, 720), 0, 0.7, type);
}
{
  // Court evidence decides the level, never the score alone
  const fit = { court: "nba", h: [], score: 0.95, precision: 1, recall: 1, agreement: 0.9, marks: 8, supported: [], beyond: [], directions: 3, residual: 1, sharpened: true };
  assert.equal(fitLevel(fit), "strong");
  assert.equal(fitLevel({ ...fit, directions: 1 }), null);
  assert.equal(fitLevel({ ...fit, marks: 5 }), "fair", "a high score on a few lines is not a strong match");
  assert.equal(fitLevel({ ...fit, marks: 4 }), null);
  assert.equal(fitLevel({ ...fit, score: 0.66 }), "weak");
  assert.equal(fitLevel({ ...fit, score: 0.6 }), null, "scattered lines are not offered as a court");
  assert.equal(fitLevel({ ...fit, score: 0.2 }), null);
  assert.notEqual(fitLevel({ ...fit, sharpened: false }), "strong");
}
assert.equal(readFloor({ x: 25, y: 7 }).zone, "Restricted area");
assert.equal(readFloor({ x: 25, y: 14 }).zone, "Paint");
assert.equal(readFloor({ x: 25, y: 24 }).zone, "Mid-range");
assert.equal(readFloor({ x: 1, y: 5 }).zone, "Corner three");
assert.equal(readFloor({ x: 25, y: 33 }).zone, "Above-the-arc three");
assert.equal(readFloor({ x: 25, y: 26 }, "high-school").zone, "Above-the-arc three");
assert.equal(readFloor({ x: -3, y: 26 }).zone, "Out of bounds");
near(readFloor({ x: 25, y: 19 }).hoop, 13.75, 1e-9);

// Player labels name the spot, left and right as seen facing the basket
for (const [x, y, spot, type] of [
  [25, 7, "Restricted area"], [25, 14, "Paint"], [25, 20.5, "Free-throw line"], [25, 25, "High post"],
  [17, 19.5, "Left elbow"], [33.5, 18, "Right elbow"], [9, 12, "Left mid-range"], [42, 14, "Right mid-range"],
  [8, 5, "Left baseline"], [41, 3, "Right baseline"], [1, 5, "Left corner"], [49, 9, "Right corner"],
  [5, 22, "Left wing"], [44, 25, "Right wing"], [25, 31, "Top of the key"], [25, 40, "Near half court"],
  [25, 49, "Near half court"], [25, 60, "Other half"], [-2, 20, "Left sideline"], [52, 20, "Right sideline"],
  [25, -2, "Baseline"], [25, -9, "Off the court"], [70, 20, "Off the court"], [70, 60, "Off the court"],
  [25, 26, "Top of the key", "high-school"], [2.5, 4, "Left corner", "fiba"],
]) assert.equal(courtSpot({ x, y }, type), spot, `${type ?? "nba"} ${x}, ${y}`);
for (const type of COURT_TYPES)
  for (let x = -8; x <= 58; x += 2)
    for (let y = -8; y <= 60; y += 2) assert.ok(courtSpot({ x, y }, type).length <= 16, type);
{
  // The spot needs a court, the number needs a confirmed overlay, and both need planted feet
  const h = [0.02, 0, 0, 0, 1 / 47, 0, 0, 0, 1];
  const ready = { h, inverse: invert(h), status: "ready", court: "nba", hull: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }, { x: 0, y: 30 }] };
  const at = (x, y, status = "uncertain") => ({ image: { x: x / 50, y: y / 47 }, status });
  const corner = at(1, 5.25);
  assert.deepEqual(playerSpot({ units: "ft" }, ready, corner), { spot: "Left corner", distance: "24 ft", sure: true });
  assert.deepEqual(playerSpot({ units: "m" }, ready, corner), { spot: "Left corner", distance: "7.3 m", sure: true });
  assert.deepEqual(playerSpot({ units: "ft" }, { ...ready, status: "review" }, corner), { spot: "Left corner", distance: null, sure: true });
  for (const status of ["hidden", "airborne"])
    assert.deepEqual(playerSpot({ units: "ft" }, ready, at(1, 5.25, status)), { spot: "Left corner", distance: null, sure: false });
  assert.deepEqual(playerSpot({ units: "ft" }, ready, at(25, 40)), { spot: "Near half court", distance: null, sure: false });
  assert.deepEqual(playerSpot({ units: "ft" }, { ...ready, h: null, inverse: null }, corner), { spot: null, distance: null, sure: false });
}
{
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const bounds = { w: 800, h: 450 }, label = { w: 130, h: 19 };
  // A lone player's label sits centred right above the head
  const lone = placeLabels([{ id: "a", body: { x: 300, y: 200, w: 40, h: 100 }, ...label }], bounds, 6).get("a");
  assert.deepEqual(lone, { x: 255, y: 175, ...label });
  // Ten bunched players, some at the edges, all keep a readable label in the picture
  const crowd = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), body: { x: i < 2 ? i * 762 : 280 + (i % 4) * 34, y: i < 2 ? 2 : 170 + Math.floor(i / 4) * 30, w: 36, h: 95 }, ...label,
  }));
  const placed = [...placeLabels(crowd, bounds, 6)];
  assert.equal(placed.length, 10);
  for (const [id, rect] of placed) {
    assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= 800 && rect.y + rect.h <= 450, id);
    for (const [other, b] of placed) if (id < other) assert.ok(!hit(rect, b), `labels ${id} and ${other} overlap`);
  }
  assert.deepEqual([...placeLabels(crowd, bounds, 6)], placed, "the same frame always gives the same labels");
  // Written distances are left uncovered
  const written = { x: 250, y: 170, w: 140, h: 30, weight: 100 };
  assert.ok(!hit(placeLabels([{ id: "a", body: { x: 300, y: 200, w: 40, h: 100 }, ...label }], bounds, 6, [written]).get("a"), written));
}
{
  // The choice survives a visit, and blocked storage never breaks it
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  assert.equal(loadPlayerLabels(), true, "labels start on");
  savePlayerLabels(false);
  assert.equal(loadPlayerLabels(), false);
  savePlayerLabels(true);
  assert.equal(loadPlayerLabels(), true);
  assert.equal(store.size, 0);
  const blocked = () => { throw Error("blocked"); };
  globalThis.localStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
  assert.equal(loadPlayerLabels(), true);
  savePlayerLabels(false);
  delete globalThis.localStorage;
}

// Resampling keeps colour, order, and padding
{
  const data = new Uint8ClampedArray(8 * 4 * 4);
  for (let i = 0; i < 32; i++) data.set([i % 8 < 4 ? 255 : 0, 51, 102, 255], i * 4);
  const out = resample({ data, width: 8, height: 4, channels: 4 }, { left: 0, top: 0, width: 8, height: 4 }, 4, 2, 6, 3);
  assert.equal(out.length, 6 * 3 * 3);
  near(out[0], 1, 1e-6);
  near(out[3], 0, 1e-6);
  near(out[18], 0.2, 1e-6);
  near(out[36], 0.4, 1e-6);
  near(out[4], 114 / 255, 1e-6, "padding");
  near(out[12], 114 / 255, 1e-6, "padding");
}
// A court filling part of the picture gets a second, closer look
{
  const inner = camera({ ...VIEWS["sideline broadcast"], width: 640, height: 360 }),
    shifted = inner.map((v, i) => (i < 3 ? v + 700 * inner[i + 6] : i < 6 ? v + 500 * inner[i + 3] : v)),
    pixels = { data: new Uint8ClampedArray(1600 * 1000 * 4).fill(90), width: 1600, height: 1000, channels: 4 },
    looks = [];
  // Only the part of the picture inside the small frame shows any court
  const whole = maps(shifted, "ncaa", 1600, 1000, 512);
  for (let i = 0; i < whole.floor.length; i++) {
    const x = ((i % whole.width) + 0.5) * whole.cell, y = (Math.floor(i / whole.width) + 0.5) * whole.cell;
    if (x > 700 && x < 1340 && y > 500 && y < 860) continue;
    whole.floor[i] = 0;
    whole.spread[i] = 40;
    whole.lines.forEach((l) => (l[i] = 0));
  }
  // An unclear first look
  whole.lines.forEach((l) => l.forEach((v, i) => (l[i] = v * 0.42)));
  const result = await searchCourt(pixels, async (input) => {
    looks.push([input.width, input.height]);
    return looks.length === 1 ? raw(whole) : new Float32Array((input.width * input.height * NET_CHANNELS) / 16).fill(-9);
  });
  assert.equal(result.looks, 2);
  assert.ok(looks.every(([w, h]) => w % 32 === 0 && h % 32 === 0 && Math.max(w, h) === 512));
  assert.ok(result.fit === null || result.fit.court, "an empty second look cannot break the first");
  await assert.rejects(searchCourt(pixels, async () => new Float32Array(5)), /Invalid court predictions/);
  await assert.rejects(searchCourt(pixels, async (i) => new Float32Array((i.width * i.height * NET_CHANNELS) / 16).fill(NaN)), /Invalid court/);
}
// How much floor shows at someone's feet · The best of every look counts
{
  const view = camera(VIEWS["sideline broadcast"]), width = 1280, height = 720, seen = maps(view, "nba", width, height, 512),
    at = (x, y) => { const [u, v] = place(view, x, y); return { x: u, y: v }; },
    empty = { ...seen, floor: seen.floor.map(() => 0) };
  assert.ok(floorNear([seen], at(25, 15), 150) > 0.9);
  assert.ok(floorNear([empty, seen], at(25, 15), 150) > 0.9);
  assert.equal(floorNear([empty], at(25, 15), 150), 0);
  assert.equal(floorNear([seen], { x: 640, y: 5 }, 40), 0, "the far stands show no floor");
  assert.equal(floorNear([seen], { x: -900, y: 300 }, 100), 0, "feet beyond the look are unknown");
  assert.equal(floorNear([], at(25, 15), 150), 0);
}

// People · Decoding, floor points, closer looks, and people away from the court
function output(count) {
  const values = new Float32Array(56 * count);
  return { values, n: count, set: (row, channel, value) => { values[channel * count + row] = value; } };
}
function standing(list) {
  const o = output(list.length);
  list.forEach(({ x, y, w = 80, h = 200, score = 0.9, ankles = [[-10, 90], [10, 90]], confidence = 0.9 }, row) => {
    for (const [c, v] of [[0, x], [1, y], [2, w], [3, h], [4, score]]) o.set(row, c, v);
    [15, 16].forEach((j, k) => {
      o.set(row, 5 + j * 3, x + ankles[k][0]);
      o.set(row, 6 + j * 3, y + ankles[k][1]);
      o.set(row, 7 + j * 3, confidence);
    });
  });
  return o;
}
const square = { data: new Uint8ClampedArray(640 * 640 * 4), width: 640, height: 640, channels: 4 },
  findIn = (list, options) => people.findPeople(square, async () => standing(list), options);
{
  const { contacts, warnings } = await findIn([{ x: 100, y: 350 }, { x: 250, y: 350 }]);
  assert.equal(contacts.length, 2);
  assert.deepEqual(warnings, []);
  assert.deepEqual(contacts.map((c) => c.label), ["1", "2"]);
  assert.ok(contacts.every((c) => c.status === "uncertain"), "grounding always needs a person");
  near(contacts[0].image.x, 100 / 640, 1e-6);
  near(contacts[0].image.y, 449 / 640, 1e-6, "the point sits at the sole, below the ankles");
  assert.equal(contacts[0].proposalAnkleKeypointCount, 2);
}
// Mid-stride, the lower foot carries the contact
near(people.footPoint([{ x: 0.4, y: 0.6 }, { x: 0.5, y: 0.8 }], [0.35, 0.2, 0.55, 0.82]).x, 0.5, 1e-9);
near(people.footPoint([{ x: 0.4, y: 0.79 }, { x: 0.5, y: 0.8 }], [0.35, 0.2, 0.55, 0.82]).x, 0.45, 1e-9);
near(people.footPoint([{ x: 0.4, y: 0.79 }, { x: 0.5, y: 0.8 }], [0.35, 0.2, 0.55, 0.82]).y, 0.815, 1e-9);
// Invalid scores never displace a valid person
for (const score of [-0.001, 1.001, 2, 1e30]) {
  const { contacts, tally } = await findIn([{ x: 100, y: 350, score }, { x: 250, y: 350 }]);
  assert.equal(contacts.length, 1);
  assert.equal(tally.people, 1);
}
{
  const { contacts, warnings } = await findIn([{ x: 100, y: 350, confidence: 0.2 }]);
  assert.equal(contacts.length, 0);
  assert.match(warnings.join(" "), /no visible feet/);
  assert.match((await findIn([{ x: 100, y: 350, score: 0.1 }])).warnings.join(" "), /No people found/);
}
// Nearly the same box twice is one person · Two separate feet deserve a warning
assert.equal((await findIn([{ x: 100, y: 350 }, { x: 103, y: 351, score: 0.8 }])).contacts.length, 1);
assert.deepEqual((await findIn([{ x: 100, y: 350 }, { x: 103, y: 351, score: 0.8 }])).warnings, []);
assert.match((await findIn([{ x: 100, y: 350 }, { x: 118, y: 350, score: 0.8, ankles: [[20, 90], [30, 90]] }])).warnings.join(" "), /Near-duplicate review .* Player 1/);
{
  const result = await findIn([{ x: 100, y: 350 }, { x: 250, y: 350 }, { x: 400, y: 200 }], { onCourt: (p) => p.y > 0.6 });
  assert.equal(result.contacts.length, 2);
  assert.match(result.warnings.join(" "), /1 person standing off the court left out/);
}
assert.match((await findIn([{ x: 100, y: 560, ankles: [[-10, 74], [10, 74]] }])).warnings.join(" "), /Player 1 reaches the bottom edge/);
{
  const many = Array.from({ length: 45 }, (_, i) => ({ x: 40 + (i % 9) * 68, y: 100 + Math.floor(i / 9) * 110, w: 30, h: 180 / 2, ankles: [[-4, 40], [4, 40]] })),
    result = await findIn(many, { closer: false });
  assert.equal(result.contacts.length, people.MAX_PEOPLE);
  assert.match(result.warnings.join(" "), /40-contact limit/);
}
// Small people trigger closer looks whose coordinates land back on the photo
{
  const wide = { data: new Uint8ClampedArray(1600 * 800 * 4), width: 1600, height: 800, channels: 4 }, seen = [];
  const region = { left: 0, top: 200, width: 1600, height: 600 },
    windows = people.closerWindows([{ box: [0.5, 0.5, 0.52, 0.6] }], wide, region);
  assert.ok(windows.length >= 2 && windows.length <= 4);
  for (const w of windows) assert.ok(w.left >= 0 && w.top >= 0 && w.left + w.width <= 1600.001 && w.top + w.height <= 800.001);
  assert.ok(Math.min(...windows.map((w) => w.left)) === 0 && Math.max(...windows.map((w) => w.left + w.width)) >= 1599);
  assert.deepEqual(people.closerWindows([{ box: [0.4, 0.1, 0.6, 0.9] }], wide, region), [], "large players need no second look");
  // One player at a fixed photo position, reported by every look that sees them
  const player = { x: 1000, y: 500, w: 40, h: 100 };
  const { contacts } = await people.findPeople(wide, async () => {
    const window = seen.length ? windows[seen.length - 1] : { left: 0, top: 0, width: 1600, height: 800 };
    seen.push(window);
    const f = people.letterbox(window), s = f.width / window.width;
    return standing([{
      x: f.left + (player.x - window.left) * s, y: f.top + (player.y - window.top) * s, w: player.w * s, h: player.h * s,
      ankles: [[-5 * s, 45 * s], [5 * s, 45 * s]],
    }]);
  }, { region });
  assert.equal(seen.length, windows.length + 1);
  assert.equal(contacts.length, 1, "the same player in several looks is one contact");
  near(contacts[0].image.x, 1000 / 1600, 0.002);
  near(contacts[0].image.y, 549.5 / 800, 0.004);
}

// Exercise the actual worker handler · Only browser image plumbing, model
// downloads, and ONNX execution are replaced
const source = stripTypeScriptTypes(readFileSync(new URL(
  "../frontend/src/features/freezeFloor/inference.worker.ts", import.meta.url,
), "utf8"))
  .replace(/^import[\s\S]*?from\s*"[^"\n]+";\n/gm, "")
  .replaceAll("import.meta.env.BASE_URL", '"/"');
const script = new Script(source, { filename: "inference.worker.ts" });
const viewH = camera({ ...VIEWS["sideline broadcast"], width: 1280, height: 720 });
// Everyone is dressed to play in one uniform, unless a test says otherwise
const alike = ({ dims }) => Float32Array.from({ length: dims[0] * 17 }, (_, i) => (i % 17 ? 0 : 3));
function start({ courtOutput, personOutput, playerOutput = alike, failGraphics = false, missing = "" }) {
  const messages = [], created = [], released = [], closed = [], downloads = [];
  let live = 0;
  class ImageBitmap {
    width = 1280;
    height = 720;
    close() { closed.push(this); }
  }
  class Tensor {
    constructor(type, data, dims) { Object.assign(this, { type, data, dims }); live++; }
    dispose() { live--; }
  }
  const self = {
    location: { origin: "https://freeze-floor.test" },
    postMessage: (message) => messages.push(structuredClone(message)),
  };
  script.runInContext(createContext({
    self, URL, Float32Array, Error, RangeError, ImageBitmap, COURT_MODEL, PERSON_MODEL, PLAYER_MODEL,
    ...autoAnchors, ...courts, ...courtFit, ...courtSearch, ...geometry, ...people,
    wasmUrl: "wasm", wasmMjs: "runtime",
    checkedAsset: async (url) => {
      downloads.push(url);
      if (missing && url.includes(missing)) throw Error("Model download failed");
      return url;
    },
    OffscreenCanvas: class {
      constructor(width, height) { Object.assign(this, { width, height }); }
      getContext() {
        // Red counts across and green counts down, so a look can tell where it is
        return { drawImage() {}, getImageData: (x, y, w, h) => {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let v = 0; v < h; v++)
            for (let u = 0; u < w; u++) data.set([((u + 0.5) * 255) / w, ((v + 0.5) * 255) / h, 0, 255], (v * w + u) * 4);
          return { data };
        } };
      }
    },
    ort: {
      env: { wasm: {} }, Tensor,
      InferenceSession: {
        create: async (url, { executionProviders: [provider] }) => {
          const kind = [[COURT_MODEL, "court"], [PERSON_MODEL, "person"], [PLAYER_MODEL, "player"]].find(([m]) => url.includes(m.file))[1];
          created.push(`${kind} ${provider}`);
          return {
            inputNames: ["images"], outputNames: ["output"],
            run: async ({ images }) => {
              if (failGraphics && provider === "webgpu") throw Error("Device lost");
              return { output: new Tensor("float32", ...{
                court: () => [courtOutput(images), [1, 13, images.dims[2] / 4, images.dims[3] / 4]],
                person: () => [personOutput(images).values, [1, 56, personOutput(images).n]],
                player: () => [playerOutput(images), [images.dims[0], 17]],
              }[kind]()) };
            },
            release: async () => { released.push(url); },
          };
        },
      },
    },
  }));
  return {
    created, released, downloads, messages,
    send: async (extra = {}) => {
      const image = new ImageBitmap(), before = closed.length;
      await self.onmessage({ data: { type: "analyze", imageId: "photo", jobId: "job", revision: 7, image, ...extra } });
      assert.equal(closed.length, before + 1, "the image is released after decoding");
      assert.equal(live, 0, "every tensor is released");
      const last = messages.at(-1);
      if (last) {
        assert.ok(validResponse(last), "the worker must return an independently valid response");
        assert.deepEqual([last.imageId, last.jobId, last.revision], ["photo", "job", 7]);
      }
      return last;
    },
  };
}
const courtMaps = raw(maps(viewH, "high-school", 1280, 720, 512)),
  blankMaps = (images) => new Float32Array((images.dims[2] * images.dims[3] * 13) / 16).fill(-9),
  // Where a look sits in the 1280 by 720 photo · Padding is the only blue
  lookOf = ({ data }) => {
    const n = 640, plane = n * n, inside = (i) => data[2 * plane + i] < 0.2;
    let left = n, right = 0, top = n, bottom = 0;
    for (let i = 0; i < n; i++) {
      if (inside(320 * n + i)) { left = Math.min(left, i); right = Math.max(right, i + 1); }
      if (inside(i * n + 320)) { top = Math.min(top, i); bottom = Math.max(bottom, i + 1); }
    }
    const at = (channel, along, from, to, size) => {
      // A straight line through every sample undoes the rounding to 255 steps
      let sx = 0, sy = 0, xx = 0, xy = 0;
      const count = to - from;
      for (let i = from; i < to; i++) {
        const x = i + 0.5, y = data[channel * plane + along(i)] * size;
        sx += x; sy += y; xx += x * x; xy += x * y;
      }
      const slope = (count * xy - sx * sy) / (count * xx - sx * sx);
      return { slope, zero: (sy - slope * sx) / count };
    };
    return { x: at(0, (i) => 320 * n + i, left, right, 1280), y: at(1, (i) => i * n + 320, top, bottom, 720) };
  },
  // Two players on the floor and one far up in the stands, wherever a look is
  crowd = (images) => {
    const { x, y } = lookOf(images);
    return standing([[12, 14], [33, 22], [70, 10]].map(([fx, fy]) => {
      const [u, v] = place(viewH, fx, fy), s = 1 / x.slope;
      return { x: (u - x.zero) / x.slope, y: (v - 99 * 2 - y.zero) / y.slope, w: 160 * s, h: 400 * s,
        ankles: [[-10 * s, 180 * s], [10 * s, 180 * s]] };
    }));
  };
{
  const w = start({ courtOutput: () => courtMaps, personOutput: crowd });
  let result = await w.send();
  assert.equal(result.type, "result", JSON.stringify(result));
  assert.equal(result.court, "high-school");
  assert.ok(["strong", "fair"].includes(result.recognition.level));
  assert.ok(result.anchors.length >= 6);
  assert.equal(result.provider, "webgpu");
  assert.equal(result.contacts.length, 2, "people beyond the court are left out");
  assert.match(result.warnings.join(" "), /off the court left out/);
  assert.equal(result.otherHalf, undefined, "one visible half offers no other");
  assert.deepEqual(w.created, ["court webgpu", "person webgpu", "player webgpu"]);
  // The next paused frame reuses every model
  result = await w.send();
  assert.equal(result.court, "high-school");
  assert.equal(w.created.length, 3);
  assert.equal(w.downloads.length, 3);
  assert.doesNotMatch(result.warnings.join(" "), /nearly as well/, "a clear court type names no rival");
  result = await w.send({ court: "nba" });
  assert.ok(!result.court || result.court === "nba", "a picked court type is respected");
  const count = w.messages.length;
  await w.send({ court: "driveway" });
  assert.equal(w.messages.length, count, "an unknown court type is ignored");
}
{
  // NBA and FIBA lines nearly match each other · The notice names the other one
  const fiba = raw(maps(viewH, "fiba", 1280, 720, 512)),
    result = await start({ courtOutput: () => fiba, personOutput: crowd }).send();
  assert.ok(["nba", "fiba"].includes(result.court));
  assert.match(result.warnings.join(" "), result.court === "nba" ? /nearly as well: FIBA \/ international/ : /nearly as well: NBA/);
  // Other frames of the same clip settle it either way
  for (const likely of ["nba", "fiba"]) {
    const w = start({ courtOutput: () => fiba, personOutput: crowd });
    assert.equal((await w.send({ likely })).court, likely);
  }
  // A clear court type stays, whatever the other frames showed
  const school = raw(maps(viewH, "high-school", 1280, 720, 512));
  assert.equal((await start({ courtOutput: () => school, personOutput: crowd }).send({ likely: "nba" })).court, "high-school");
}
{
  // A whole court is read from the half where the players are · The other half stays one step away
  const whole = camera({ eye: [-55, 47, 45], look: [27, 47, 0], focal: 0.85 }),
    court = raw(maps(whole, "nba", 1280, 720, 512)),
    playersAt = (spots) => (images) => {
      const { x, y } = lookOf(images);
      return standing(spots.map(([fx, fy]) => {
        const [u, v] = place(whole, fx, fy), s = 1 / x.slope;
        return { x: (u - x.zero) / x.slope, y: (v - 44 * 2 - y.zero) / y.slope, w: 70 * s, h: 180 * s,
          ankles: [[-5 * s, 80 * s], [5 * s, 80 * s]] };
      }));
    },
    floorOf = (anchors, contact) => {
      const { h } = alignProject({ ...newProject(1280, 720, "Half"), anchors, court: "nba" });
      return project(invert(h), contact.image);
    };
  const fit = fitCourt(maps(whole, "nba", 1280, 720), undefined, "nba")[0], turned = courtFit.turnFit(fit);
  for (const [x, y] of [[25, 5], [3, 20], [44, 40]]) {
    const a = place(fit.h, 50 - x, 94 - y), b = place(turned.h, x, y);
    near(a[0], b[0], 0.01); near(a[1], b[1], 0.01);
  }
  assert.ok(fit.supported.length >= 6 && fit.beyond.length >= 6, "both halves show their paint");
  // Three people around one basket and one near the other
  for (const flip of [false, true]) {
    const spots = [[20, 10], [30, 20], [12, 30], [25, 84]].map(([x, y]) => (flip ? [50 - x, 94 - y] : [x, y]));
    const result = await start({ courtOutput: () => court, personOutput: playersAt(spots) }).send({ court: "nba" });
    assert.equal(result.contacts.length, 4);
    assert.ok(result.otherHalf.length >= 4);
    const inHalf = (anchors) => result.contacts.filter((c) => floorOf(anchors, c).y <= 47).length;
    assert.equal(inHalf(result.anchors), 3, "the busier half comes first");
    assert.equal(inHalf(result.otherHalf), 1);
    assert.ok(!result.otherHalf.some((a) => result.anchors.some((b) => a.id === b.id)));
  }
  const away = await start({ courtOutput: () => court, personOutput: playersAt([[70, 30]]) }).send({ court: "nba" });
  assert.match(away.warnings.join(" "), /Nobody stands on the court/);
  assert.doesNotMatch(away.warnings.join(" "), /no visible feet/);
}
{
  // A picture without a court still finds people and says what to do next
  const w = start({ courtOutput: blankMaps, personOutput: crowd }), result = await w.send();
  assert.equal(result.type, "result");
  assert.deepEqual(result.anchors, []);
  assert.equal(result.court, undefined);
  assert.equal(result.recognition, undefined);
  assert.equal(result.contacts.length, 3);
  assert.match(result.warnings.join(" "), /No reliable court lines/);
}
{
  const w = start({ courtOutput: () => courtMaps, personOutput: crowd, failGraphics: true }), result = await w.send();
  assert.equal(result.type, "result");
  assert.equal(result.provider, "wasm");
  assert.deepEqual(w.created, ["court webgpu", "court wasm", "person webgpu", "person wasm", "player webgpu", "player wasm"]);
  assert.equal(w.released.length, 3, "failed graphics sessions are released");
}
{
  // The player model sees upright cut-outs · Losing it costs the teams, never the people or the court
  const shapes = [], playerOutput = (images) => { shapes.push([...images.dims]); return alike(images); };
  let result = await start({ courtOutput: () => courtMaps, personOutput: crowd, playerOutput }).send();
  assert.deepEqual(shapes, [[2, 3, 160, 96]]);
  assert.ok(result.contacts.every((c) => c.team), "both players are sorted");
  assert.ok(result.teamColors);
  for (const broken of [{ missing: PLAYER_MODEL.file }, { playerOutput: (images) => alike(images).fill(NaN) }]) {
    result = await start({ courtOutput: () => courtMaps, personOutput: crowd, ...broken }).send();
    assert.equal(result.type, "result");
    assert.equal(result.contacts.length, 2);
    assert.ok(result.contacts.every((c) => !c.team));
    assert.equal(result.teamColors, undefined);
    assert.ok(result.anchors.length >= 6);
    assert.match(result.warnings.join(" "), /could not be told apart this time/);
  }
}
for (const bad of [NaN, Infinity, -Infinity]) {
  // Broken player output keeps the court · A broken court is an error
  const broken = () => { const o = crowd(); o.values[3] = bad; return o; };
  let result = await start({ courtOutput: () => courtMaps, personOutput: broken }).send();
  assert.equal(result.type, "result");
  assert.ok(result.anchors.length >= 6);
  assert.equal(result.contacts.length, 0);
  assert.match(result.warnings.join(" "), /Player proposals unavailable/);
  result = await start({ courtOutput: () => { const o = courtMaps.slice(); o[9] = bad; return o; }, personOutput: crowd }).send();
  assert.equal(result.type, "error");
  assert.match(result.message, /Invalid court predictions/);
}
// Older saves keep the NBA half court and the first landmark names
assert.equal(align([], false).court, "nba");
assert.deepEqual(LANDMARKS.slice(0, 2).map((l) => l.id), ["baseline-left", "corner-left"]);
console.log("Freeze Floor recognition checks passed: every court type from three cameras, paint sharpening, snapping, landmark round trips, evidence levels, closer looks, people on and off the court, both halves of a full court, model reuse, a missing player model, graphics fallback, and strict outputs");
