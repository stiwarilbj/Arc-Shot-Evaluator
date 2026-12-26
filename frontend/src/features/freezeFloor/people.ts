// Finds people and the floor point under their feet
// One look covers the whole picture · Small people get closer looks
import {
  showsOtherHalf,
  turnFit,
  type CourtFit,
  type Pixels,
} from "./courtFit.ts";
import { CENTER_X, COURTS } from "./courts.ts";
import { resample, type Window } from "./courtSearch.ts";
import { invert, project } from "./geometry.ts";
import { playerLooks, type LookRun } from "./playerLook.ts";
import {
  readUniforms,
  sortTeams,
  teamRank,
  type Body,
  type Look,
  type Quad,
  type TeamColors,
} from "./teams.ts";
import {
  id,
  nextContactLabel,
  type Contact,
  type PhotoEdge,
  type Point,
} from "./types.ts";

export const PERSON_SIZE = 640;
export const PERSON_CHANNELS = 56;
export const MAX_PEOPLE = 40;
const ANKLE_KEYPOINT_CONFIDENCE = 0.5,
  BODY_KEYPOINT_CONFIDENCE = 0.3,
  // Hidden feet are placed from the body, so the body must be seen clearly
  TORSO_KEYPOINT_CONFIDENCE = 0.5,
  PERSON_CONFIDENCE = 0.4,
  // A matched court rules out the crowd, so fainter players can count there
  // Elsewhere someone this faint must also be dressed to play
  FAINT_CONFIDENCE = 0.25,
  FAINT_PLAYER = 0.6,
  // Someone placed without visible feet must clearly be a player
  COVERED_PLAYER = 0.9,
  // Only a player of about the same size hides another player's feet
  FRONT_PLAYER = 0.5,
  SMALLER_BODY = 0.6,
  // Legs this short beside the shoulders and hips end behind someone in front
  SHORT_LEGS = 1.25,
  // Two bodies this close are one person, in torso lengths
  SAME_TORSO = 0.45,
  // The crowd overlaps everywhere, so only likely players earn a closer look
  PACK_PLAYER = 0.3,
  // Neither dressed to play nor on the floor means a spectator
  SPECTATOR = 0.1,
  OFF_FLOOR = 0.2,
  MAX_LOOKED = 80;
export type PersonOutput = { values: Float32Array; n: number };
export type PersonRun = (input: Float32Array) => Promise<PersonOutput>;
type Box = [number, number, number, number];
type Candidate = {
  look: number;
  order: number;
  box: Box;
  score: number;
  ankles: Point[]; // Empty when someone in front hides the feet
  foot: Point;
  // Shoulders and hips, when all four show
  torso: Quad | null;
  knees: (Point | null)[];
  body: Body;
  outside: boolean;
  edges: PhotoEdge[];
};
export type Tally = {
  people: number;
  ankles: number;
  boxes: number;
  withoutAnkles: number;
  anklesOutside: number;
};
const probability = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const size = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

export function letterbox(window: Window) {
  const scale = PERSON_SIZE / Math.max(window.width, window.height),
    width = Math.max(1, Math.round(window.width * scale)),
    height = Math.max(1, Math.round(window.height * scale)),
    left = Math.floor((PERSON_SIZE - width) / 2),
    top = Math.floor((PERSON_SIZE - height) / 2);
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}
function personInput(pixels: Pixels, window: Window) {
  const frame = letterbox(window),
    inner = resample(pixels, window, frame.width, frame.height),
    plane = PERSON_SIZE * PERSON_SIZE,
    count = frame.width * frame.height,
    out = new Float32Array(plane * 3).fill(114 / 255);
  for (let c = 0; c < 3; c++)
    for (let y = 0; y < frame.height; y++)
      out.set(
        inner.subarray(
          c * count + y * frame.width,
          c * count + (y + 1) * frame.width,
        ),
        c * plane + (y + frame.top) * PERSON_SIZE + frame.left,
      );
  return { data: out, frame };
}
// Decode one look into photo fractions
export function readPeople(
  { values, n }: PersonOutput,
  window: Window,
  photo: { width: number; height: number },
  tally: Tally,
  look = 0,
  confidence = PERSON_CONFIDENCE,
): Candidate[] {
  const frame = letterbox(window),
    found: Candidate[] = [],
    at = (channel: number, i: number) => values[channel * n + i],
    map = (x: number, y: number): Point => ({
      x:
        (window.left + ((x - frame.left) / frame.width) * window.width) /
        photo.width,
      y:
        (window.top + ((y - frame.top) / frame.height) * window.height) /
        photo.height,
    });
  // An edge of a closer look is not an edge of the photograph
  const edgeOf = {
    top: window.top <= 0.5,
    bottom: window.top + window.height >= photo.height - 0.5,
    left: window.left <= 0.5,
    right: window.left + window.width >= photo.width - 0.5,
  };
  for (let i = 0; i < n; i++) {
    const score = at(4, i);
    if (!probability(score)) {
      tally.people++;
      continue;
    }
    if (score < confidence) continue;
    const x = at(0, i),
      y = at(1, i),
      w = at(2, i),
      h = at(3, i);
    if (w <= 0 || h <= 0) continue;
    const left = x - w / 2,
      top = y - h / 2,
      right = x + w / 2,
      bottom = y + h / 2,
      shownWidth = Math.min(right, frame.right) - Math.max(left, frame.left),
      shownHeight = Math.min(bottom, frame.bottom) - Math.max(top, frame.top);
    // Require at least one model pixel on each axis and 5% of the box area
    if (
      shownWidth < 1 ||
      shownHeight < 1 ||
      (shownWidth * shownHeight) / (w * h) < 0.05 ||
      x < frame.left ||
      x > frame.right ||
      y < frame.top ||
      y > frame.bottom
    )
      continue;
    const touches: [PhotoEdge, boolean][] = [
      ["top", top <= frame.top],
      ["bottom", bottom >= frame.bottom],
      ["left", left <= frame.left],
      ["right", right >= frame.right],
    ];
    // A person cut by a closer look is whole in another one
    if (touches.some(([edge, hit]) => hit && !edgeOf[edge])) continue;
    const tl = map(left, top),
      br = map(right, bottom),
      box: Box = [
        Math.max(0, tl.x),
        Math.max(0, tl.y),
        Math.min(1, br.x),
        Math.min(1, br.y),
      ];
    if (box[2] <= box[0] || box[3] <= box[1]) continue;
    tally.boxes++;
    const ankles = [15, 16].flatMap((j) => {
      const confidence = at(7 + j * 3, i);
      if (!probability(confidence)) {
        tally.ankles++;
        return [];
      }
      const p = map(at(5 + j * 3, i), at(6 + j * 3, i));
      return confidence >= ANKLE_KEYPOINT_CONFIDENCE &&
        p.x >= 0 &&
        p.x <= 1 &&
        p.y >= 0 &&
        p.y <= 1
        ? [p]
        : [];
    });
    const spot = (j: number) => map(at(5 + j * 3, i), at(6 + j * 3, i)),
      joint = (j: number, least = BODY_KEYPOINT_CONFIDENCE) => {
        const p = spot(j);
        return at(7 + j * 3, i) >= least &&
          Number.isFinite(p.x) &&
          Number.isFinite(p.y)
          ? p
          : null;
      },
      torso = [5, 6, 12, 11].map((j) => joint(j, TORSO_KEYPOINT_CONFIDENCE)),
      clearTorso = torso.every((p) => p !== null) ? (torso as Quad) : null;
    if (!ankles.length && score >= PERSON_CONFIDENCE) tally.withoutAnkles++;
    const foot = ankles.length
      ? footPoint(ankles, box)
      : clearTorso && hiddenFoot(clearTorso, [joint(13), joint(14)], photo);
    if (!foot) continue;
    // Allow a small 5% of box size for keypoint and box edge disagreement
    const marginX = (box[2] - box[0]) * 0.05,
      marginY = (box[3] - box[1]) * 0.05,
      beyond = (mx: number, my: number) =>
        ankles.some(
          (p) =>
            p.x < box[0] - mx ||
            p.x > box[2] + mx ||
            p.y < box[1] - my ||
            p.y > box[3] + my,
        );
    if (beyond(marginX, marginY)) {
      tally.anklesOutside++;
      continue;
    }
    // Shoulders, hips, and knees frame the uniform · A box alone is a rough guide
    const [ls, rs, lh, rh, lk, rk] = [5, 6, 11, 12, 13, 14].map((j) => joint(j)),
      row = (v: number): [Point, Point] => [
        {
          x: box[0] + (box[2] - box[0]) * 0.3,
          y: box[1] + (box[3] - box[1]) * v,
        },
        {
          x: box[0] + (box[2] - box[0]) * 0.7,
          y: box[1] + (box[3] - box[1]) * v,
        },
      ],
      [chestLeft, chestRight] = ls && rs ? [ls, rs] : row(0.2),
      [hipLeft, hipRight] = lh && rh ? [lh, rh] : row(0.5),
      // Without feet the box stops short, so the body shows where knees would be
      down = (hip: Point, shoulder: Point): Point => ({
        x: hip.x + (hip.x - shoulder.x) * 0.65,
        y: hip.y + (hip.y - shoulder.y) * 0.65,
      }),
      [kneeLeft, kneeRight] =
        lk && rk
          ? [lk, rk]
          : ankles.length
            ? row(0.75)
            : [down(hipLeft, chestLeft), down(hipRight, chestRight)];
    found.push({
      look,
      order: look * 1e5 + i,
      box,
      score,
      ankles,
      foot,
      torso: clearTorso,
      knees: [lk, rk],
      body: {
        shirt: [chestLeft, chestRight, hipRight, hipLeft],
        shorts: [hipLeft, hipRight, kneeRight, kneeLeft],
      },
      outside: beyond(0, 0),
      edges: touches.flatMap(([edge, hit]) => (hit ? [edge] : [])),
    });
  }
  return found;
}
// The floor point between two planted feet, or under the lower one mid-stride
// Ankles sit above the sole, so the point drops toward the bottom of the box
export function footPoint(ankles: Point[], box: Box): Point {
  const height = box[3] - box[1],
    lowest = ankles.reduce((a, b) => (b.y > a.y ? b : a)),
    planted = ankles.filter((p) => lowest.y - p.y <= height * 0.1),
    x = planted.reduce((s, p) => s + p.x, 0) / planted.length,
    y = planted.reduce((s, p) => s + p.y, 0) / planted.length,
    drop = Math.max(0, Math.min(height * 0.045, box[3] - lowest.y));
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y + drop)),
  };
}
const torsoMiddles = (
  [leftShoulder, rightShoulder, rightHip, leftHip]: Quad,
  photo: { width: number; height: number },
) =>
  [
    [leftShoulder, rightShoulder],
    [leftHip, rightHip],
  ].map(([a, b]) => ({
    x: ((a.x + b.x) / 2) * photo.width,
    y: ((a.y + b.y) / 2) * photo.height,
  }));
function torsoLength(torso: Quad, photo: { width: number; height: number }) {
  const [chest, hips] = torsoMiddles(torso, photo);
  return Math.max(1, Math.hypot(hips.x - chest.x, hips.y - chest.y));
}
/** How far the feet are below the hips, in torso lengths */
const legLength = (
  torso: Quad,
  foot: Point,
  photo: { width: number; height: number },
) =>
  (foot.y * photo.height - torsoMiddles(torso, photo)[1].y) /
  torsoLength(torso, photo);
/**
 * About where the feet stand when someone in front hides them, from how far the
 * legs usually reach below the shoulders and hips
 */
export function hiddenFoot(
  torso: Quad,
  knees: (Point | null)[],
  photo: { width: number; height: number },
): Point | null {
  const [chest, hips] = torsoMiddles(torso, photo),
    seen = knees.filter((p) => p !== null),
    long = torsoLength(torso, photo);
  if (!(hips.y > chest.y) || long < 4) return null;
  const mean = (key: "x" | "y", span: number) =>
      (seen.reduce((s, p) => s + p[key], 0) / seen.length) * span,
    thigh = seen.length
      ? Math.max(0, mean("y", photo.height) - hips.y)
      : long * 0.65,
    x = hips.x + (seen.length ? (mean("x", photo.width) - hips.x) * 0.3 : 0),
    y = hips.y + long * 1.2 + thigh * 0.55;
  return x >= 0 && x <= photo.width && y <= photo.height
    ? { x: x / photo.width, y: y / photo.height }
    : null;
}
// Photo pixels per foot at a floor position on a matched court
// The longest floor foot is nearly unforeshortened, as an upright foot is, so
// no camera model is needed
function pixelsPerFoot(fit: CourtFit, x: number, y: number) {
  const h = fit.h,
    at = (x: number, y: number) => {
      const w = h[6] * x + h[7] * y + h[8];
      return w > 1e-6
        ? {
            x: (h[0] * x + h[1] * y + h[2]) / w,
            y: (h[3] * x + h[4] * y + h[5]) / w,
          }
        : null;
    },
    o = at(x, y),
    a = at(x + 1, y),
    b = at(x, y + 1);
  if (!o || !a || !b) return null;
  const u = [a.x - o.x, a.y - o.y],
    v = [b.x - o.x, b.y - o.y],
    p = u[0] ** 2 + u[1] ** 2 + v[0] ** 2 + v[1] ** 2,
    q = u[0] * v[1] - u[1] * v[0];
  return {
    x: o.x,
    y: o.y,
    scale: Math.sqrt((p + Math.sqrt(Math.max(0, p * p - 4 * q * q))) / 2),
  };
}
/** About how tall a standing player looks on the visible court, in photo pixels */
export function playerHeight(fit: CourtFit, pixels: Pixels): number | null {
  const heights: number[] = [];
  for (const x of [5, 15, 25, 35, 45])
    for (let y = 5; y < COURTS[fit.court].length; y += 8) {
      const f = pixelsPerFoot(fit, x, y);
      if (
        f &&
        f.x >= 0 &&
        f.y >= 0 &&
        f.x <= pixels.width &&
        f.y <= pixels.height
      )
        heights.push(f.scale * 6);
    }
  heights.sort((a, b) => a - b);
  return heights.length ? heights[Math.floor(heights.length / 2)] : null;
}
/** Tells people standing on or beside a matched court from the crowd around it */
export function courtFilter(fit: CourtFit, pixels: Pixels) {
  const inverse = invert(fit.h),
    court = COURTS[fit.court],
    side = court.width / 2 + 2;
  if (!inverse) return undefined;
  return (foot: Point, height: number) => {
    const p = project(inverse, {
      x: foot.x * pixels.width,
      y: foot.y * pixels.height,
    });
    if (
      !p ||
      Math.abs(p.x - CENTER_X) > side ||
      p.y < -4 ||
      p.y > court.length * 2 + 4
    )
      return false;
    // Someone seated or mostly hidden looks far shorter than a player there
    const f = pixelsPerFoot(fit, p.x, p.y);
    return !f || height * pixels.height > f.scale * 6 * 0.35;
  };
}
/** Describes a full-court view from the half that holds more of the players */
export function busierHalf(
  fit: CourtFit,
  feet: Point[], // Photo fractions
  pixels: { width: number; height: number },
): CourtFit {
  const inverse = invert(fit.h);
  if (!inverse || !showsOtherHalf(fit)) return fit;
  let near = 0,
    far = 0;
  for (const f of feet) {
    const p = project(inverse, {
      x: f.x * pixels.width,
      y: f.y * pixels.height,
    });
    if (!p) continue;
    if (p.y > COURTS[fit.court].length) far++;
    else near++;
  }
  return far > near ? turnFit(fit) : fit;
}
// Closer looks across the area that matters when people are small in the frame
const CLOSER_LOOKS = 6;
export function closerWindows(
  found: { box: Box }[],
  photo: { width: number; height: number },
  region: Window | null,
  expected: number | null = null, // Player height in photo pixels, when known
): Window[] {
  const area = region ?? {
      left: 0,
      top: 0,
      width: photo.width,
      height: photo.height,
    },
    long = Math.max(photo.width, photo.height),
    heights = found
      .map((f) => (f.box[3] - f.box[1]) * photo.height)
      .sort((a, b) => a - b),
    typical =
      expected ??
      (heights.length ? heights[Math.floor(heights.length / 2)] : 0),
    // Player height inside the first look, in model pixels
    seen = (typical * PERSON_SIZE) / long;
  // Large people were already seen well
  if (seen > 170) return [];
  const wide = Math.max(area.width, area.height),
    // Aim for players about 160 model pixels tall
    wanted = typical
      ? Math.max(140, (typical * PERSON_SIZE) / 160)
      : Math.max(320, long * 0.5);
  const spread = (
    from: number,
    length: number,
    limit: number,
    side: number,
  ) => {
    const span = Math.min(side, limit);
    if (length <= span * 1.05) {
      const start = from + length / 2 - span / 2;
      return [Math.max(0, Math.min(limit - span, start))];
    }
    const count = Math.ceil((length - span * 0.2) / (span * 0.8));
    return Array.from({ length: count }, (_, i) =>
      Math.max(
        0,
        Math.min(limit - span, from + ((length - span) * i) / (count - 1)),
      ),
    );
  };
  // Widen the looks until a few of them cover the whole area
  for (let side = Math.min(wide, wanted); side <= long * 0.9; side *= 1.12) {
    const tops = spread(area.top, area.height, photo.height, side),
      lefts = spread(area.left, area.width, photo.width, side);
    if (tops.length * lefts.length > CLOSER_LOOKS) continue;
    return tops.flatMap((top) =>
      lefts.map((left) => ({
        left,
        top,
        width: Math.min(side, photo.width),
        height: Math.min(side, photo.height),
      })),
    );
  }
  return [];
}
// Players who overlap are easier to tell apart about 240 model pixels tall
const PACK_LOOKS = 5,
  PACK_TALL = 240,
  touching = (a: Box, b: Box) =>
    overlap(a, b) > 0.02 * Math.min(size(a), size(b));
/** Closer looks where players stand in front of one another, busiest first */
export function packWindows(
  players: { box: Box }[],
  photo: { width: number; height: number },
): Window[] {
  type Pack = {
    left: number;
    right: number;
    top: number;
    bottom: number;
    tall: number;
    players: number;
  };
  const packs: Pack[] = [];
  for (const p of players) {
    if (!players.some((q) => q !== p && touching(q.box, p.box))) continue;
    const tall = (p.box[3] - p.box[1]) * photo.height,
      x = ((p.box[0] + p.box[2]) / 2) * photo.width,
      y = ((p.box[1] + p.box[3]) / 2) * photo.height,
      around = {
        left: x - tall * 0.5,
        right: x + tall * 0.5,
        top: y - tall * 0.6,
        bottom: y + tall * 0.6,
      },
      side = (tall * PERSON_SIZE) / PACK_TALL,
      pack = packs.find(
        (k) =>
          Math.max(k.right, around.right) - Math.min(k.left, around.left) <
            side &&
          Math.max(k.bottom, around.bottom) - Math.min(k.top, around.top) <
            side &&
          tall < k.tall * 1.7 &&
          k.tall < tall * 1.7,
      );
    if (pack) {
      pack.left = Math.min(pack.left, around.left);
      pack.right = Math.max(pack.right, around.right);
      pack.top = Math.min(pack.top, around.top);
      pack.bottom = Math.max(pack.bottom, around.bottom);
      pack.players++;
    } else packs.push({ ...around, tall, players: 1 });
  }
  return packs
    .sort((a, b) => b.players - a.players)
    .slice(0, PACK_LOOKS)
    .map((k) => {
      const side = (k.tall * PERSON_SIZE) / PACK_TALL,
        width = Math.min(side, photo.width),
        height = Math.min(side, photo.height),
        within = (middle: number, span: number, limit: number) =>
          Math.max(0, Math.min(limit - span, middle - span / 2));
      return {
        left: within((k.left + k.right) / 2, width, photo.width),
        top: within((k.top + k.bottom) / 2, height, photo.height),
        width,
        height,
      };
    });
}
// How far apart two people's shoulders and hips are, in torso lengths
function torsosApart(
  a: Quad,
  b: Quad,
  photo: { width: number; height: number },
) {
  const gap = (p: Point, q: Point) =>
      Math.hypot((p.x - q.x) * photo.width, (p.y - q.y) * photo.height),
    // The same person can be read as facing toward or away
    turned: Quad = [b[1], b[0], b[3], b[2]],
    between = (other: Quad) => a.reduce((s, p, i) => s + gap(p, other[i]), 0) / 4;
  return (
    Math.min(between(b), between(turned)) /
    ((torsoLength(a, photo) + torsoLength(b, photo)) / 2)
  );
}
export async function findPeople(
  pixels: Pixels,
  run: PersonRun,
  options: {
    region?: Window | null;
    playerHeight?: number | null; // Expected, in photo pixels
    // Keeps people standing on or beside the court once it is known
    onCourt?: (foot: Point, height: number) => boolean;
    // How much court floor shows around the feet, from 0 to 1
    floor?: (foot: Point, height: number) => number;
    // Tells players from everyone else, and one team from the other
    look?: LookRun;
    closer?: boolean;
  } = {},
): Promise<{
  contacts: Contact[];
  warnings: string[];
  tally: Tally;
  teamColors?: TeamColors;
}> {
  const tally: Tally = {
      people: 0,
      ankles: 0,
      boxes: 0,
      withoutAnkles: 0,
      anklesOutside: 0,
    },
    whole = { left: 0, top: 0, width: pixels.width, height: pixels.height },
    candidates: Candidate[] = [],
    sure = options.onCourt ? FAINT_CONFIDENCE : PERSON_CONFIDENCE;
  let looks = 0,
    // Looks from this one on were taken for players who overlap
    packed = Infinity;
  const look = async (window: Window) => {
    const { data } = personInput(pixels, window);
    candidates.push(
      ...readPeople(
        await run(data),
        window,
        pixels,
        tally,
        looks++,
        options.look ? FAINT_CONFIDENCE : sure,
      ),
    );
  };
  await look(whole);
  if (options.closer !== false)
    for (const window of closerWindows(
      candidates.filter((c) => c.score >= sure),
      pixels,
      options.region ?? null,
      options.playerHeight,
    ))
      await look(window);
  type Found = { candidate: Candidate; foot: Point; hidden?: boolean };
  const late = (c: Candidate) => c.look >= packed,
    samePerson = (a: Candidate, b: Candidate) => {
      if (a.torso && b.torso)
        return torsosApart(a.torso, b.torso, pixels) < SAME_TORSO;
      const shared = overlap(a.box, b.box);
      return shared / (size(a.box) + size(b.box) - shared) > 0.45;
    },
    // A leg alone can pass for a narrow person · It has no body of its own,
    // unless the photo simply ends before the body does
    limbOf = (a: Candidate, b: Candidate) =>
      !a.torso &&
      !a.edges.length &&
      !!b.torso &&
      overlap(a.box, b.box) > 0.7 * size(a.box);
  // One person per body among those whose feet show, surest first
  // A look at overlapping players adds people and replaces nobody
  const settle = () => {
    candidates.sort(
      (a, b) =>
        +late(a) - +late(b) || b.score - a.score || a.order - b.order,
    );
    const kept: Found[] = [],
      doubtful = new Set<Candidate>();
    let repeated = 0,
      offCourt = 0;
    for (const c of candidates) {
      if (!c.ankles.length) continue;
      const foot = c.foot,
        same = kept.flatMap((k) => {
          const shared = overlap(k.candidate.box, c.box),
            union = size(k.candidate.box) + size(c.box) - shared,
            inside = shared / Math.min(size(k.candidate.box), size(c.box)),
            gap = Math.hypot(
              (k.foot.x - foot.x) * pixels.width,
              (k.foot.y - foot.y) * pixels.height,
            ),
            tall = (c.box[3] - c.box[1]) * pixels.height,
            twin = gap < tall * 0.12,
            again =
              limbOf(c, k.candidate) ||
              (!!c.torso && !!k.candidate.torso && samePerson(c, k.candidate));
          return again || shared / union > 0.45 || (inside > 0.8 && twin)
            ? [{ k: k.candidate, twin: twin || again }]
            : [];
        });
      if (same.length) {
        // The same feet seen twice need no review,
        // and a second look often draws one person's box or stride differently
        const rivals = same.filter(
          (s) => s.k.look === c.look && s.k.score < c.score * 1.5,
        );
        if (
          c.score >= PERSON_CONFIDENCE &&
          rivals.length &&
          !same.some((s) => s.twin)
        ) {
          repeated++;
          rivals.forEach((s) => doubtful.add(s.k));
        }
        continue;
      }
      if (options.onCourt && !options.onCourt(foot, c.box[3] - c.box[1])) {
        if (c.score >= PERSON_CONFIDENCE) offCourt++;
        continue;
      }
      if (kept.length === MAX_LOOKED) break;
      kept.push({ candidate: c, foot });
    }
    return {
      kept: kept.filter(
        (k) => !kept.some((o) => limbOf(k.candidate, o.candidate)),
      ),
      doubtful,
      repeated,
      offCourt,
    };
  };
  const looked = new Map<Candidate, Look>(),
    // Whether a player nearer the camera stands where these feet would be
    covered = (foot: Point, top: number, others: Found[], margin = 0.15) =>
      others.some(({ candidate: c, foot: theirs }) => {
        const reach = (c.box[2] - c.box[0]) * margin;
        return (
          (looked.get(c)?.player ?? 1) >= FRONT_PLAYER &&
          foot.x >= c.box[0] - reach &&
          foot.x <= c.box[2] + reach &&
          foot.y > c.box[1] &&
          theirs.y >= foot.y - (foot.y - top) * 0.08
        );
      }),
    // Bodies whose feet nobody can see, because one of these people hides them
    behind = (others: Found[]) => {
      const bodies: Found[] = [];
      for (const c of candidates) {
        if (c.ankles.length || !c.torso || bodies.length === MAX_LOOKED) continue;
        const long = torsoLength(c.torso, pixels),
          near = others.filter(
            ({ candidate: { torso } }) =>
              !torso || long >= SMALLER_BODY * torsoLength(torso, pixels),
          );
        if (
          (!options.onCourt ||
            options.onCourt(c.foot, Math.max(c.box[3], c.foot.y) - c.box[1])) &&
          covered(c.foot, c.box[1], near) &&
          ![...others, ...bodies].some((o) => samePerson(o.candidate, c))
        )
          bodies.push({ candidate: c, foot: c.foot, hidden: true });
      }
      return bodies;
    };
  let unsorted = false;
  // What each person looks like · Nobody is looked at twice
  const study = async (found: Found[]) => {
    const fresh = found.map((f) => f.candidate).filter((c) => !looked.has(c));
    if (!options.look || unsorted || !fresh.length) return;
    try {
      const seen = await playerLooks(
        pixels,
        fresh.map((c) => c.box),
        options.look,
      );
      fresh.forEach((c, i) => looked.set(c, seen[i]));
    } catch {
      // Everyone found is still worth showing, only without teams
      unsorted = true;
    }
  };
  let found = settle();
  await study(found.kept);
  if (options.look && options.closer !== false) {
    const everyone = [...found.kept, ...behind(found.kept)];
    await study(everyone);
    const packs = packWindows(
      everyone
        .map((k) => k.candidate)
        .filter((c) => (looked.get(c)?.player ?? 0) >= PACK_PLAYER),
      pixels,
    );
    packed = looks;
    for (const window of packs) await look(window);
    if (packs.length) {
      found = settle();
      await study(found.kept);
    }
  }
  const { doubtful, repeated, offCourt } = found,
    known = options.look && !unsorted,
    describe = (k: Found) => ({
      ...k,
      ...(looked.get(k.candidate) ?? { player: 1, kit: [] }),
      floor:
        options.floor?.(k.foot, k.candidate.box[3] - k.candidate.box[1]) ?? 1,
      follows: k.hidden || late(k.candidate),
    }),
    // Whether an earlier look saw any of someone found late
    glimpsed = (c: Candidate) =>
      candidates.some(
        (o) =>
          !late(o) &&
          o.score >= sure &&
          (samePerson(o, c) ||
            overlap(o.box, c.box) > 0.6 * Math.min(size(o.box), size(c.box))),
      );
  let spectators = 0;
  const people = found.kept.map(describe).filter((p, _, all) => {
    // A closer look at a pack also shows the crowd and the bench behind it
    if (
      late(p.candidate) &&
      ((p.player < FAINT_PLAYER && !glimpsed(p.candidate)) ||
        (!options.onCourt &&
          !all.some((o) => o !== p && touching(o.candidate.box, p.candidate.box))))
    )
      return false;
    if (p.candidate.score < sure) return known && p.player >= FAINT_PLAYER;
    if (p.player >= SPECTATOR || p.floor >= OFF_FLOOR) return true;
    spectators++;
    return false;
  });
  if (known) {
    const standing = [...people];
    // Feet drawn on the back of the person in front belong further down
    for (const p of people) {
      const { torso, knees, box } = p.candidate,
        below = torso && hiddenFoot(torso, knees, pixels),
        others = standing.filter((o) => o !== p);
      if (
        below &&
        legLength(torso, p.foot, pixels) < SHORT_LEGS &&
        covered(p.foot, box[1], others, 0) &&
        covered(below, box[1], others)
      ) {
        p.foot = below;
        p.hidden = true;
      }
    }
    const veiled = behind(standing);
    await study(veiled);
    people.push(
      ...veiled
        .filter((k) => looked.has(k.candidate))
        .map(describe)
        .filter((p) => p.player >= COVERED_PLAYER),
    );
  }
  const full = people.length > MAX_PEOPLE;
  // Players matter most when not everyone fits
  if (full) people.sort((a, b) => b.player - a.player).splice(MAX_PEOPLE);
  const contacts: Contact[] = [];
  const sorted = known
    ? sortTeams(
        readUniforms(
          pixels,
          people.map(({ candidate }) => candidate.body),
        ),
        people,
      )
    : null;
  // Numbers run through the home team, then the away team, then everyone else
  const order = people
    .map((_, i) => i)
    .sort(
      (a, b) => teamRank(sorted?.teams[a]) - teamRank(sorted?.teams[b]) || a - b,
    );
  for (const i of order) {
    const { candidate: c, foot, hidden } = people[i],
      team = sorted?.teams[i];
    contacts.push({
      id: id(),
      label: nextContactLabel(contacts),
      ...(team ? { team } : {}),
      image: foot,
      ...(hidden
        ? {
            status: "hidden",
            box: [
              Math.min(c.box[0], foot.x),
              c.box[1],
              Math.max(c.box[2], foot.x),
              Math.max(c.box[3], foot.y),
            ],
          }
        : {
            status: "uncertain",
            box: c.box,
            proposalAnkles: c.ankles,
            proposalAnkleKeypointCount: c.ankles.length === 1 ? 1 : 2,
            proposalAnkleOutsideBoxWithinMargin: c.outside,
          }),
      boxImageEdges: c.edges,
      boxTouchesImageEdge: c.edges.length > 0,
    });
  }
  const warnings: string[] = [],
    plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  if (offCourt)
    warnings.push(
      `${offCourt} ${plural(offCourt, "person", "people")} standing off the court left out`,
    );
  if (spectators)
    warnings.push(
      `${spectators} ${plural(spectators, "spectator", "spectators")} left out`,
    );
  if (unsorted && contacts.length)
    warnings.push(
      "Teams could not be told apart this time · Try again, or pick each player's team by hand",
    );
  if (full)
    warnings.push(
      `More people were found than the ${MAX_PEOPLE}-contact limit · Remove spectators and add missing court players manually`,
    );
  const marked = order.flatMap((i, at) =>
    doubtful.has(people[i].candidate) ? [contacts[at].label] : [],
  );
  if (marked.length)
    warnings.push(
      `Near-duplicate review · ${repeated} overlapping person ${plural(repeated, "candidate was", "candidates were")} skipped beside ${plural(marked.length, "Player", "Players")} ${marked.join(", ")} · Check for a nearby player the detector may have missed`,
    );
  if (!contacts.length)
    warnings.push(
      offCourt + spectators
        ? "Nobody stands on the court in this picture"
        : tally.withoutAnkles
          ? "People were found but no visible feet · Add player contacts by hand"
          : "No people found · Add player contacts by hand",
    );
  const hiding = contacts.filter((c) => c.status === "hidden");
  if (hiding.length)
    warnings.push(
      `Hidden feet · ${plural(hiding.length, "Player", "Players")} ${hiding.map((c) => c.label).join(", ")} ${plural(hiding.length, "stands", "stand")} behind someone · ${plural(hiding.length, "That spot is an estimate", "Those spots are estimates")} from the body`,
    );
  const bottom = contacts.filter((c) => c.boxImageEdges?.includes("bottom"));
  if (bottom.length)
    warnings.push(
      `Photo-edge review · ${plural(bottom.length, "Player", "Players")} ${bottom.map((c) => c.label).join(", ")} ${plural(bottom.length, "reaches", "reach")} the bottom edge and may have cropped shoes`,
    );
  return {
    contacts,
    warnings,
    tally,
    ...(sorted ? { teamColors: sorted.colors } : {}),
  };
}
