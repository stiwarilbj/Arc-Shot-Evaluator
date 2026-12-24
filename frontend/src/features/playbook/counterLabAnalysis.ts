import { analyzeCounterLab, validateCounterLabInput, type CounterLabAnalysis } from "./counterLabEngine.ts";
import type { ReplayArchive } from "./counterLabReplayArchive.ts";
import { localRunner, runTogether, type PossessionRunner } from "./counterLabRunner.ts";
import { pickPossessions, sampleOf, startPossession } from "./counterLabSampling.ts";
import { counterLabTrialKey } from "./counterLabTrialCache.ts";
import { COUNTER_LAB_DEFAULT_PROFILES, COUNTER_LAB_EXTRA_STRATEGIES, compareDefenses, createCounterLabRepairs, evidenceValue, eligibleCounterLabSchemes, type CounterLabAI, type CounterLabMode, type CounterLabPossession, type CounterLabProfile, type CounterLabProgress, type CounterLabRepair, type CounterLabSample, type CounterLabSummary, type RepairEvidence } from "./counterLabTypes.ts";
import { finishSimulationQuietly } from "./simulation.ts";
import { describeMoves } from "./counterLabText.ts";
import { validatePlaybookDocument } from "./documentValidation.ts";
import { drawPossession } from "./possessionDrawing.ts";
import type { PlaybookDraft } from "./types.ts";

export type CounterLabAnalysisRequest = { draft: PlaybookDraft; profiles: CounterLabProfile[]; modes: CounterLabMode[]; ai?: CounterLabAI; possessions?: number; scout?: boolean };
export type CounterLabAnalysisHooks = {
  onProgress: (progress: CounterLabProgress) => void;
  shouldCancel?: () => boolean;
  onBaseline?: (results: CounterLabSummary[], archives: Map<string, ReplayArchive>) => void;
  runner?: PossessionRunner;
};

/** Defenses kept after scouting, and possessions each candidate gets to earn a place */
const SCOUTED_DEFENSES = 6, SCOUTING_POSSESSIONS = 4;
/** A change has to look better here before it gets a full test */
const SCREENING_POSSESSIONS = 2;
const FULL_TESTS_PER_MATCHUP = 3, AI_COUNTERS = 4;
/** Possessions per job: small enough to share out evenly and cancel quickly */
const JOB_POSSESSIONS = 4;
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => from + index);

/** Everything a defense could choose from against this lineup. */
export function counterLabDefenses(draft: PlaybookDraft): CounterLabProfile[] {
  const defenders = draft.defenders.length || Math.min(5, draft.players.length);
  return [...COUNTER_LAB_DEFAULT_PROFILES, ...COUNTER_LAB_EXTRA_STRATEGIES.filter((profile) => profile.strategy !== "off"), ...eligibleCounterLabSchemes(defenders, draft.players.length)];
}

/** Compare a change with the original on the same possessions. */
export function sampleEvidence(key: string, original: CounterLabSample, repaired: CounterLabSample, tested: boolean): RepairEvidence {
  const gain = repaired.look - original.look, pointsGain = repaired.points - original.points;
  return { key, gain, pointsGain, original, repaired, cleared: false, opening: "unchanged", delayMs: 0, passCleared: false,
    verified: tested && gain >= 0 && pointsGain >= 0 && (gain >= 5 || pointsGain >= 0.5) };
}

/** Turn the AI's own best possession against a defense into a play it can be
 * tested with. Null when nothing worth drawing happened. */
export function writeAICounter(draft: PlaybookDraft, profile: CounterLabProfile, ai: CounterLabAI | undefined, index: number): PlaybookDraft | null {
  const { run, opening } = startPossession(draft, profile, "adaptive", ai, index);
  const frame = finishSimulationQuietly(run);
  if (frame.turnover) return null;
  const arrows = drawPossession(run, opening.players);
  // Endings, gates, cues, and walkthroughs all point at moves this play no longer has.
  const { branches: _branches, baitPayoffs: _bait, spacingGates: _gates, roleCues: _cues, readCoach: _reads, flipbooks: _walkthroughs, ...source } = structuredClone(draft);
  const play: PlaybookDraft = { ...source, arrows };
  try { validatePlaybookDocument(play); validateCounterLabInput(play, [profile], ["scripted"]); } catch { return null; }
  return arrows.length ? play : null;
}

/** Play a matchup several times, test changes on the same possessions, then
 * check the promising ones on possessions nobody has seen yet. */
export async function analyzeCounterLabSamples(request: CounterLabAnalysisRequest, { onProgress, shouldCancel = () => false, onBaseline, runner = localRunner }: CounterLabAnalysisHooks): Promise<CounterLabAnalysis> {
  const { draft, modes, ai, scout = false, possessions = 1, profiles: chosen } = structuredClone(request);
  let profiles = chosen;
  validateCounterLabInput(draft, profiles, modes);
  const played = new Map<string, Map<number, CounterLabPossession>>();
  let completed = 0, total = 0, stage: CounterLabProgress["stage"] = "defenses";
  const enter = (next: CounterLabProgress["stage"], count: number) => { stage = next; completed = 0; total = count; };
  const modeLabel = (mode: CounterLabMode) => mode === "scripted" ? "Drawn play" : "Adaptive offense";
  const limit = () => runner.size;

  /** Possessions already played for this exact matchup are never played again. */
  async function play(variant: PlaybookDraft, variantId: string, wanted: Array<{ profile: CounterLabProfile; mode: CounterLabMode; indexes: number[] }>) {
    const tasks: Array<() => Promise<void>> = [];
    for (const { profile, mode, indexes } of wanted) {
      const id = `${variantId}:${profile.scheme}:${profile.strategy}:${mode}`;
      const known = played.get(id) ?? new Map<number, CounterLabPossession>();
      played.set(id, known);
      const missing = indexes.filter((index) => !known.has(index));
      completed += indexes.length - missing.length;
      for (let from = 0; from < missing.length; from += JOB_POSSESSIONS) {
        const part = missing.slice(from, from + JOB_POSSESSIONS);
        tasks.push(async () => {
          for (const possession of await runner.play({ draft: variant, profile, mode, ai, indexes: part })) known.set(possession.index, possession);
          if (shouldCancel()) return;
          completed += part.length;
          onProgress({ completed, total: Math.max(total, completed), label: `${profile.label} · ${modeLabel(mode)}`, stage });
        });
      }
    }
    return tasks;
  }
  const sample = (variantId: string, profile: CounterLabProfile, mode: CounterLabMode, indexes?: number[]) => {
    const all = sampleOf([...played.get(`${variantId}:${profile.scheme}:${profile.strategy}:${mode}`)?.values() ?? []].sort((a, b) => a.index - b.index));
    return indexes ? pickPossessions(all, indexes) : all;
  };
  const together = (tasks: Array<() => Promise<void>>) => runTogether(limit, tasks, shouldCancel);

  if (scout) {
    // Every single choice first, then the best zones run with the best coverages.
    const indexes = range(0, SCOUTING_POSSESSIONS), choices = counterLabDefenses(draft);
    const judged = (profile: CounterLabProfile) => sampleOf(modes.flatMap((mode) => sample("original", profile, mode, indexes).possessions));
    const ranked = (list: CounterLabProfile[]) => list.slice().sort((a, b) => compareDefenses(judged(a), judged(b)) || a.id.localeCompare(b.id));
    enter("scout", (choices.length + 4) * modes.length * indexes.length);
    const all = (list: CounterLabProfile[]) => play(draft, "original", list.flatMap((profile) => modes.map((mode) => ({ profile, mode, indexes }))));
    await together(await all(choices));
    const order = ranked(choices), zones = order.filter((profile) => profile.scheme !== "man-to-man").slice(0, 2);
    const coverages = order.filter((profile) => profile.scheme === "man-to-man" && profile.strategy !== "help").slice(0, 2);
    const mixed = zones.flatMap((zone) => coverages.map((coverage): CounterLabProfile => ({ id: `${zone.id}+${coverage.id}`, label: `${zone.label} · ${coverage.label}`, scheme: zone.scheme, strategy: coverage.strategy })));
    await together(await all(mixed));
    profiles = ranked([...choices, ...mixed]).slice(0, SCOUTED_DEFENSES);
  }

  // One possession is the exact drawing, where a cleared breakdown is evidence enough.
  if (possessions <= 1) {
    return analyzeCounterLab(draft, profiles, modes, onProgress, shouldCancel, onBaseline, ai, (variant, wanted, recorded) =>
      runTogether(limit, wanted.map(({ profile, mode }, index) => async () => {
        const trial = await runner.record({ draft: variant, profile, mode, ai, indexes: [0] });
        if (!shouldCancel()) recorded(index);
        return trial;
      }), shouldCancel));
  }

  const matchups = profiles.flatMap((profile) => modes.map((mode) => ({ profile, mode, key: `${profile.id}:${mode}` })));
  const first = range(0, possessions), fresh = range(possessions, possessions);
  enter("defenses", matchups.length * possessions);
  const detailArchives = new Map<string, ReplayArchive>(), recorded = new Map<string, CounterLabSummary>();
  const rest = await play(draft, "original", matchups.map(({ profile, mode }) => ({ profile, mode, indexes: first.slice(1) })));
  // Recording takes longest, so it starts first and the rest fills the gaps.
  await together([...matchups.map(({ profile, mode, key }) => async () => {
    const { summary, replay } = await runner.record({ draft, profile, mode, ai, indexes: [0] });
    if (shouldCancel()) return;
    recorded.set(key, summary); detailArchives.set(`original:${key}`, replay);
    played.get(`original:${profile.scheme}:${profile.strategy}:${mode}`)!.set(0, summary.ending);
    onProgress({ completed: ++completed, total: Math.max(total, completed), label: `${profile.label} · ${modeLabel(mode)}`, stage });
  }), ...rest]);
  const results = matchups.map(({ profile, mode, key }): CounterLabSummary => ({ ...recorded.get(key)!, profile, sample: sample("original", profile, mode, first) }));
  onBaseline?.(results, detailArchives);

  const candidates: Array<Pick<CounterLabRepair, "id" | "name" | "reason" | "play" | "source">> = createCounterLabRepairs(draft);
  const seen = new Set([draft, ...candidates.map((candidate) => candidate.play)].map((play) => counterLabTrialKey(play.arrows)));
  const teachers = profiles.map((profile) => ({ profile, sample: sample("original", profile, "adaptive", first) })).filter((entry) => entry.sample.possessions.length);
  // Without an adaptive test there is nothing to learn from yet, so play a few.
  if (!teachers.length) {
    enter("repairs", profiles.length * SCREENING_POSSESSIONS * 2);
    await together(await play(draft, "original", profiles.map((profile) => ({ profile, mode: "adaptive" as const, indexes: range(0, SCREENING_POSSESSIONS * 2) }))));
    teachers.push(...profiles.map((profile) => ({ profile, sample: sample("original", profile, "adaptive") })));
  }
  let written = 0;
  for (const { profile, sample: lessons } of teachers.sort((a, b) => compareDefenses(b.sample, a.sample))) {
    if (written >= AI_COUNTERS) break;
    if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
    const best = lessons.possessions.filter((item) => item.result !== "stolen").sort((a, b) => b.points - a.points || b.look - a.look || a.index - b.index)[0];
    const counter = best && writeAICounter(draft, profile, ai, best.index);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const signature = counter && counterLabTrialKey(counter.arrows);
    if (!counter || !signature || seen.has(signature)) continue;
    seen.add(signature); written += 1;
    const moves = describeMoves(counter);
    candidates.push({ id: `counter-${profile.id.replaceAll("+", "-")}`, name: `AI counter to ${profile.label}`, reason: `Drawn from the AI’s best possession against ${profile.label}: ${moves.slice(0, 5).join(", ")}${moves.length > 5 ? ", and more" : ""}`, play: counter,
      source: { profileId: profile.id, label: profile.label, possession: best.index } });
  }

  const screening = range(0, Math.min(SCREENING_POSSESSIONS, possessions));
  enter("repairs", candidates.length * matchups.length * screening.length + matchups.length * possessions * (FULL_TESTS_PER_MATCHUP + 1));
  const screenTasks: Array<() => Promise<void>> = [];
  for (const candidate of candidates) {
    validateCounterLabInput(candidate.play, profiles, modes);
    screenTasks.push(...await play(candidate.play, candidate.id, matchups.map(({ profile, mode }) => ({ profile, mode, indexes: screening }))));
  }
  await together(screenTasks);

  const evidence = new Map(candidates.map((candidate) => [candidate.id, matchups.map(({ profile, mode, key }) =>
    sampleEvidence(key, sample("original", profile, mode, screening), sample(candidate.id, profile, mode, screening), false))]));
  const finalists = matchups.map((matchup, index) => ({ matchup, index, chosen: candidates.map((candidate) => ({ candidate, value: evidenceValue(evidence.get(candidate.id)![index]) }))
    .filter((entry) => entry.value > 4).sort((a, b) => b.value - a.value || a.candidate.id.localeCompare(b.candidate.id)).slice(0, FULL_TESTS_PER_MATCHUP) })).filter((entry) => entry.chosen.length);
  total = completed + finalists.reduce((sum, { chosen }) => sum + (chosen.length + 1) * possessions, 0);
  const finalTasks = await play(draft, "original", finalists.map(({ matchup }) => ({ ...matchup, indexes: fresh })));
  for (const { matchup, chosen } of finalists) for (const { candidate } of chosen) finalTasks.push(...await play(candidate.play, candidate.id, [{ ...matchup, indexes: fresh }]));
  await together(finalTasks);
  for (const { matchup: { profile, mode, key }, index, chosen } of finalists) for (const { candidate } of chosen)
    evidence.get(candidate.id)![index] = sampleEvidence(key, sample("original", profile, mode, fresh), sample(candidate.id, profile, mode, fresh), true);

  const repairs = candidates.flatMap((candidate): CounterLabRepair[] => {
    const tested = evidence.get(candidate.id)!;
    if (!tested.some((item) => item.verified)) return [];
    return [{ ...candidate, results: [], evidence: tested, averageGain: tested.reduce((sum, item) => sum + item.gain, 0) / tested.length, bestGain: Math.max(0, ...tested.map((item) => item.gain)), resolvedBreakdowns: 0 }];
  });
  return { results, repairs, detailArchives };
}
