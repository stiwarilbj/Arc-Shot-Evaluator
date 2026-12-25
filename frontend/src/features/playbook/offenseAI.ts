import { clamp, clampCourt, courtBoundsFeet, fromCourtFeet, segmentClearanceFeet, toCourtFeet } from "./courtFeet.ts";
import { STRIP_ZONE_FEET } from "./defenseAI.ts";
import { laneThreat } from "./passingLanes.ts";
import { preparedHasBadge as hasBadge, preparedPlayerRating as rating } from "./simulationAttributes.ts";
import type { AILevel, AIVersion, CourtPoint, PlaybookMarker } from "./types.ts";

/** Lookahead planner for the ball handler. It imagines each shot, pass, and
 * drive playing out against moving defenders, then ranks the outcomes. It only
 * reads court state; the engine still executes and scores the chosen action. */
export type OffenseLevel = Exclude<AILevel, "standard">;
export type OffenseProfile = {
  /** Time between live reads */
  readIntervalMs: number;
  /** Actions and time the offense may add after the drawn play */
  maxActions: number; maxWindowMs: number;
  /** Actions imagined ahead of the next one, and how many leading ideas get that look */
  lookahead: 0 | 1; beam: number;
  /** How much better a new action must look before the offense passes up a shot */
  patience: number;
  offBallReach: number; offBallHoldMs: number;
  /** Second generation: keep reading during the dribble. A drive that stops
   * gaining ground for this long must become a new move, a pass, or a shot. */
  cutOffMs?: number;
  /** Second generation: most a possession's seed can move a read's value */
  closeCall?: number;
  /** Third generation: the same for the first read, when there is time to recover */
  openingCall?: number;
  /** Second generation: shots below this quality wait while there is time */
  settleQuality?: number;
  /** Second generation: how long to hold a drawn pass a defender would steal */
  passPatienceMs?: number;
  /** Second generation: give up on a drawn pass that stays covered */
  leavesCoveredPass?: boolean;
  /** Third generation: call for a ball screen when nothing better than this
   * quality is open, up to this many times in a possession */
  screens?: { below: number; most: number };
  /** Fourth generation: work for a make. Below the make line a shot waits until
   * this share of the time is gone, unless every other idea is this much worse. */
  poise?: { settleQuality: number; until: number; tolerance: number };
  /** Fourth generation: judge a shot by the contest at its release, not by the
   * space there is when the shooter starts the motion */
  readsRelease?: boolean;
  /** Fourth generation: finish on either side of the rim instead of only
   * straight at it, and step around a defender from close range */
  finishes?: { feet: number; angles: readonly number[] };
  /** Fourth generation: how much a player without the ball weighs the space they
   * give the ball handler against their own shot */
  spacesForBall?: number;
  /** Fourth generation: the same teammate can be found again after this many other actions */
  reusePassAfter?: number;
  /** Fourth generation: give the ball up before two defenders can knock it loose */
  avoidsCrowds?: boolean;
};
export const OFFENSE_PROFILES: Record<OffenseLevel, OffenseProfile> = {
  pro: { readIntervalMs: 250, maxActions: 4, maxWindowMs: 5000, lookahead: 0, beam: 0, patience: 0.06, offBallReach: 1.15, offBallHoldMs: 650 },
  elite: { readIntervalMs: 150, maxActions: 6, maxWindowMs: 7000, lookahead: 1, beam: 5, patience: 0.03, offBallReach: 1.4, offBallHoldMs: 500 },
};

/** Second generation. The first stays as it was so its recordings still match. */
export const LIVE_OFFENSE_PROFILES: Record<OffenseLevel, OffenseProfile> = {
  pro: { ...OFFENSE_PROFILES.pro, cutOffMs: 500, closeCall: 0.06, settleQuality: 54, passPatienceMs: 400 },
  elite: { ...OFFENSE_PROFILES.elite, maxActions: 8, maxWindowMs: 8000, cutOffMs: 350, closeCall: 0.04, settleQuality: 64, passPatienceMs: 900, leavesCoveredPass: true },
};

/** Third generation: values threes by their own make line and runs ball screens. */
export const COMPLETE_OFFENSE_PROFILES: Record<OffenseLevel, OffenseProfile> = {
  pro: { ...LIVE_OFFENSE_PROFILES.pro, openingCall: 0.3, screens: { below: 62, most: 1 } },
  elite: { ...LIVE_OFFENSE_PROFILES.elite, openingCall: 0.3, screens: { below: 67, most: 2 } },
};

/** Fourth generation: works for a make and sees the contest coming. */
export const POISED_OFFENSE_PROFILES: Record<OffenseLevel, OffenseProfile> = {
  pro: { ...COMPLETE_OFFENSE_PROFILES.pro, readsRelease: true, avoidsCrowds: true, finishes: { feet: 1.8, angles: [-1.2, 1.2] } },
  elite: { ...COMPLETE_OFFENSE_PROFILES.elite, maxActions: 10, maxWindowMs: 10000, readsRelease: true, reusePassAfter: 3, avoidsCrowds: true, spacesForBall: 1,
    poise: { settleQuality: 68, until: 0.8, tolerance: 1 }, finishes: { feet: 1.8, angles: [-1.2, 1.2] } },
};
export const OFFENSE_PROFILES_BY_VERSION: Record<AIVersion, Record<OffenseLevel, OffenseProfile>> = { 1: OFFENSE_PROFILES, 2: LIVE_OFFENSE_PROFILES, 3: COMPLETE_OFFENSE_PROFILES, 4: POISED_OFFENSE_PROFILES };

/** The engine counts a finished shot as made from this quality upward. */
export const MAKE_LINE_QUALITY = 68;
/** Range alone keeps even a wide-open three under the line above, so threes have
 * had their own since the third generation. */
export const THREE_MAKE_LINE_QUALITY = 48;
export function makeLineFor(aiVersion: AIVersion | undefined, points: 2 | 3) {
  return (aiVersion ?? 1) >= 3 && points === 3 ? THREE_MAKE_LINE_QUALITY : MAKE_LINE_QUALITY;
}

export type OffensePlan = {
  kind: "shot" | "pass" | "drive";
  playerId: number;
  target: CourtPoint;
  /** Bend point for a drive that goes around its defender */
  control: CourtPoint | null;
  durationMs: number;
  quality: number;
  points: 2 | 3;
  value: number;
  receiverGap: number;
  laneGap: number;
  /** What the offense expects to do next, when that beats shooting right away */
  next: "pass" | "drive" | null;
};
export type OffenseSituation = {
  players: PlaybookMarker[]; defenders: PlaybookMarker[]; handlerId: number; hoop: CourtPoint;
  /** Player each defender is responsible for right now */
  marks: ReadonlyMap<number, number>;
  usedPasses: ReadonlySet<string>;
  /** How firmly this defense holds its ground against a driver (0–1) */
  resistance: number;
  /** Second generation: quality a finish loses to contact, how far defenders
   * can reach into a passing lane, and a heading that is already cut off */
  live?: { contactCost: number; stealReachFeet: number | null; blockedHeading: CourtPoint | null };
  /** Third generation: quality a three needs to go in */
  threeMakeLine?: number;
  /** Third generation: how fast this defense runs at a catch, in feet per second */
  closeoutSpeed?: number;
  shot: ShotForecast;
  /** Fourth generation: how far away defenders still run at a shot */
  swarmFeet?: number;
  /** Fourth generation: how close and how long two defenders need to strip a dribble */
  strips?: { feet: number; ms: number; alreadyMs: number };
  /** Fourth generation: how everyone is moving right now, in feet per second */
  motion?: { handler: Feet; defenders: Feet[] };
};
/** Motion at the instant of release. Left out, the shot is judged standing still. */
export type ReleaseMotion = { shooter: Feet; defenders: Feet[]; after: "catch" | "drive" | null };
export type ShotForecast = (players: PlaybookMarker[], defenders: PlaybookMarker[], shooter: PlaybookMarker, motion?: ReleaseMotion) => { quality: number; points: 2 | 3 };

/** Shot quality converted to expected return, leaning on the engine's make line
 * so a likely finish beats a farther shot with a similar raw average. The third
 * generation's forecasts land closer, so it trusts them more near the line. */
export function shotReturn(quality: number, points: 2 | 3, threeMakeLine?: number) {
  const make = 1 / (1 + Math.exp(((points === 3 ? threeMakeLine ?? MAKE_LINE_QUALITY : MAKE_LINE_QUALITY) - quality) / (threeMakeLine === undefined ? 4 : 2)));
  // A poor three is not worth half as much again as a poor two, so the extra
  // point mostly counts once the shot is likely to go in. With their own make
  // line, threes earn it there alone and a forced one is worth very little.
  return (2 + (threeMakeLine === undefined ? (points - 2) * 0.3 : 0)) * 0.45 * quality / 100 + points * 0.55 * make;
}

type Feet = { x: number; y: number };
const PLAN_STEP_SECONDS = 0.1;
const DEFENDER_REACTION_SECONDS = 0.15;
/** What a planned pass time leaves out: the ball getting up to speed, then the
 * gather between a catch and the release that follows it. */
const PASS_TO_RELEASE_SECONDS = 0.23 + 0.27;
const gap = (a: Feet, b: Feet) => Math.hypot(a.x - b.x, a.y - b.y);
function toward(from: Feet, to: Feet, distance: number): Feet {
  const length = gap(from, to);
  return length < 0.001 ? { ...from } : { x: from.x + (to.x - from.x) / length * distance, y: from.y + (to.y - from.y) / length * distance };
}
/** A step behind the arc, where a catch counts as a three. */
const ARC_CATCH_FEET = 24.6;
const inside = (point: Feet): Feet => ({ x: clamp(point.x, courtBoundsFeet.left + 1, courtBoundsFeet.right - 1), y: clamp(point.y, courtBoundsFeet.top + 1, courtBoundsFeet.bottom - 1) });

/** Quality a contested finish usually loses to a defense that holds its ground. */
export const driveContactCost = (resistance: number) => 2 + resistance * 11;

/** Duration the engine gives an improvised drive; quicker than a drawn cut. */
export function plannedDriveMs(distanceFeet: number) {
  return Math.max(600, distanceFeet * 1.3 / 19 * 1000 + 250);
}
export function plannedPassMs(distanceFeet: number, receiverTravelFeet = 0) {
  return Math.max(500, distanceFeet * 1.5 / 42 * 1000, receiverTravelFeet > 0.5 ? receiverTravelFeet / 14 * 1000 + 300 : 0);
}

type Outcome = { mover: Feet; defenders: Feet[]; blocked: boolean; /** Defender velocity as the move ends */ velocities: Feet[] };
/** Move one offensive player along a path while defenders react. Contact slows
 * the runner by how firmly this defense holds its ground, so a crowded lane
 * finishes short instead of scoring. */
function imagine(players: Feet[], defenders: Feet[], marks: Array<number>, moverIndex: number, path: Feet[], seconds: number, hoop: Feet, resistance: number, closeoutSpeed: number | null = null, strips?: OffenseSituation["strips"]): Outcome {
  const lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + gap(path[i - 1], path[i]));
  const total = lengths.at(-1)!;
  const at = (distance: number) => {
    for (let i = 1; i < path.length; i++) if (lengths[i] >= distance) {
      const amount = (distance - lengths[i - 1]) / Math.max(0.001, lengths[i] - lengths[i - 1]);
      return { x: path[i - 1].x + (path[i].x - path[i - 1].x) * amount, y: path[i - 1].y + (path[i].y - path[i - 1].y) * amount };
    }
    return { ...path.at(-1)! };
  };
  const moved = defenders.map((point) => ({ ...point }));
  const speed = Math.min(19, Math.max(5, total / seconds * 1.3));
  let mover = { ...players[moverIndex] }, travelled = 0, pace = 0, crowdedMs = strips?.alreadyMs ?? 0, stripped = false;
  let helper = -1, helperGap = 20;
  moved.forEach((point, index) => {
    if (marks[index] === moverIndex) return;
    const distance = gap(point, toward(hoop, mover, 4));
    if (distance < helperGap) { helperGap = distance; helper = index; }
  });
  // Whoever is nearest runs at a catch, whether or not it is their player.
  const landing = path.at(-1)!;
  let before = moved.slice();
  const closer = closeoutSpeed != null ? moved.reduce((best, point, index) => best < 0 || gap(point, landing) < gap(moved[best], landing) ? index : best, -1) : -1;
  for (let time = 0; time < seconds; time += PLAN_STEP_SECONDS) {
    pace = Math.min(speed, pace + 34 * PLAN_STEP_SECONDS);
    const wanted = at(Math.min(total, travelled + pace * PLAN_STEP_SECONDS));
    let contact = 0;
    for (const point of moved) if (gap(point, wanted) < 2.4 && gap(point, wanted) < gap(point, mover)) contact += 1;
    if (contact) pace *= Math.max(0.1, 1 - resistance * Math.min(1.5, contact));
    travelled = Math.min(total, travelled + pace * PLAN_STEP_SECONDS);
    mover = at(travelled);
    if (strips) {
      crowdedMs = gap(mover, hoop) <= STRIP_ZONE_FEET && moved.filter((point) => gap(point, mover) <= strips.feet + 0.3).length > 1 ? crowdedMs + PLAN_STEP_SECONDS * 1000 : 0;
      if (crowdedMs >= strips.ms - 60) stripped = true;
    }
    before = moved.slice();
    if (time < DEFENDER_REACTION_SECONDS) continue;
    const reach = Math.min(12.5, 28 * (time - DEFENDER_REACTION_SECONDS + PLAN_STEP_SECONDS)) * PLAN_STEP_SECONDS;
    moved.forEach((point, index) => {
      const target = index === closer || marks[index] === moverIndex ? toward(mover, hoop, Math.min(2.2, gap(mover, hoop)))
        : index === helper && gap(mover, hoop) < 20 ? toward(hoop, mover, Math.min(4, gap(mover, hoop) * 0.6)) : null;
      if (!target) return;
      const distance = gap(point, target);
      const pace = index === closer ? Math.min(closeoutSpeed!, 28 * (time - DEFENDER_REACTION_SECONDS + PLAN_STEP_SECONDS)) * PLAN_STEP_SECONDS : reach;
      if (distance > 0.05) moved[index] = toward(point, target, Math.min(distance, pace));
    });
  }
  // The engine allows a little extra time to finish a contested route.
  const velocities = moved.map((point, index) => ({ x: (point.x - before[index].x) / PLAN_STEP_SECONDS, y: (point.y - before[index].y) / PLAN_STEP_SECONDS }));
  if (stripped || total - travelled > pace * 0.4 + 1.5) return { mover, defenders: moved, blocked: true, velocities };
  return { mover: path.at(-1)!, defenders: moved, blocked: false, velocities };
}

/** Time between starting a shot and the ball leaving the shooter's hand. */
const RELEASE_SECONDS = 0.27;
const RELEASE_STEP_SECONDS = 0.03;
const BODY_FEET = 2;
/** Follow the closeout through the shooting motion. The nearest defender always
 * comes, and a second one joins from close by, or everyone when they swarm. */
function imagineRelease(shooter: Feet, velocity: Feet, defenders: Feet[], velocities: Feet[], hoop: Feet, swarmFeet: number | undefined) {
  const order = defenders.map((point, index) => ({ index, distance: gap(point, shooter) })).sort((a, b) => a.distance - b.distance || a.index - b.index);
  let position = { ...shooter }, speed = { ...velocity };
  const moved = defenders.map((point) => ({ ...point })), pace = velocities.map((item) => ({ ...item }));
  for (let time = 0; time < RELEASE_SECONDS - 1e-6; time += RELEASE_STEP_SECONDS) {
    const length = Math.hypot(speed.x, speed.y), slowed = Math.max(0, length - 34 * RELEASE_STEP_SECONDS);
    speed = length < 0.001 ? { x: 0, y: 0 } : { x: speed.x / length * slowed, y: speed.y / length * slowed };
    position = { x: position.x + speed.x * RELEASE_STEP_SECONDS, y: position.y + speed.y * RELEASE_STEP_SECONDS };
    order.forEach(({ index, distance }, rank) => {
      const at = moved[index];
      const target = rank === 0 && distance <= 19 ? toward(position, hoop, Math.min(1, gap(position, hoop))) : rank > 0 && distance <= (swarmFeet ?? (rank === 1 ? 13 : 0)) ? toward(position, at, 1.8) : at;
      const away = gap(at, target), wanted = Math.min(15, away * 5);
      const desired = away > 0.001 ? { x: (target.x - at.x) / away * wanted, y: (target.y - at.y) / away * wanted } : { x: 0, y: 0 };
      const change = { x: desired.x - pace[index].x, y: desired.y - pace[index].y }, amount = Math.hypot(change.x, change.y), limit = 28 * RELEASE_STEP_SECONDS;
      const share = amount > limit ? limit / amount : 1;
      pace[index] = { x: pace[index].x + change.x * share, y: pace[index].y + change.y * share };
      const next = { x: at.x + pace[index].x * RELEASE_STEP_SECONDS, y: at.y + pace[index].y * RELEASE_STEP_SECONDS };
      // Bodies meet two feet apart, and whoever gets there stops.
      if (gap(next, position) < BODY_FEET && gap(next, position) < gap(at, position)) { pace[index] = { x: 0, y: 0 }; moved[index] = gap(at, position) > BODY_FEET ? toward(position, at, BODY_FEET) : at; }
      else moved[index] = next;
    });
  }
  return { shooter: position, velocity: speed, defenders: moved, velocities: pace };
}
/** What the forecast above still misses on average, in quality points. */
const RELEASE_MISS = { shot: 1.5, pass: 0, drive: 2.5 };

function curved(start: Feet, end: Feet, bend: number): { path: Feet[]; control: Feet | null } {
  if (!bend) return { path: [start, end], control: null };
  const length = Math.max(0.01, gap(start, end));
  const control = inside({ x: (start.x + end.x) / 2 - (end.y - start.y) / length * bend, y: (start.y + end.y) / 2 + (end.x - start.x) / length * bend });
  return { control, path: Array.from({ length: 9 }, (_, index) => {
    const t = index / 8, u = 1 - t;
    return { x: u * u * start.x + 2 * u * t * control.x + t * t * end.x, y: u * u * start.y + 2 * u * t * control.y + t * t * end.y };
  }) };
}

export function planOffense(situation: OffenseSituation, profile: OffenseProfile): OffensePlan[] {
  const hoop = toCourtFeet(situation.hoop);
  const marksFor = (players: PlaybookMarker[], defenders: PlaybookMarker[]) => {
    const feet = players.map(toCourtFeet);
    return defenders.map((defender) => {
      const known = players.findIndex((player) => player.id === situation.marks.get(defender.id));
      if (known >= 0) return known;
      const point = toCourtFeet(defender);
      return feet.reduce((best, player, index) => gap(player, point) < gap(feet[best], point) ? index : best, 0);
    });
  };

  const calibrated = situation.threeMakeLine !== undefined;
  const foresees = Boolean(profile.readsRelease && situation.motion);
  const still = { x: 0, y: 0 };
  /** What a shot is worth once it leaves the hand, with the contest it draws. */
  function judge(players: PlaybookMarker[], defenders: PlaybookMarker[], shooterIndex: number, velocity: Feet, velocities: Feet[], after: ReleaseMotion["after"]) {
    if (!foresees) return situation.shot(players, defenders, players[shooterIndex]);
    const release = imagineRelease(toCourtFeet(players[shooterIndex]), velocity, defenders.map(toCourtFeet), velocities, hoop, situation.swarmFeet);
    const shooter = { ...players[shooterIndex], ...clampCourt(fromCourtFeet(release.shooter)) };
    const look = situation.shot(players.map((player, index) => index === shooterIndex ? shooter : player),
      defenders.map((defender, index) => ({ ...defender, ...clampCourt(fromCourtFeet(release.defenders[index])) })), shooter,
      { shooter: release.velocity, defenders: release.velocities, after });
    return after ? look : { ...look, quality: clamp(look.quality - RELEASE_MISS.shot, 0, 100) };
  }

  function explore(players: PlaybookMarker[], defenders: PlaybookMarker[], handlerId: number, marks: number[], depth: number, blockedPairs: ReadonlySet<string>, full: boolean): OffensePlan[] {
    const handlerIndex = players.findIndex((player) => player.id === handlerId), handler = players[handlerIndex];
    if (!handler) return [];
    const playerFeet = players.map(toCourtFeet), defenderFeet = defenders.map(toCourtFeet), from = playerFeet[handlerIndex];
    const nearest = (point: Feet) => defenderFeet.length ? Math.min(...defenderFeet.map((defender) => gap(defender, point))) : 19;
    // Looking further ahead, only where everyone stands matters.
    const shot = full ? judge(players, defenders, handlerIndex, situation.motion?.handler ?? still, situation.motion?.defenders ?? [], null) : situation.shot(players, defenders, handler);
    const plans: Array<OffensePlan & { after?: { players: PlaybookMarker[]; defenders: PlaybookMarker[] } }> = [{
      kind: "shot", playerId: handlerId, target: { x: handler.x, y: handler.y }, control: null, durationMs: 0, ...shot,
      value: shotReturn(shot.quality, shot.points, situation.threeMakeLine), receiverGap: nearest(from), laneGap: Number.POSITIVE_INFINITY, next: null,
    }];

    const consider = (kind: "pass" | "drive", moverIndex: number, path: Feet[], control: Feet | null, milliseconds: number, laneGap: number, cost: number) => {
      const closeout = kind === "pass" && situation.closeoutSpeed !== undefined ? situation.closeoutSpeed : null;
      // The release forecast covers the shooting motion itself.
      const settling = closeout == null ? 0 : PASS_TO_RELEASE_SECONDS - (foresees ? RELEASE_SECONDS : 0);
      const strips = kind === "drive" && situation.strips ? { ...situation.strips, alreadyMs: full ? situation.strips.alreadyMs : 0 } : undefined;
      const result = imagine(playerFeet, defenderFeet, marks, moverIndex, path, milliseconds / 1000 + settling, hoop, situation.resistance, closeout, strips);
      if (result.blocked) return;
      const end = clampCourt(fromCourtFeet(path.at(-1)!)), mover = players[moverIndex];
      const after = {
        players: players.map((player, index) => index === moverIndex ? { ...player, ...clampCourt(fromCourtFeet(result.mover)) } : player),
        defenders: defenders.map((defender, index) => ({ ...defender, ...clampCourt(fromCourtFeet(result.defenders[index])) })),
      };
      const outcome = judge(after.players, after.defenders, moverIndex, still, result.velocities, kind === "pass" ? "catch" : "drive");
      // A shot straight out of a catch or drive gives up a little to motion and
      // closeouts. The third generation already sees the closeout coming.
      const lost = foresees ? kind === "drive" ? RELEASE_MISS.drive : RELEASE_MISS.pass : kind === "drive" ? (situation.live?.contactCost ?? driveContactCost(situation.resistance)) - (calibrated ? 3 : 0) : calibrated ? 0 : 2;
      const quality = clamp(outcome.quality - lost, 0, 100);
      plans.push({ kind, playerId: mover.id, target: end, control: control ? clampCourt(fromCourtFeet(control)) : null, durationMs: milliseconds,
        quality, points: outcome.points, value: shotReturn(quality, outcome.points, situation.threeMakeLine) - cost - milliseconds / 1000 * 0.02,
        receiverGap: result.defenders.length ? Math.min(...result.defenders.map((defender) => gap(defender, result.mover))) : 19, laneGap, next: null, after });
    };

    for (const [index, receiver] of players.entries()) {
      if (index === handlerIndex || blockedPairs.has(`${handlerId}>${receiver.id}`)) continue;
      const here = playerFeet[index], rimDistance = gap(here, hoop);
      const spots: Feet[] = [here];
      if (full && rating(receiver, "finishing") >= 2 && rimDistance > 5 && rimDistance < 22) spots.push(inside(toward(hoop, here, 2.8)));
      // Standing on the arc is the worst of both, so catch it a step behind.
      if (situation.threeMakeLine && rating(receiver, "threePoint") >= 3 && rimDistance > 18 && rimDistance < ARC_CATCH_FEET - 0.3) spots.push(inside(toward(hoop, here, ARC_CATCH_FEET)));
      if (full && rating(receiver, "threePoint") >= 4 && rimDistance > 19) {
        const away = defenderFeet.length ? defenderFeet.reduce((best, point) => gap(point, here) < gap(best, here) ? point : best) : hoop;
        const side = Math.sign((here.x - away.x) * (here.y - hoop.y) - (here.y - away.y) * (here.x - hoop.x)) || 1;
        spots.push(inside({ x: here.x + (here.y - hoop.y) / rimDistance * 4.5 * side, y: here.y - (here.x - hoop.x) / rimDistance * 4.5 * side }));
      }
      for (const [spotIndex, spot] of spots.entries()) {
        const target = fromCourtFeet(spot), travel = gap(here, spot), distance = gap(from, spot);
        if (distance < 5) continue;
        const milliseconds = plannedPassMs(distance, spotIndex ? travel : 0);
        if (milliseconds > 1500) continue;
        const laneGap = segmentClearanceFeet(handler, target, defenders);
        const reach = situation.live?.stealReachFeet ?? null;
        // Defenders who can steal are judged by whether they beat the ball there.
        const threat = reach == null ? null : laneThreat(handler, target, milliseconds, defenders, reach);
        if (reach == null ? laneGap < 2 : (threat?.margin ?? -1) > -0.04) continue;
        const catchBonus = (hasBadge(handler, "playmaker") ? 0.05 : 0) + (hasBadge(receiver, "catch-and-shoot") && rimDistance > 19 ? 0.05 : 0);
        consider("pass", index, spotIndex ? [here, spot] : [here, here], null, milliseconds, laneGap,
          (reach == null ? clamp((3.5 - laneGap) * 0.08, 0, 0.12) : clamp(((threat?.margin ?? -1) + 0.3) * 0.5, 0, 0.13)) - catchBonus);
      }
    }

    const hoopDistance = gap(from, hoop);
    if (hoopDistance > (profile.finishes ? 1.5 : 4.5) && hoopDistance <= 34) {
      const base = Math.atan2(from.y - hoop.y, from.x - hoop.x);
      const drives: Array<{ end: Feet; bend: number }> = [];
      if (rating(handler, "finishing") >= 2) for (const angle of full ? [0, -0.7, 0.7] : [0]) {
        const end = { x: hoop.x + Math.cos(base + angle) * 2.8, y: hoop.y + Math.sin(base + angle) * 2.8 };
        for (const bend of full ? [0, -5, 5] : [-4.5, 4.5]) drives.push({ end, bend });
      }
      if (profile.finishes && full && rating(handler, "finishing") >= 2) for (const angle of profile.finishes.angles) {
        const end = { x: hoop.x + Math.cos(base + angle) * profile.finishes.feet, y: hoop.y + Math.sin(base + angle) * profile.finishes.feet };
        drives.push({ end, bend: 0 });
        if (hoopDistance > 8) drives.push({ end, bend: angle > 0 ? -5 : 5 });
      }
      if (full && rating(handler, "midrange") >= 4 && hoopDistance > 14) drives.push({ end: toward(hoop, from, 9), bend: 0 }, { end: toward(hoop, from, 9), bend: 4 }, { end: toward(hoop, from, 9), bend: -4 });
      if (full && rating(handler, "threePoint") >= 4 && hoopDistance > 20) for (const side of [-1, 1]) drives.push({
        end: { x: from.x + (from.y - hoop.y) / hoopDistance * 7 * side, y: from.y - (from.x - hoop.x) / hoopDistance * 7 * side }, bend: 0 });
      // Stuck far from the rim: probe partway in from either side to bend the defense.
      if (full && hoopDistance > 21) for (const angle of [-0.45, 0, 0.45]) drives.push({
        end: { x: hoop.x + Math.cos(base + angle) * (hoopDistance - 9), y: hoop.y + Math.sin(base + angle) * (hoopDistance - 9) }, bend: 0 });
      // Cut off: slide sideways to open a new angle instead of pushing ahead.
      if (full && situation.live?.blockedHeading && hoopDistance > 7) for (const side of [-1, 1]) drives.push({
        end: { x: from.x + (from.y - hoop.y) / hoopDistance * 8 * side, y: from.y - (from.x - hoop.x) / hoopDistance * 8 * side }, bend: 0 });
      const badge = (hasBadge(handler, "slasher") ? 0.05 : 0) + (hasBadge(handler, "off-dribble-creator") ? 0.03 : 0);
      for (const drive of drives) {
        const end = inside(drive.end), route = curved(from, end, drive.bend);
        const blocked = full && situation.live?.blockedHeading;
        if (blocked) {
          // Cut off this way already, so a new move has to change direction.
          const step = route.path.find((point) => gap(point, from) > 3) ?? end, length = Math.max(0.01, gap(step, from));
          if (((step.x - from.x) * blocked.x + (step.y - from.y) * blocked.y) / length > 0.8) continue;
        }
        const distance = route.path.reduce((sum, point, index) => sum + (index ? gap(route.path[index - 1], point) : 0), 0);
        const others = playerFeet.filter((_, index) => index !== handlerIndex);
        if (others.some((other) => gap(other, end) < 3 || route.path.some((point) => gap(other, point) < 1.8))) continue;
        consider("drive", handlerIndex, route.path, route.control, plannedDriveMs(distance), Math.min(20, ...route.path.map(nearest)), 0.03 - badge);
      }
    }

    if (depth > 0) for (const plan of plans.filter((item) => item.after).sort((a, b) => b.value - a.value).slice(0, profile.beam)) {
      const used = plan.kind === "pass" ? new Set([...blockedPairs, `${handlerId}>${plan.playerId}`]) : blockedPairs;
      const next = explore(plan.after!.players, plan.after!.defenders, plan.playerId, marks, depth - 1, used, false).find((item) => item.kind !== "shot");
      // Defenders are less predictable two actions out, so a follow-up is discounted.
      const later = next ? next.value * 0.86 - 0.03 : -1;
      if (next && later > plan.value) { plan.value = later; plan.next = next.kind as "pass" | "drive"; }
    }
    return plans.sort((a, b) => b.value - a.value || a.playerId - b.playerId || a.kind.localeCompare(b.kind) || a.target.x - b.target.x || a.target.y - b.target.y)
      .map(({ after: _after, ...plan }) => plan);
  }
  return explore(situation.players, situation.defenders, situation.handlerId, marksFor(situation.players, situation.defenders), profile.lookahead, situation.usedPasses, true);
}

export type OffBallSituation = {
  player: PlaybookMarker; anchor: CourtPoint; ball: CourtPoint; hoop: CourtPoint;
  players: PlaybookMarker[]; defenders: PlaybookMarker[]; handlerId: number | null;
  /** Spots other off-ball players have already claimed */
  claimed: CourtPoint[];
  reachFeet: number; style: "spacing" | "cuts" | "read-react"; driving: boolean;
  shot: OffenseSituation["shot"];
  threeMakeLine?: number;
  /** Fourth generation: weight on the look this spacing gives the ball handler */
  spacesForBall?: number;
};
/** Pick the off-ball spot that would hurt the defense most if the ball arrived:
 * open catch, clear passing lane, useful spacing, and room for the driver. */
export function planOffBallSpot(situation: OffBallSituation): { target: CourtPoint; cutting: boolean } {
  const { player, players, defenders, style } = situation;
  const anchor = toCourtFeet(situation.anchor), ball = toCourtFeet(situation.ball), hoop = toCourtFeet(situation.hoop), here = toCourtFeet(player);
  const others = players.filter((other) => other.id !== player.id && other.id !== situation.handlerId).map(toCourtFeet);
  const guards = defenders.map(toCourtFeet), claimed = situation.claimed.map(toCourtFeet);
  const hoopDistance = Math.max(0.01, gap(anchor, hoop));
  const radial = { x: (anchor.x - hoop.x) / hoopDistance, y: (anchor.y - hoop.y) / hoopDistance };
  const options: Array<{ point: Feet; cut: boolean }> = [{ point: anchor, cut: false }];
  for (const amount of [0.55, 1]) {
    const reach = situation.reachFeet * amount;
    for (const side of [-1, 1]) {
      options.push({ point: { x: anchor.x - radial.y * reach * side, y: anchor.y + radial.x * reach * side }, cut: false });
      options.push({ point: { x: anchor.x + radial.x * reach * 0.6 - radial.y * reach * 0.6 * side, y: anchor.y + radial.y * reach * 0.6 + radial.x * reach * 0.6 * side }, cut: false });
    }
    options.push({ point: { x: anchor.x + radial.x * reach, y: anchor.y + radial.y * reach }, cut: false });
    if (style !== "spacing" && hoopDistance > 5 && rating(player, "finishing") >= 2) options.push({ point: toward(anchor, hoop, Math.min(reach, hoopDistance - 3)), cut: true });
  }
  if (situation.threeMakeLine && rating(player, "threePoint") >= 3 && Math.abs(hoopDistance - ARC_CATCH_FEET) <= situation.reachFeet) options.push({ point: toward(hoop, anchor, ARC_CATCH_FEET), cut: false });
  let best = { point: anchor, cut: false }, bestScore = -Infinity;
  const handler = situation.spacesForBall ? players.find((other) => other.id === situation.handlerId) : undefined;
  // A driver will shoot from the rim, so make room for them there.
  const release = handler && situation.driving ? { ...handler, ...clampCourt(fromCourtFeet(toward(hoop, ball, Math.min(3, gap(hoop, ball))))) } : handler;
  for (const option of options) {
    const point = inside(option.point), marker = { ...player, ...clampCourt(fromCourtFeet(point)) };
    const mates = [...others, ...claimed];
    const mateGap = mates.length ? Math.min(...mates.map((mate) => gap(mate, point))) : 18;
    const ballGap = gap(point, ball);
    const shot = situation.shot(players.map((other) => other.id === player.id ? marker : other), defenders, marker);
    const lane = segmentClearanceFeet(situation.ball, marker, defenders);
    const guard = guards.length ? Math.min(...guards.map((defender) => gap(defender, point))) : 12;
    let score = shotReturn(shot.quality, shot.points, situation.threeMakeLine) + Math.min(guard, 12) * 0.022 + Math.min(lane, 6) * 0.025
      - Math.max(0, 11 - mateGap) * 0.05 - Math.max(0, 12 - ballGap) * 0.045 - Math.max(0, ballGap - 30) * 0.02 - gap(point, here) * 0.006;
    if (release) score += situation.spacesForBall! * situation.shot(players.map((other) => other.id === player.id ? marker : other.id === release.id ? release : other), defenders, release).quality / 100;
    if (option.cut) {
      // Cut only into open paint, and leave the lane to a driving teammate.
      const crowd = [...mates, ...guards].filter((body) => gap(body, point) < 4).length;
      score += (style === "cuts" ? 0.12 : 0) + (hasBadge(player, "cutter") ? 0.1 : 0) - crowd * 0.2 - (situation.driving ? 0.3 : 0);
    } else if (situation.driving && hoopDistance > 18 && gap(point, hoop) < 20) score -= 0.15;
    if (score > bestScore + 1e-9) { bestScore = score; best = { point, cut: option.cut }; }
  }
  return { target: clampCourt(fromCourtFeet(best.point)), cutting: best.cut };
}
