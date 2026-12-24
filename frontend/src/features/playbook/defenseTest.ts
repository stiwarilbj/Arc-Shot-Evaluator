import { advanceSimulationState, createSimulationRun, DEFENSE_SCHEME_LABELS, getAuthoritativeSimulationFrame } from "./simulation.ts";
import type { ResolvedDefenseScheme } from "./simulation.ts";
import type { PlaybookDraft, SimulationSettings } from "./types.ts";

/** Runs one drawn play against a defense several times, away from the board. */
export const DEFENSE_TEST_SCHEMES = Object.keys(DEFENSE_SCHEME_LABELS) as ResolvedDefenseScheme[];
export const DEFENSE_TEST_POSSESSIONS = 3;
export type DefenseTestRow = { scheme: ResolvedDefenseScheme; made: number; missed: number; steals: number; points: number; quality: number | null };
export type DefenseTestRequest = { play: PlaybookDraft; settings: SimulationSettings; schemes: ResolvedDefenseScheme[] };
export type DefenseTestMessage = { row: DefenseTestRow } | { done: true } | { error: string };

export function testAgainstDefense(play: PlaybookDraft, settings: SimulationSettings, scheme: ResolvedDefenseScheme, possessions = DEFENSE_TEST_POSSESSIONS): DefenseTestRow {
  const row: DefenseTestRow = { scheme, made: 0, missed: 0, steals: 0, points: 0, quality: null };
  const qualities: number[] = [];
  for (let index = 0; index < possessions; index++) {
    const run = createSimulationRun(play, { ...settings, defenseScheme: scheme }, undefined, { seed: 101 + index * 7919 });
    if (run.activeDefenseScheme !== scheme) throw new Error(run.defenseSchemeNotice ?? "This defense can't be used with this lineup");
    // The engine caps possessions itself; the guard only protects the worker.
    for (let steps = 0; run.elapsedMs < run.durationMs && steps < 4000; steps++) advanceSimulationState(run, 50);
    const frame = getAuthoritativeSimulationFrame(run);
    if (frame.turnover) { row.steals++; continue; }
    if (frame.shotRelease) qualities.push(frame.shotRelease.quality);
    if (frame.shotResult === "made") { row.made++; row.points += frame.shotRelease?.shooter.skill === "threePoint" ? 3 : 2; } else row.missed++;
  }
  if (qualities.length) row.quality = Math.round(qualities.reduce((sum, value) => sum + value, 0) / qualities.length);
  return row;
}

/** Best defense for stopping the play first: fewest points, then lowest quality. */
export function rankDefenseTest(rows: DefenseTestRow[]) {
  return [...rows].sort((a, b) => a.points - b.points || (a.quality ?? 0) - (b.quality ?? 0) || a.scheme.localeCompare(b.scheme));
}
