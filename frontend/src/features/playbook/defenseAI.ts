import { clamp, clampCourt, fromCourtFeet, toCourtFeet } from "./courtFeet.ts";
import { preparedHasBadge as hasBadge, preparedPlayerRating as rating } from "./simulationAttributes.ts";
import type { AILevel, CourtPoint, DefenseScheme, DefenseStrategy, PlaybookMarker } from "./types.ts";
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
};
/** What a scouting offense expects from each level when it meets a defender. */
export const DEFENSE_RESISTANCE: Record<AILevel, number> = { standard: 0.1, pro: 0.16, elite: 0.22 };
export const DEFENSE_PROFILES: Record<DefenseLevel, DefenseProfile> = {
  pro: { commitment: 0.6, cutOffSpeed: 11, help: 0.6, contestDistance: 8, holdPriority: 4, retreat: 1.5 },
  elite: { commitment: 1, cutOffSpeed: 13, help: 0.85, contestDistance: 13, holdPriority: 7, retreat: 0.6 },
};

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
    if (s.role === "rim-protector") return finish(toward(hoop, handler, s.teamHelper ? 2.4 : Math.min(4, rim * 0.5)), true);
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
  const recoverable = Math.max(0, 11.5 * (passSeconds - 0.15) - 1.2 - Math.max(0, threat - 3) * 1.6);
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
