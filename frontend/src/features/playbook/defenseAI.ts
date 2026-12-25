import { clamp, clampCourt, fromCourtFeet, toCourtFeet } from "./courtFeet.ts";
import { preparedHasBadge as hasBadge, preparedPlayerRating as rating } from "./simulationAttributes.ts";
import type { AILevel, AIVersion, CourtPoint, DefenseScheme, DefenseStrategy, PlaybookMarker } from "./types.ts";
import type { DefensiveRole } from "./defensiveResponsibilities.ts";

/** Sharper individual reactions layered on the coordinated team defense. The
 * scheme, coverage, and duties stay exactly as chosen; this decides where each
 * defender should stand to carry out that job against what the ball is doing. */
export type DefenseLevel = Exclude<AILevel, "standard">;
export type DefenseProfile = {
  /** How completely a defender commits to the planned spot (0–1) */
  commitment: number;
  /** Assumed sliding speed when choosing where to cut off a drive */
  cutOffSpeed: number;
  /** Share of spare closeout time spent helping toward the paint */
  help: number;
  contestDistance: number;
  /** Feet of ground conceded while squared up to a driver */
  retreat: number;
  /** Body strength of a set defender; drivers use 3, a passive defender 2 */
  holdPriority: number;
  /** Second generation: how teammates cover for each other and play the pass */
  team?: {
    /** Feet saved before two defenders trade players, and time between trades */
    tradeFeet: number; tradeEveryMs: number;
    /** Let a nearby helper take the ball when its defender is beaten */
    lateSwitch: boolean;
    stealReachFeet: number;
    /** Seconds of head start wanted before leaving to jump a pass; null never leaves */
    jumpMargin: number | null;
  };
  /** Third generation: threes can hurt, so shooters are guarded like it */
  perimeter?: {
    /** Extra feet of help given up for each point of a shooter's threat above average */
    stayHome: number;
    /** Closest free defender takes a catch when its own defender is this many feet farther */
    rotateFeet: number;
  };
  /** Fourth generation: help defenders hold their ground against a driver too */
  wall?: {
    /** Body strength of a set helper, and how close the driver must be */
    holdPriority: number; withinFeet: number;
    /** Feet in front of the rim where the last defender meets the ball */
    meetFeet: number;
  };
  /** Fourth generation: once a shot starts nobody else can hurt the defense, so
   * everyone this close runs at the shooter */
  swarmFeet?: number;
  /** Fourth generation: two defenders this close to a dribble near the rim knock
   * the ball loose after this long. Needs steals to be on. */
  strips?: { feet: number; ms: number };
};
/** What a scouting offense expects from each level when it meets a defender. */
export const DEFENSE_RESISTANCE: Record<AILevel, number> = { standard: 0.1, pro: 0.16, elite: 0.22 };
export const DEFENSE_PROFILES: Record<DefenseLevel, DefenseProfile> = {
  pro: { commitment: 0.6, cutOffSpeed: 11, help: 0.6, contestDistance: 8, holdPriority: 4, retreat: 1.5 },
  elite: { commitment: 1, cutOffSpeed: 13, help: 0.85, contestDistance: 13, holdPriority: 7, retreat: 0.6 },
};

/** Second generation. The first stays as it was so its recordings still match. */
export const LIVE_DEFENSE_PROFILES: Record<DefenseLevel, DefenseProfile> = {
  pro: { ...DEFENSE_PROFILES.pro, team: { tradeFeet: 5, tradeEveryMs: 700, lateSwitch: false, stealReachFeet: 0.8, jumpMargin: null } },
  elite: { ...DEFENSE_PROFILES.elite, team: { tradeFeet: 3, tradeEveryMs: 450, lateSwitch: true, stealReachFeet: 0.95, jumpMargin: 0.08 } },
};
/** Third generation: Elite closes out on shooters as a team. */
export const COMPLETE_DEFENSE_PROFILES: Record<DefenseLevel, DefenseProfile> = {
  pro: LIVE_DEFENSE_PROFILES.pro,
  elite: { ...LIVE_DEFENSE_PROFILES.elite, perimeter: { stayHome: 2.5, rotateFeet: 2 } },
};
/** Fourth generation: helps at the rim, swarms a shot, and strips a crowded dribble. */
export const CONNECTED_DEFENSE_PROFILES: Record<DefenseLevel, DefenseProfile> = {
  pro: { ...COMPLETE_DEFENSE_PROFILES.pro, commitment: 0.8, wall: { holdPriority: 5, withinFeet: 5, meetFeet: 3 }, swarmFeet: 9, strips: { feet: 2.6, ms: 650 } },
  elite: { ...COMPLETE_DEFENSE_PROFILES.elite, wall: { holdPriority: 7, withinFeet: 6, meetFeet: 3 }, swarmFeet: 14, strips: { feet: 2.9, ms: 400 } },
};
export const DEFENSE_PROFILES_BY_VERSION: Record<AIVersion, Record<DefenseLevel, DefenseProfile>> = { 1: DEFENSE_PROFILES, 2: LIVE_DEFENSE_PROFILES, 3: COMPLETE_DEFENSE_PROFILES, 4: CONNECTED_DEFENSE_PROFILES };
/** How much each level really slows a driver it meets, and the quality a finish
 * through that contact gives up. */
export const LIVE_RESISTANCE: Record<AILevel, number> = { standard: 0.1, pro: 0.16, elite: 0.2 };
export const LIVE_CONTACT_COST: Record<AILevel, number> = { standard: 3, pro: 4, elite: 5.5 };

/** A dribble is safe from a second defender until it is this close to the rim. */
export const STRIP_ZONE_FEET = 15;
type Feet = { x: number; y: number };
const gap = (a: Feet, b: Feet) => Math.hypot(a.x - b.x, a.y - b.y);
function toward(from: Feet, to: Feet, distance: number): Feet {
  const length = gap(from, to);
  return length < 0.001 ? { ...from } : { x: from.x + (to.x - from.x) / length * distance, y: from.y + (to.y - from.y) / length * distance };
}

/** How far each coverage lets an off-ball defender leave their player. */
const HELP_BY_STRATEGY: Record<DefenseStrategy, number> = {
  off: 0, contain: 0.45, "deny-lanes": 0.3, switch: 0.6, "fight-over": 0.6, hedge: 0.65, "go-under": 0.7, drop: 0.75, "trap-rotate": 0.75, help: 0.85, "protect-paint": 1,
};

export type DefenderSituation = {
  defender: PlaybookMarker;
  /** Position chosen by the scheme and coverage */
  assigned: CourtPoint;
  role: DefensiveRole | null;
  man: PlaybookMarker | null;
  handler: PlaybookMarker; handlerVelocity: Feet;
  ball: CourtPoint; hoop: CourtPoint;
  onBall: boolean; zone: boolean; screenDuty: boolean; packLine: boolean;
  strategy: DefenseStrategy; driving: boolean; teamHelper: boolean;
  /** Live shooter and this defender's order by distance to them */
  shooter: PlaybookMarker | null; contestOrder: number;
  /** A pass on its way to this defender's player */
  incomingPass: CourtPoint | null;
};

function catchThreat(player: PlaybookMarker, hoopDistance: number) {
  if (hoopDistance <= 8) return rating(player, "finishing") + (hasBadge(player, "rim-finisher") ? 1 : 0);
  if (hoopDistance >= 21) return rating(player, "threePoint") + (hasBadge(player, "deep-range") || hasBadge(player, "catch-and-shoot") ? 1 : 0);
  return rating(player, "midrange") + (hasBadge(player, "off-dribble-creator") || hasBadge(player, "post-scorer") ? 0.7 : 0);
}
const cushionFor = (threat: number) => clamp(4.6 - (threat - 2) * 0.9, 1.9, 5.5);

/** First spot on the driver's likely route the defender can reach in time. */
function cutOffPoint(defender: Feet, handler: Feet, velocity: Feet, hoop: Feet, speed: number) {
  const rim = gap(handler, hoop), pace = Math.hypot(velocity.x, velocity.y);
  const direct = { x: (hoop.x - handler.x) / Math.max(0.01, rim), y: (hoop.y - handler.y) / Math.max(0.01, rim) };
  const heading = pace > 3 ? { x: direct.x * 0.55 + velocity.x / pace * 0.45, y: direct.y * 0.55 + velocity.y / pace * 0.45 } : direct;
  const length = Math.max(0.01, Math.hypot(heading.x, heading.y));
  for (let distance = 2.2; distance < rim - 1.5; distance += 0.8) {
    // The route bends back to the rim, so later points lean on the direct line.
    const lean = distance / Math.max(rim, 0.01);
    const point = {
      x: handler.x + (heading.x / length * (1 - lean) + direct.x * lean) * distance,
      y: handler.y + (heading.y / length * (1 - lean) + direct.y * lean) * distance,
    };
    if (gap(defender, point) / speed <= Math.max(0, distance - 1.8) / Math.max(7, pace) + 0.05) return point;
  }
  return toward(hoop, handler, Math.min(2.6, rim * 0.6));
}

/** Returns the defender's spot and whether reaching it needs a full sprint. */
export function planDefender(s: DefenderSituation, profile: DefenseProfile): { target: CourtPoint; urgent: boolean } {
  const at = toCourtFeet(s.defender), hoop = toCourtFeet(s.hoop), handler = toCourtFeet(s.handler), assigned = toCourtFeet(s.assigned);
  const finish = (target: Feet, urgent: boolean, commitment = profile.commitment) => ({
    target: clampCourt(fromCourtFeet({ x: assigned.x + (target.x - assigned.x) * commitment, y: assigned.y + (target.y - assigned.y) * commitment })),
    urgent: urgent && gap(at, target) > 0.8,
  });

  if (s.shooter) {
    // The nearest defender closes hard; one more leaves only when already close.
    const shooter = toCourtFeet(s.shooter), distance = gap(at, shooter);
    if (s.contestOrder === 0 && distance <= profile.contestDistance + 6) return finish(toward(shooter, hoop, Math.min(1, gap(shooter, hoop))), true);
    if (profile.swarmFeet && s.contestOrder > 0 && distance <= profile.swarmFeet) return finish(toward(shooter, at, 1.8), true, 1);
    if (s.contestOrder === 1 && distance <= profile.contestDistance) return finish(toward(shooter, at, 1.8), true);
    return { target: s.assigned, urgent: false };
  }
  // Screen coverage already decides over, under, switch, hedge, or drop.
  if (s.screenDuty) return { target: s.assigned, urgent: gap(at, assigned) > 4 };

  const rim = gap(handler, hoop);
  const closing = rim < 0.01 ? 0 : (s.handlerVelocity.x * (hoop.x - handler.x) + s.handlerVelocity.y * (hoop.y - handler.y)) / rim;
  if (s.onBall) {
    if (rim > 3.5 && (s.driving || closing > 2.5)) {
      // Already in front: slide with the dribble and give ground slowly, so the
      // driver has to go around a set body instead of walking it to the rim.
      const direct = { x: (hoop.x - handler.x) / rim, y: (hoop.y - handler.y) / rim };
      const away = { x: at.x - handler.x, y: at.y - handler.y }, ahead = away.x * direct.x + away.y * direct.y;
      const distance = Math.hypot(away.x, away.y);
      if (distance < 5.5 && ahead > distance * 0.72) {
        const side = away.x * -direct.y + away.y * direct.x;
        const drift = s.handlerVelocity.x * -direct.y + s.handlerVelocity.y * direct.x;
        const slide = clamp(drift * 0.28 - side, -4, 4);
        return finish({ x: at.x - direct.y * slide + direct.x * profile.retreat, y: at.y + direct.x * slide + direct.y * profile.retreat }, true, 1);
      }
      return finish(cutOffPoint(at, handler, s.handlerVelocity, hoop, profile.cutOffSpeed), true);
    }
    const cushion = s.strategy === "trap-rotate" ? 2.1 : cushionFor(catchThreat(s.handler, rim)) + (rim > 27 ? 1.5 : 0) + (s.strategy === "contain" ? 0.4 : 0);
    return finish(toward(handler, hoop, Math.min(cushion, rim * 0.6)), gap(at, handler) > 7);
  }
  if (s.driving && rim < 27) {
    if (s.role === "helper") return finish(toward(hoop, handler, clamp(rim * 0.42, 3, 7)), true);
    if (s.role === "rim-protector") return finish(toward(hoop, handler, profile.wall ? Math.min(profile.wall.meetFeet, rim * 0.6) : s.teamHelper ? 2.4 : Math.min(4, rim * 0.5)), true);
  }
  if (!s.man) {
    if (!s.zone || rim > 24) return { target: s.assigned, urgent: false };
    return finish(toward(assigned, toward(hoop, handler, Math.min(6, rim * 0.5)), Math.min(4, gap(assigned, hoop) * 0.3)), s.driving);
  }

  const man = toCourtFeet(s.man), manRim = gap(man, hoop), threat = catchThreat(s.man, manRim);
  if (s.incomingPass) {
    const landing = toCourtFeet(s.incomingPass);
    return finish(toward(landing, hoop, Math.min(cushionFor(threat) - 0.4, gap(landing, hoop) * 0.6)), true);
  }
  // Help only as far as a closeout can still beat the ball to this player.
  const ball = toCourtFeet(s.ball), passSeconds = Math.max(0.5, gap(ball, man) * 1.5 / 42);
  const stayHome = profile.perimeter && manRim >= 21 ? Math.max(0, threat - 2.5) * profile.perimeter.stayHome : 0;
  const recoverable = Math.max(0, 11.5 * (passSeconds - 0.15) - 1.2 - Math.max(0, threat - 3) * 1.6 - stayHome);
  const share = clamp((HELP_BY_STRATEGY[s.strategy] + (s.packLine ? 0.2 : 0) + (s.driving ? 0.15 : 0)) * profile.help, 0, 1);
  const tight = toward(man, hoop, Math.min(cushionFor(threat), manRim * 0.6));
  const helpDepth = clamp(rim * 0.4, 4, 11), helpSpot = toward(hoop, handler, helpDepth);
  const spot = toward(tight, helpSpot, Math.min(recoverable * share, gap(tight, helpSpot) * 0.7));
  const target = s.zone ? { x: (spot.x + assigned.x) / 2, y: (spot.y + assigned.y) / 2 } : spot;
  return finish(target, gap(at, target) > 6);
}

/** Choose a scheme for this lineup instead of drawing one at random. Close
 * calls keep some variety, picked by the possession's own random roll. */
export function scoutDefenseScheme(eligible: ReadonlyArray<Exclude<DefenseScheme, "auto">>, players: PlaybookMarker[], hoop: CourtPoint, roll: number) {
  const average = (key: "threePoint" | "midrange" | "finishing") => players.length ? players.reduce((sum, player) => sum + rating(player, key), 0) / players.length : 3;
  const shooting = average("threePoint"), inside = average("finishing");
  const rimPoint = toCourtFeet(hoop);
  const paint = players.filter((player) => gap(toCourtFeet(player), rimPoint) < 16).length;
  const total = (player: PlaybookMarker) => rating(player, "threePoint") + rating(player, "midrange") + rating(player, "finishing") + (player.badges?.length ?? 0) * 0.4;
  const ranked = players.map(total).sort((a, b) => b - a);
  const star = (ranked[0] ?? 9) - (ranked[1] ?? 9), pair = (ranked[1] ?? 9) - (ranked[2] ?? 9);
  const scores: Record<Exclude<DefenseScheme, "auto">, number> = {
    "man-to-man": 1.2 + (shooting - 3) * 0.9,
    "pack-line": 1.2 + (inside - 3) * 0.9 - (shooting - 3) * 0.9,
    "zone-2-3": 0.6 + (inside - 3) * 0.8 - (shooting - 3) * 1.1 + paint * 0.15,
    "zone-3-2": 0.6 + (shooting - 3) * 0.6 - (inside - 3) * 0.6 - paint * 0.2,
    "zone-1-3-1": 0.4 - (shooting - 3) * 0.5,
    "zone-2-1-2": 0.5 + (inside - 3) * 0.5 - (shooting - 3) * 0.7 + paint * 0.1,
    "zone-1-2-2": 0.5 + (shooting - 3) * 0.3 - (inside - 3) * 0.3,
    "matchup-1-1-3": 0.5 + (inside - 3) * 0.4 - (shooting - 3) * 0.4,
    "box-and-one": 0.1 + star * 0.55,
    "triangle-and-two": 0 + pair * 0.55 - star * 0.2,
  };
  const order = eligible.slice().sort((a, b) => scores[b] - scores[a] || eligible.indexOf(a) - eligible.indexOf(b));
  const close = order.filter((scheme) => scores[scheme] >= scores[order[0]] - 0.35);
  return close[Math.floor(clamp(roll, 0, 0.999999999) * close.length)] ?? "man-to-man";
}

export type MatchupTrade = { first: number; second: number };
/** Two free defenders trade players when that clearly shortens the longer run,
 * so a rotation never sends teammates past each other across the paint. */
export function planMatchupTrade(free: PlaybookMarker[], manFor: (defenderId: number) => PlaybookMarker | null, hoop: CourtPoint, tradeFeet: number): MatchupTrade | null {
  const rim = toCourtFeet(hoop);
  const run = (defender: PlaybookMarker, man: PlaybookMarker) => {
    const spot = toCourtFeet(man);
    return gap(toCourtFeet(defender), toward(spot, rim, Math.min(4, gap(spot, rim) * 0.4)));
  };
  let best: (MatchupTrade & { saved: number }) | null = null;
  for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
    const mine = manFor(free[i].id), theirs = manFor(free[j].id);
    if (!mine || !theirs || mine.id === theirs.id) continue;
    const now = [run(free[i], mine), run(free[j], theirs)], traded = [run(free[i], theirs), run(free[j], mine)];
    const saved = Math.max(...now) - Math.max(...traded);
    if (saved < tradeFeet || now[0] + now[1] - traded[0] - traded[1] < tradeFeet) continue;
    if (!best || saved > best.saved + 1e-9) best = { first: free[i].id, second: free[j].id, saved };
  }
  return best && { first: best.first, second: best.second };
}

/** A beaten defender hands the ball to a teammate already in the driver's path. */
export function planLateSwitch(primary: PlaybookMarker, handler: PlaybookMarker, free: PlaybookMarker[], hoop: CourtPoint): number | null {
  const ball = toCourtFeet(handler), rim = toCourtFeet(hoop), beaten = toCourtFeet(primary), length = Math.max(0.01, gap(ball, rim));
  const ahead = (point: Feet) => ((point.x - ball.x) * (rim.x - ball.x) + (point.y - ball.y) * (rim.y - ball.y)) / length;
  if (length < 5 || gap(beaten, ball) < 3.5 || ahead(beaten) > 0.5) return null;
  const options = free.map((defender) => ({ id: defender.id, point: toCourtFeet(defender) }))
    .filter(({ point }) => gap(point, ball) < 7 && ahead(point) > gap(point, ball) * 0.6)
    .sort((a, b) => gap(a.point, ball) - gap(b.point, ball) || a.id - b.id);
  return options[0]?.id ?? null;
}
