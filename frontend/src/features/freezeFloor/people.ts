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
  PERSON_CONFIDENCE = 0.4,
  // A matched court rules out the crowd, so fainter players can count there
  // Elsewhere someone this faint must also be dressed to play
  FAINT_CONFIDENCE = 0.25,
  FAINT_PLAYER = 0.6,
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
  ankles: Point[];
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
    if (!ankles.length) {
      if (score >= PERSON_CONFIDENCE) tally.withoutAnkles++;
      continue;
    }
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
    const joint = (j: number) => {
        const p = map(at(5 + j * 3, i), at(6 + j * 3, i));
        return at(7 + j * 3, i) >= BODY_KEYPOINT_CONFIDENCE &&
          Number.isFinite(p.x) &&
          Number.isFinite(p.y)
          ? p
          : null;
      },
      [ls, rs, lh, rh, lk, rk] = [5, 6, 11, 12, 13, 14].map(joint),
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
      [kneeLeft, kneeRight] = lk && rk ? [lk, rk] : row(0.75);
    found.push({
      look,
      order: look * 1e5 + i,
      box,
      score,
      ankles,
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
  let looks = 0;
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
  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  type Found = { candidate: Candidate; foot: Point };
  const kept: Found[] = [],
    doubtful = new Set<Found>();
  let repeated = 0,
    offCourt = 0,
    spectators = 0,
    unsorted = false;
  for (const c of candidates) {
    const foot = footPoint(c.ankles, c.box),
      same = kept.flatMap((k) => {
        const shared = overlap(k.candidate.box, c.box),
          union = size(k.candidate.box) + size(c.box) - shared,
          inside = shared / Math.min(size(k.candidate.box), size(c.box)),
          gap = Math.hypot(
            (k.foot.x - foot.x) * pixels.width,
            (k.foot.y - foot.y) * pixels.height,
          ),
          tall = (c.box[3] - c.box[1]) * pixels.height;
        return shared / union > 0.45 || (inside > 0.8 && gap < tall * 0.12)
          ? [{ k, twin: gap < tall * 0.12 }]
          : [];
      });
    if (same.length) {
      // The same feet seen twice need no review,
      // and a second look often draws one person's box or stride differently
      const rivals = same.filter(
        (s) =>
          s.k.candidate.look === c.look &&
          s.k.candidate.score < c.score * 1.5,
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
  let seen: Look[] | null = null;
  if (options.look)
    try {
      seen = await playerLooks(
        pixels,
        kept.map(({ candidate }) => candidate.box),
        options.look,
      );
    } catch {
      // Everyone found is still worth showing, only without teams
      unsorted = true;
    }
  const people = kept
    .map((k, i) => ({
      ...k,
      k,
      ...(seen?.[i] ?? { player: 1, kit: [] }),
      floor:
        options.floor?.(k.foot, k.candidate.box[3] - k.candidate.box[1]) ?? 1,
    }))
    .filter(({ candidate, player, floor }) => {
      if (candidate.score < sure) return seen && player >= FAINT_PLAYER;
      if (player >= SPECTATOR || floor >= OFF_FLOOR) return true;
      spectators++;
      return false;
    });
  const full = people.length > MAX_PEOPLE;
  // Players matter most when not everyone fits
  if (full) people.sort((a, b) => b.player - a.player).splice(MAX_PEOPLE);
  const contacts: Contact[] = [];
  const sorted = seen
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
    const { candidate: c, foot } = people[i],
      team = sorted?.teams[i];
    contacts.push({
      id: id(),
      label: nextContactLabel(contacts),
      ...(team ? { team } : {}),
      image: foot,
      status: "uncertain",
      box: c.box,
      proposalAnkles: c.ankles,
      proposalAnkleKeypointCount: c.ankles.length === 1 ? 1 : 2,
      proposalAnkleOutsideBoxWithinMargin: c.outside,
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
    doubtful.has(people[i].k) ? [contacts[at].label] : [],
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
