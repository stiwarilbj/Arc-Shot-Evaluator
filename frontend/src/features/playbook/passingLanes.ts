import { toCourtFeet } from "./courtFeet.ts";
import type { CourtPoint, PlaybookMarker } from "./types.ts";

/** Passing-lane reads shared by both teams, so the offense fears exactly the
 * passes the defense can get to. Distances are feet and times are seconds. */
export type LaneThreat = {
  defenderId: number;
  /** Spot on the pass the defender can reach */
  point: CourtPoint;
  /** Seconds the defender arrives before the ball; negative means late */
  margin: number;
};

/** A thrower's own defender is beaten by the release, and a receiver shields
 * the last few feet, so neither end of the pass can be picked off. */
export const PASS_RELEASE_FEET = 7;
export const PASS_CATCH_FEET = 4.5;
const ACCELERATION = 28, TOP_SPEED = 15, REACTION_SECONDS = 0.12;

/** Same easing the engine moves a pass with. */
const ease = (amount: number) => amount * amount * (3 - 2 * amount);
function reachSeconds(distance: number) {
  if (distance <= 0) return 0;
  const rampFeet = TOP_SPEED * TOP_SPEED / (2 * ACCELERATION);
  return REACTION_SECONDS + (distance <= rampFeet ? Math.sqrt(2 * distance / ACCELERATION) : TOP_SPEED / ACCELERATION + (distance - rampFeet) / TOP_SPEED);
}

/** The defender with the best chance to beat this pass to a spot on its path. */
export function laneThreat(from: CourtPoint, to: CourtPoint, durationMs: number, defenders: readonly PlaybookMarker[], reachFeet: number, startProgress = 0): LaneThreat | null {
  const a = toCourtFeet(from), b = toCourtFeet(to), length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < PASS_RELEASE_FEET + PASS_CATCH_FEET || !defenders.length) return null;
  let best: LaneThreat | null = null;
  for (let step = 1; step < 20; step++) {
    const time = step / 20;
    if (time <= startProgress) continue;
    const travelled = ease(time);
    if (travelled * length < PASS_RELEASE_FEET || (1 - travelled) * length < PASS_CATCH_FEET) continue;
    const x = a.x + (b.x - a.x) * travelled, y = a.y + (b.y - a.y) * travelled;
    const ballSeconds = (time - startProgress) * durationMs / 1000;
    for (const defender of defenders) {
      const spot = toCourtFeet(defender), margin = ballSeconds - reachSeconds(Math.hypot(spot.x - x, spot.y - y) - reachFeet);
      if (!best || margin > best.margin + 1e-9) best = { defenderId: defender.id, margin,
        point: { x: from.x + (to.x - from.x) * travelled, y: from.y + (to.y - from.y) * travelled } };
    }
  }
  return best;
}
