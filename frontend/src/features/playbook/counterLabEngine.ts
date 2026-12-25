import { caughtAt, failedTransfer } from "./ballState.ts";
import type { PlaybookDraft, SimulationSettings } from "./types.ts";
import { validatePlaybookParticipants } from "./types.ts";
import { advanceSimulationState, createSimulationRun, observeCounterLabRun, pointDistanceFeet, prepareSimulationRun, SIMULATION_STEP_MS } from "./simulation.ts";
import { counterLabSettings, createCounterLabRepairs, describeEnding, openingLook, type CounterLabAI, type CounterLabFrame, type CounterLabMode, type CounterLabProfile, type CounterLabRepair, type CounterLabResult, type CounterLabSummary, type CounterLabProgress, type PassDiagnostic, type RepairEvidence } from "./counterLabTypes.ts";
import { DILEMMA_CHOICES, type DefenderDilemmaChoice, type DefenderDilemmaConfiguration, type DefenderDilemmaChoiceSummary, type DefenderDilemmaProgress } from "./defenderDilemma.ts";
import { counterLabTrialKey, createCompletedTrialCache, type PackedCounterLabTrial } from "./counterLabTrialCache.ts";
import type { ReplayArchive } from "./counterLabReplayArchive.ts";
import { packReplay } from "./counterLabReplayArchive.ts";
import { ADVANTAGE_LOSS_PERSISTENCE_MS, ADVANTAGE_OPENING_QUALITY, ADVANTAGE_QUALITY_DROP, buildAdvantageRelay } from "./counterLabAdvantageRelay.ts";

export type CounterLabAnalysis = { results: CounterLabSummary[]; repairs: CounterLabRepair[]; detailArchives: Map<string, ReplayArchive> };
export type { CounterLabProgress } from "./counterLabTypes.ts";

/** Loss is a possession-level diagnosis. Released shots no longer have live openings. */
export function diagnoseOpenings(trace: CounterLabFrame[]) {
  let peak = 0;
  let pending: number | null = null;
  let lost: number | null = null;
  for (const frame of trace) {
    if (frame.shotPhase === "air" || frame.shotPhase === "result") break;
    // A released pass has no controller and therefore no actionable shot read.
    // Transit alone is not evidence that an opening has been lost.
    if (frame.ballPhase === "pass-in-flight") { pending = null; continue; }
    const best = Math.max(0, ...frame.opportunities.map(openingLook));
    if (best >= ADVANTAGE_OPENING_QUALITY) { peak = Math.max(peak, best); pending = null; }
    else if (peak >= ADVANTAGE_OPENING_QUALITY && best <= peak - ADVANTAGE_QUALITY_DROP) {
      pending ??= frame.elapsedMs;
      if (lost == null && frame.elapsedMs - pending >= ADVANTAGE_LOSS_PERSISTENCE_MS - 1e-6) lost = pending;
    } else pending = null;
  }
  return { createdAdvantage: peak >= 55, firstLostOpeningMs: lost };
}

export function verifiedRecovery(trace: CounterLabFrame[], breakdownAt: number | null, successfulReadTimes: number[], shotQuality: number): number | null {
  if (breakdownAt == null) return null;
  let start: number | null = null;
  for (const frame of trace) {
    if (frame.elapsedMs <= breakdownAt || !successfulReadTimes.some((time) => time > breakdownAt && time <= frame.elapsedMs)) continue;
    if (frame.shotPhase === "air" || frame.shotPhase === "result") return shotQuality >= 55 ? frame.elapsedMs : null;
    if (frame.opportunities.some((option) => openingLook(option) >= 55)) {
      start ??= frame.elapsedMs;
      if (frame.elapsedMs - start >= 300 - 1e-6) return start;
    } else start = null;
  }
  return null;
}

export function repairEvidence(original: CounterLabSummary, repaired: CounterLabSummary): RepairEvidence {
  const look = (result: CounterLabSummary) => result.ending?.look ?? result.finalShotQuality;
  const gain = look(repaired) - look(original);
  const delayMs = original.firstLostOpeningMs != null && repaired.firstLostOpeningMs != null
    ? repaired.firstLostOpeningMs - original.firstLostOpeningMs : 0;
  const opening = original.firstLostOpeningMs == null ? "unchanged"
    : !repaired.createdAdvantage ? "not created"
    : repaired.firstLostOpeningMs == null ? "cleared"
    : delayMs >= 300 ? "delayed" : "still failing";
  const passCleared = Boolean(original.firstBlockedPass && repaired.passDiagnostics.some((pass) => pass.actionId === original.firstBlockedPass?.actionId && pass.status === "delivered") && !repaired.firstBlockedPass);
  const noEarlierFailure = !repaired.firstBreakdown || Boolean(original.firstBreakdown && repaired.firstBreakdown.atMs >= original.firstBreakdown.atMs);
  const actionCleared = Boolean(original.firstBreakdown?.actionId && repaired.actionDiagnostics?.some((action) => action.actionId === original.firstBreakdown!.actionId && action.phase === "completed"));
  const resolvedFirst = original.firstBreakdown?.kind === "opening-lost" ? opening === "cleared" : original.firstBreakdown?.kind === "failed-pass" ? passCleared : actionCleared;
  const cleared = gain >= 0 && noEarlierFailure && resolvedFirst;
  return { key: repaired.key, gain, verified: gain >= 5 || cleared, cleared, opening, delayMs, passCleared };
}

export function validateCounterLabInput(draft: PlaybookDraft, profiles: CounterLabProfile[], modes: CounterLabMode[]) {
  if (!draft || !Array.isArray(draft.players) || !Array.isArray(draft.defenders) || !Array.isArray(draft.arrows) || !draft.players.length) throw new Error("Choose a play with offensive players before testing defenses");
  validatePlaybookParticipants(draft);
  const validPoint = (point: { x: number; y: number }) => point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= 100 && point.y >= 0 && point.y <= 100;
  if ([...draft.players, ...draft.defenders].some((player) => !validPoint(player)) || (draft.ball && !validPoint(draft.ball))) throw new Error("This play has invalid court positions · Open it in Playbook to correct them");
  for (const roster of [draft.players, draft.defenders]) if (new Set(roster.map((player) => player.id)).size !== roster.length || roster.some((player) => !Number.isInteger(player.id) || player.id < 1)) throw new Error("Player IDs must be unique positive numbers within each team");
  const kinds = new Set(["movement", "pass", "screen", "slip-screen", "handoff", "pick-roll", "pick-pop", "off-ball-screen", "pin-down", "backdoor-cut"]);
  if (new Set(draft.arrows.map((arrow) => arrow.id)).size !== draft.arrows.length || draft.arrows.some((arrow) => !arrow.id || !kinds.has(arrow.kind) || !validPoint(arrow.start) || !validPoint(arrow.end) || (arrow.control && !validPoint(arrow.control)) || (arrow.exit_target && !validPoint(arrow.exit_target)) || (arrow.timing != null && (!Number.isFinite(arrow.timing) || arrow.timing < .5 || arrow.timing > 4)) || (arrow.sequence != null && (!Number.isInteger(arrow.sequence) || arrow.sequence < 1)) || [arrow.actor_id, arrow.recipient_id, arrow.screener_id, arrow.cutter_id, arrow.handler_id].some((id) => id != null && !draft.players.some((player) => player.id === id)))) throw new Error("This play contains an invalid action or participant · Correct it in Playbook before testing");
  if (!profiles.length || !modes.length || modes.some((mode) => mode !== "scripted" && mode !== "adaptive")) throw new Error("Choose at least one defense and offense behavior");
}

export function runCounterLabTrial(draft: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode, shouldCancel: () => boolean = () => false, ai?: CounterLabAI): CounterLabResult {
  validateCounterLabInput(draft, [profile], [mode]);
  const settings = counterLabSettings(profile, mode, ai);
  if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
  return reuseCompletedTrial(trialKey(draft, profile, mode, settings), () => {
    const trial = simulateCounterLabTrial(profile, mode, settings, shouldCancel, (chosen) => createSimulationRun(draft, chosen));
    let step = trial.next();
    while (!step.done) step = trial.next();
    return step.value;
  });
}

/** One possession with every sample kept for replay. The caller chooses how the
 * court is set, so a jittered opening is part of the cache identity. */
export async function recordCounterLabTrial(opening: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode, ai: CounterLabAI | undefined, seed: number, shouldCancel: () => boolean, isRepair = false): Promise<PackedCounterLabTrial> {
  return completedCounterLabTrialAsync(opening, profile, mode, shouldCancel, (settings) => createSimulationRun(opening, settings, undefined, { seed }), isRepair, ai, seed);
}

// Reserve half the budget for chosen plays so repair sweeps cannot evict every
// baseline before the user repeats an analysis. Both partitions remain bounded.
const reuseCompletedTrial = createCompletedTrialCache(8 * 1024 * 1024, 24);
const reuseCompletedRepair = createCompletedTrialCache(8 * 1024 * 1024, 128);
const trialKey = (draft: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode, settings: SimulationSettings, seed?: number) =>
  counterLabTrialKey("counter-lab-v2", draft, profile, mode, settings, seed);

const yieldToWorker = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
async function completedCounterLabTrialAsync(draft: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode, shouldCancel: () => boolean, createRun: ReturnType<typeof prepareSimulationRun>, isRepair: boolean, ai?: CounterLabAI, seed?: number): Promise<PackedCounterLabTrial> {
  const settings = counterLabSettings(profile, mode, ai);
  if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
  const result = await (isRepair ? reuseCompletedRepair : reuseCompletedTrial).packedAsync(trialKey(draft, profile, mode, settings, seed), async () => {
    const trial = simulateCounterLabTrial(profile, mode, settings, shouldCancel, createRun);
    let step = trial.next();
    while (!step.done) {
      // A macrotask lets the worker receive cancellation messages. A resolved
      // promise alone would only yield to microtasks and keep messages blocked.
      await yieldToWorker();
      step = trial.next();
    }
    return step.value;
  });
  if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
  return result;
}

function* simulateCounterLabTrial(profile: CounterLabProfile, mode: CounterLabMode, settings: SimulationSettings, shouldCancel: () => boolean, createRun: ReturnType<typeof prepareSimulationRun>): Generator<void, CounterLabResult, void> {
  const run = createRun(settings);
  const trace: CounterLabFrame[] = [];
  const diagnosticTrace: CounterLabFrame[] = [];
  let nextDiagnosticMs = 0;
  const passes = new Map<string, PassDiagnostic>();
  const successfulReads = new Map<string, number>();
  let capturedRevision: number | undefined;
  function captureActions() {
    // Execution revisions cover movement, possession, and action transitions.
    // append() may sample this state after the advance loop already captured it.
    if (capturedRevision === run.routeRevision) return;
    capturedRevision = run.routeRevision;
    for (const action of run.actions) {
      if (run.elapsedMs + 1e-6 < action.startTime) continue;
      if (!action.automatic && !action.adaptiveReadLabel && (action.arrow.kind === "pass" || action.arrow.kind === "handoff")) {
        const previous = passes.get(action.arrow.id);
        passes.set(action.arrow.id, {
          actionId: action.arrow.id, sequence: action.sequence, actorId: action.actorId, playerId: action.recipientId,
          status: caughtAt(action.transfer) != null ? "delivered" : failedTransfer(action.transfer) ? "failed" : "interrupted",
          atMs: caughtAt(action.transfer) ?? (action.transfer?.outcome.kind !== "pending" ? action.transfer?.outcome.atMs : undefined) ?? action.startTime,
          unsafeAtMs: previous?.unsafeAtMs ?? null, receiverGap: previous?.receiverGap ?? 0, laneGap: previous?.laneGap ?? 0,
        });
      }
      // Improvised moves of one kind share an arrow ID, so count each by its place in the possession.
      const readKey = `${action.arrow.id}:${action.sequence}`;
      if (action.adaptiveReadLabel && !failedTransfer(action.transfer) && !successfulReads.has(readKey)) {
        const actor = run.players.find((player) => player.id === action.actorId);
        const success = caughtAt(action.transfer) != null || (action.arrow.kind === "movement" && action.execution?.phase === "completed" && actor && pointDistanceFeet(actor, action.arrow.end) <= .6);
        if (success) successfulReads.set(readKey, caughtAt(action.transfer) ?? run.elapsedMs);
      }
    }
  }
  const append = () => {
    captureActions();
    const observation = observeCounterLabRun(run);
    if (observation.blockedPass) {
      const unsafe = observation.blockedPass;
      const pass = passes.get(unsafe.actionId);
      if (pass && pass.unsafeAtMs == null) Object.assign(pass, { unsafeAtMs: run.elapsedMs, receiverGap: unsafe.receiverGap, laneGap: unsafe.laneGap });
    }
    const frame = observation.frame;
    const sample: CounterLabFrame = { elapsedMs: run.elapsedMs, sequence: observation.sequence, action: observation.action, ballHandlerId: observation.ballHandlerId, ballPhase: observation.ballPhase,
      defensiveResponsibilities: observation.defensiveResponsibilities,
      assignments: observation.assignments, opportunities: observation.opportunities, blockedPass: observation.blockedPass,
      involvedPlayerIds: observation.involvedPlayerIds, activeRoutes: observation.activeRoutes,
      players: frame.players, defenders: frame.defenders, ball: frame.ball, shotPhase: frame.shotPhase, execution: frame.execution,
      ...(observation.defenderDilemma ? { defenderDilemma: observation.defenderDilemma } : {}) };
    trace.push(sample);
    if (run.elapsedMs + 1e-6 >= nextDiagnosticMs || run.elapsedMs >= run.durationMs) { diagnosticTrace.push(sample); nextDiagnosticMs += 100; }
  };
  append();
  let nextSample = SIMULATION_STEP_MS;
  let steps = 0;
  let chunkStarted = performance.now();
  while (run.elapsedMs < run.durationMs && steps++ < 20_000) {
    if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
    advanceSimulationState(run, SIMULATION_STEP_MS, settings);
    captureActions();
    if (run.elapsedMs + 1e-6 >= nextSample) { append(); nextSample += SIMULATION_STEP_MS; }
    // Keep every fixed step and sample; only scheduling changes. Bound chunks
    // by both step count and wall time, with at most one step over the budget.
    if (steps % 8 === 0 || performance.now() - chunkStarted >= 8) {
      yield;
      if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
      chunkStarted = performance.now();
    }
  }
  if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
  if (run.elapsedMs < run.durationMs) throw new Error("This possession exceeded the simulation limit · Shorten the play and try again");
  if (trace.at(-1)?.elapsedMs !== run.elapsedMs) append();
  const steal = run.turnover ? { defenderId: run.turnover.defenderId, passerId: run.turnover.passerId, receiverId: run.turnover.receiverId, atMs: run.turnover.atMs } : null;
  // Nobody on offense has an opening after a steal, but the steal is the reason.
  const { createdAdvantage, firstLostOpeningMs } = diagnoseOpenings(steal ? diagnosticTrace.filter((frame) => frame.elapsedMs < steal.atMs - 1e-6) : diagnosticTrace);
  const passDiagnostics = [...passes.values()].sort((a, b) => a.atMs - b.atMs);
  const failed = passDiagnostics.find((pass) => pass.status === "failed" && pass.playerId != null);
  const firstBlockedPass = failed ? { ...failed, playerId: failed.playerId! } : null;
  const firstUnsafePass = [...passDiagnostics].filter((pass) => pass.unsafeAtMs != null).sort((a, b) => a.unsafeAtMs! - b.unsafeAtMs!)[0] ?? null;
  const lossFrame = firstLostOpeningMs == null ? null : trace.find((frame) => frame.elapsedMs >= firstLostOpeningMs)!;
  const events: NonNullable<CounterLabResult["firstBreakdown"]>[] = [];
  if (lossFrame) events.push({ kind: "opening-lost", atMs: firstLostOpeningMs!, sequence: lossFrame.sequence, actionId: null, playerId: lossFrame.ballHandlerId });
  const stolenPass = steal && passDiagnostics.find((pass) => pass.status === "failed" && Math.abs(pass.atMs - steal.atMs) < 1);
  if (steal?.receiverId === null) events.push({ kind: "stripped-dribble", atMs: steal.atMs, sequence: null, actionId: null, playerId: steal.passerId });
  else if (steal) events.push({ kind: "stolen-pass", atMs: steal.atMs, sequence: stolenPass?.sequence ?? null, actionId: stolenPass?.actionId ?? null, playerId: steal.receiverId });
  if (firstBlockedPass && firstBlockedPass.actionId !== stolenPass?.actionId) events.push({ kind: "failed-pass", atMs: firstBlockedPass.atMs, sequence: firstBlockedPass.sequence, actionId: firstBlockedPass.actionId, playerId: firstBlockedPass.playerId });
  const actionDiagnostics = run.frame.execution ?? [];
  for (const action of actionDiagnostics) if (action.phase === "obstructed" || action.phase === "conflict") {
    if (passDiagnostics.some((pass) => pass.actionId === action.actionId) || steal && Math.abs((action.completedAtMs ?? 0) - steal.atMs) < 1) continue;
    events.push({ kind: action.phase === "conflict" ? "action-conflict" : "obstructed-action", atMs: action.completedAtMs ?? action.startedAtMs ?? 0, sequence: action.sequence, actionId: action.actionId, playerId: action.actorId });
  }
  const firstBreakdown = events.sort((a, b) => a.atMs - b.atMs)[0] ?? null;
  const releasedAtMs = trace.find((frame) => frame.shotPhase === "air" || frame.shotPhase === "result")?.elapsedMs ?? null;
  const ending = describeEnding(run.frame, 0);
  const recoveredAtMs = verifiedRecovery(diagnosticTrace, firstBreakdown?.atMs ?? null, [...successfulReads.values()], ending.look);

  const outcome = steal?.receiverId === null ? `Defender ${steal.defenderId} stripped Player ${steal.passerId} at ${(steal.atMs / 1000).toFixed(1)}s`
    : steal ? `Defender ${steal.defenderId} stole the pass from Player ${steal.passerId} to Player ${steal.receiverId} at ${(steal.atMs / 1000).toFixed(1)}s`
    : mode === "scripted" ? "Drawn actions only · Improvisation is off"
    : recoveredAtMs != null ? `Recovered after improvisation at ${(recoveredAtMs / 1000).toFixed(1)}s`
    : run.adaptiveActionsTaken ? `${run.adaptiveActionsTaken} adaptive attempt${run.adaptiveActionsTaken === 1 ? "" : "s"}; ${firstBreakdown ? "no verified recovery" : "no breakdown required recovery"}`
    : "No adaptive actions were attempted";
  const actions = [...new Set(run.actions.filter((action) => !action.automatic && !action.adaptiveReadLabel).map((action) => action.arrow.kind.replaceAll("-", " ")))];
  const advantageRelay = buildAdvantageRelay(diagnosticTrace, trace);
  return { key: `${profile.id}:${mode}`, profile, mode, shotRelease: run.frame.shotRelease, advantageRelay, score: Math.round(run.frame.shotQuality), finalShotQuality: run.frame.shotQuality, createdAdvantage, outcome,
    firstLostOpeningMs, firstBlockedPass, firstUnsafePass, passDiagnostics, firstBreakdown, releasedAtMs, adaptiveAttempts: run.adaptiveActionsTaken, adaptiveSuccesses: successfulReads.size, recoveredAtMs,
    actionDiagnostics, actions, ending, steal, notice: lossFrame?.action ? `The opening closed during ${lossFrame.action}` : null, trace };
}

export type CounterLabDilemmaAnalysis = { summaries: DefenderDilemmaChoiceSummary[]; archives: Map<DefenderDilemmaChoice, ReplayArchive> };

/** Three opt-in replays share one validated setup, defense, offense mode, and RNG seed. */
export async function analyzeCounterLabDilemma(
  draft: PlaybookDraft, profile: CounterLabProfile, mode: CounterLabMode,
  configuration: DefenderDilemmaConfiguration, seed: number,
  onProgress: (progress: DefenderDilemmaProgress) => void,
  shouldCancel: () => boolean = () => false,
  ai?: CounterLabAI,
): Promise<CounterLabDilemmaAnalysis> {
  draft = structuredClone(draft);
  validateCounterLabInput(draft, [profile], [mode]);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("Dilemma seed is invalid");
  if (!draft.players.some((player) => player.id === configuration.stayWithPlayerId)
      || !draft.players.some((player) => player.id === configuration.tagPlayerId)
      || configuration.stayWithPlayerId === configuration.tagPlayerId) throw new Error("Choose two different offensive players");
  if (!draft.defenders.some((defender) => defender.id === configuration.defenderId)) throw new Error("Choose a defender in this play");
  if (!draft.arrows.some((arrow) => arrow.id === configuration.actionId)) throw new Error("Choose a trigger action in this play");
  const settings = counterLabSettings(profile, mode, ai);
  const summaries: DefenderDilemmaChoiceSummary[] = [];
  const archives = new Map<DefenderDilemmaChoice, ReplayArchive>();
  for (const [choiceIndex, choice] of DILEMMA_CHOICES.entries()) {
    if (shouldCancel()) throw new DOMException("Dilemma cancelled", "AbortError");
    onProgress({ completed: choiceIndex, total: DILEMMA_CHOICES.length, choice, label: `Preparing ${choice} commitment` });
    const run = createSimulationRun(draft, settings, undefined, { seed, defenderDilemma: { ...configuration, choice } });
    if (!run.defenders.some((defender) => defender.id === configuration.defenderId)) throw new Error("The selected defender is unavailable in the resolved replay");
    const trace: CounterLabFrame[] = [];
    let nextSample = 0;
    let steps = 0;
    let chunkStarted = performance.now();
    const append = () => {
      const observation = observeCounterLabRun(run);
      trace.push({ elapsedMs: run.elapsedMs, sequence: observation.sequence, action: observation.action, ballHandlerId: observation.ballHandlerId,
        ballPhase: observation.ballPhase, assignments: observation.assignments, opportunities: observation.opportunities,
        blockedPass: observation.blockedPass, involvedPlayerIds: observation.involvedPlayerIds, activeRoutes: observation.activeRoutes,
        players: observation.frame.players, defenders: observation.frame.defenders, ball: observation.frame.ball,
        shotPhase: observation.frame.shotPhase, execution: observation.frame.execution,
        ...(observation.defenderDilemma ? { defenderDilemma: observation.defenderDilemma } : {}) });
    };
    append();
    while (run.elapsedMs < run.durationMs && steps++ < 20_000) {
      if (shouldCancel()) throw new DOMException("Dilemma cancelled", "AbortError");
      advanceSimulationState(run, SIMULATION_STEP_MS, settings);
      if (run.elapsedMs + 1e-6 >= nextSample) { append(); nextSample += SIMULATION_STEP_MS; }
      if (steps % 8 === 0 || performance.now() - chunkStarted >= 8) {
        onProgress({ completed: choiceIndex, total: DILEMMA_CHOICES.length, choice, label: `Running ${choice} commitment · ${Math.round(run.elapsedMs / Math.max(1, run.durationMs) * 100)}%` });
        await yieldToWorker();
        if (shouldCancel()) throw new DOMException("Dilemma cancelled", "AbortError");
        chunkStarted = performance.now();
      }
    }
    if (run.elapsedMs < run.durationMs) throw new Error("This possession exceeded the simulation limit · Shorten the play and try again");
    if (trace.at(-1)?.elapsedMs !== run.elapsedMs) append();
    const state = trace.at(-1)?.defenderDilemma;
    const status = state?.startedAtMs == null ? "trigger-not-reached" : state.releasedAtMs == null ? "release-not-reached" : "released";
    summaries.push({ choice, status, startedAtMs: state?.startedAtMs ?? null, releasedAtMs: state?.releasedAtMs ?? null,
      durationMs: run.durationMs, message: status === "trigger-not-reached" ? "The selected action never actually started · The defender stayed with the recorded defense"
        : status === "release-not-reached" ? "The release milestone was not recorded · This commitment continues only through the end of the recorded possession"
        : "The commitment began at the recorded action start and changed at the recorded release milestone" });
    archives.set(choice, packReplay(trace));
    onProgress({ completed: choiceIndex + 1, total: DILEMMA_CHOICES.length, choice, label: `${choiceIndex + 1} of 3 commitments recorded` });
    await yieldToWorker();
  }
  return { summaries, archives };
}

/** Records one variant's matchups in any order; the answers come back in the order asked. */
export type RecordMatchups = (play: PlaybookDraft, matchups: Array<{ profile: CounterLabProfile; mode: CounterLabMode }>, recorded: (index: number) => void) => Promise<PackedCounterLabTrial[]>;
export async function analyzeCounterLab(draft: PlaybookDraft, profiles: CounterLabProfile[], modes: CounterLabMode[], onProgress: (progress: CounterLabProgress) => void,
  shouldCancel: () => boolean = () => false, onBaseline?: (results: CounterLabSummary[], archives: Map<string, ReplayArchive>) => void, ai?: CounterLabAI, record?: RecordMatchups): Promise<CounterLabAnalysis> {
  // Own the request across async progress callbacks; caller edits require a new analysis.
  draft = structuredClone(draft);
  profiles = structuredClone(profiles);
  modes = structuredClone(modes);
  validateCounterLabInput(draft, profiles, modes);
  const repairs = createCounterLabRepairs(draft);
  // Only the currently executing trial owns raw samples. Completed trials,
  // including unverified candidates awaiting a verdict, retain packed data.
  const detailArchives = new Map<string, ReplayArchive>();
  const originals: CounterLabSummary[] = [];
  const candidates: CounterLabRepair[] = [];
  const total = (repairs.length + 1) * profiles.length * modes.length;
  const matchups = profiles.flatMap((profile) => modes.map((mode) => ({ profile, mode })));
  let completed = 0;
  for (const variant of [{ id: "original", name: "Original play", play: draft, reason: "" }, ...repairs]) {
    const results: CounterLabSummary[] = [];
    const archives = new Map<string, ReplayArchive>();
    const isRepair = variant.id !== "original";
    const report = (index: number) => {
      const { profile, mode } = matchups[index];
      onProgress({ completed: ++completed, total, label: `${profile.label} · ${mode === "scripted" ? "Drawn play" : "Adaptive offense"}`, stage: isRepair ? "repairs" : "defenses" });
    };
    if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
    // The original passed request validation; each private repair needs one check.
    if (isRepair) validateCounterLabInput(variant.play, profiles, modes);
    if (record) for (const [index, { replay, summary }] of (await record(variant.play, matchups, report)).entries()) {
      const result = { ...summary, profile: matchups[index].profile };
      results.push(result); archives.set(`${variant.id}:${result.key}`, replay);
    } else {
      const createRun = prepareSimulationRun(variant.play);
      for (const [index, { profile, mode }] of matchups.entries()) {
        if (shouldCancel()) throw new DOMException("Analysis cancelled", "AbortError");
        const { replay, summary: result } = await completedCounterLabTrialAsync(variant.play, profile, mode, shouldCancel, createRun, isRepair, ai);
        results.push(result); archives.set(`${variant.id}:${result.key}`, replay);
        report(index);
        await yieldToWorker();
      }
    }
    if (variant.id === "original") {
      originals.push(...results); archives.forEach((archive, key) => detailArchives.set(key, archive));
      onBaseline?.(originals, detailArchives);
    } else {
      const evidence = results.map((result) => repairEvidence(originals.find((original) => original.key === result.key)!, result));
      if (!evidence.some((item) => item.verified)) continue;
      archives.forEach((archive, key) => detailArchives.set(key, archive));
      candidates.push({ ...variant, results, evidence, averageGain: evidence.reduce((sum, item) => sum + item.gain, 0) / evidence.length,
        bestGain: Math.max(0, ...evidence.map((item) => item.gain)), resolvedBreakdowns: evidence.filter((item) => item.cleared).length });
    }
  }
  return { results: originals, repairs: candidates, detailArchives };
}
