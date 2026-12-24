import { MAKE_LINE_QUALITY } from "./offenseAI.ts";
import type { SimulationFrame } from "./simulation.ts";

export type PossessionReport = {
  result: "made" | "missed"; quality: number; shooterId: number; shotType: string; distanceFeet: number;
  closestDefenderFeet: number | null; seconds: number;
  /** What moved the score most in each direction */
  helped: string | null; hurt: string | null; takeaway: string;
};
const SHOT_TYPES = { threePoint: "Three-pointer", midrange: "Midrange", finishing: "Finish" } as const;
const PENALTIES: Record<string, string> = {
  "defender-badges": "Defender badges", "shot-rating": "Shooter's rating", "closeout-motion": "Hard closeout",
  "shooter-motion": "Shot on the move", "catch-settling": "Rushed off the catch",
};

/** Summarize a finished possession from the engine's own release record. */
export function possessionReport(frame: SimulationFrame): PossessionReport | null {
  const release = frame.shotRelease;
  if (!release || frame.shotPhase !== "result" || frame.shotResult === "pending") return null;
  const gaps = release.defenders.map((defender) => defender.distanceFeet), closest = gaps.length ? Math.min(...gaps) : null;
  const points = (key: string) => release.modifiers.find((modifier) => modifier.key === key)?.points ?? 0;
  const badges = release.modifiers.filter((modifier) => release.shooter.badges.some((badge) => badge === modifier.key)).reduce((sum, modifier) => sum + modifier.points, 0);
  const helped = [["Close range", points("range") - 40], ["Open look", points("defender-space") - 10], ["Team spacing", points("spacing") - 14],
    ["Shooter's rating", points("shot-rating")], ["Shooter's badges", badges]] as Array<[string, number]>;
  const hurt = [["Long range", 30 - points("range")], ["Tight coverage", 6 - points("defender-space")], ["Crowded spacing", 12 - points("spacing")],
    ...Object.entries(PENALTIES).map(([key, label]) => [label, -points(key)] as [string, number])] as Array<[string, number]>;
  const top = (factors: Array<[string, number]>) => factors.reduce<[string, number]>((best, item) => item[1] > best[1] ? item : best, ["", 0.5])[0] || null;
  const skill = release.shooter.skill, made = frame.shotResult === "made", short = MAKE_LINE_QUALITY - release.quality;
  return {
    result: frame.shotResult, quality: release.quality, shooterId: release.shooter.id, shotType: SHOT_TYPES[skill],
    distanceFeet: release.distanceFeet, closestDefenderFeet: closest, seconds: release.atMs / 1000,
    helped: top(helped), hurt: top(hurt),
    takeaway: made ? `Cleared the ${MAKE_LINE_QUALITY}% make line by ${release.quality - MAKE_LINE_QUALITY}`
      : `${short} short of the ${MAKE_LINE_QUALITY}% make line`,
  };
}
