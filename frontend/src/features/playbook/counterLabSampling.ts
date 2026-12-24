import { clampCourt, fromCourtFeet, pointDistanceFeet, toCourtFeet } from "./courtFeet.ts";
import { bindAuthoredActions, createSimulationRun, finishSimulationQuietly, type SimulationRun } from "./simulation.ts";
import { counterLabSettings, describeEnding, type CounterLabAI, type CounterLabMode, type CounterLabPossession, type CounterLabProfile, type CounterLabSample } from "./counterLabTypes.ts";
import type { PlaybookDraft } from "./types.ts";

/** How far anyone may start from their drawn spot after the first possession. */
export const POSSESSION_SPOT_FEET = 0.75;
/** Closer than this, two bodies would start the possession tangled up. */
const BODY_FEET = 2;
export const possessionSeed = (index: number) => (101 + index * 7919) >>> 0;

function randomFrom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}
const roles = (play: PlaybookDraft) => JSON.stringify(bindAuthoredActions(play).map((action) => [action.arrow.id, action.actorId, action.recipientId, action.partnerId ?? null]));

/** The same play as a team would really line up for it. The first possession
 * uses the exact spots. Later ones move each person up to nine inches, the same
 * way every time, so a change to the play faces the same possessions. */
export function possessionDraft(draft: PlaybookDraft, index: number): PlaybookDraft {
  if (index <= 0) return draft;
  const play = structuredClone(draft), random = randomFrom(possessionSeed(index));
  const everyone = [...play.players, ...play.defenders];
  const holder = play.ball ? play.players.slice().sort((a, b) => pointDistanceFeet(a, play.ball!) - pointDistanceFeet(b, play.ball!))[0] : undefined;
  const held = holder && pointDistanceFeet(holder, play.ball!) < 5 ? { holder, x: play.ball!.x - holder.x, y: play.ball!.y - holder.y } : null;
  for (const marker of everyone) {
    const angle = random() * Math.PI * 2, distance = Math.sqrt(random()) * POSSESSION_SPOT_FEET, from = toCourtFeet(marker);
    const spot = clampCourt(fromCourtFeet({ x: from.x + Math.cos(angle) * distance, y: from.y + Math.sin(angle) * distance }));
    if (everyone.every((other) => other === marker || pointDistanceFeet(other, spot) >= Math.min(BODY_FEET, pointDistanceFeet(other, marker)))) Object.assign(marker, spot);
  }
  if (held) play.ball = clampCourt({ x: held.holder.x + held.x, y: held.holder.y + held.y });
  // Drawn moves without named players belong to whoever is closest.
  return roles(play) === roles(draft) ? play : draft;
}

export function startPossession(draft: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode, ai: CounterLabAI | undefined, index: number): { run: SimulationRun; opening: PlaybookDraft } {
  const opening = possessionDraft(draft, index);
  return { opening, run: createSimulationRun(opening, counterLabSettings(profile, mode, ai), undefined, { seed: possessionSeed(index) }) };
}

export function playPossession(draft: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode, ai: CounterLabAI | undefined, index: number) {
  return describeEnding(finishSimulationQuietly(startPossession(draft, profile, mode, ai, index).run), index);
}

const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
export function sampleOf(possessions: CounterLabPossession[]): CounterLabSample {
  return { possessions, made: possessions.filter((item) => item.result === "made").length, stolen: possessions.filter((item) => item.result === "stolen").length,
    points: mean(possessions.map((item) => item.points)), look: mean(possessions.map((item) => item.look)) };
}
/** Only the possessions with these numbers, so two versions of a play compare like for like. */
export const pickPossessions = (sample: CounterLabSample, indexes: ReadonlyArray<number>) => sampleOf(sample.possessions.filter((item) => indexes.includes(item.index)));
