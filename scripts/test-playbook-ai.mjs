import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { STARTER_PLAYS } from '../frontend/src/features/playbook/data.ts';
import { AI_LEVELS, DEFAULT_SIMULATION_SETTINGS, PLAYBOOK_DEFAULT_SETTINGS } from '../frontend/src/features/playbook/types.ts';
import { advanceSimulationState, createSimulationRun, getAuthoritativeSimulationFrame, setSimulationRunSettings } from '../frontend/src/features/playbook/simulation.ts';

const settingsFor = (offenseAI, defenseAI, extra = {}) => ({ ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', defenseStrategy: 'help',
  ...(offenseAI ? { offenseAI } : {}), ...(defenseAI ? { defenseAI } : {}), ...extra });
const frameOf = (run) => getAuthoritativeSimulationFrame(run);
function finish(run, onStep = () => {}) {
  for (let step = 0; run.elapsedMs < run.durationMs; step++) {
    assert.ok(step < 2000, 'every possession ends');
    advanceSimulationState(run, 50);
    onStep(run);
  }
  return frameOf(run);
}
const play = (name) => STARTER_PLAYS.find((item) => item.name === name);

if (!isMainThread) {
  // One worker per matchup keeps the whole comparison to a few seconds.
  const [offense, defense] = workerData, qualities = [];
  for (const source of STARTER_PLAYS) for (const [defenseScheme, defenseStrategy] of [['man-to-man', 'help'], ['zone-2-3', 'contain']]) {
    const frame = finish(createSimulationRun(source, settingsFor(offense, defense, { defenseScheme, defenseStrategy }), undefined, { seed: 42 }), (run) => {
      for (const marker of [...run.players, ...run.defenders]) assert.ok(marker.x >= 0 && marker.x <= 100 && marker.y >= 0 && marker.y <= 100, `${source.name}: everyone stays on the court`);
    });
    assert.ok(frame.shotRelease, `${source.name}: the possession ends with a shot`);
    qualities.push(frame.shotRelease.quality);
  }
  parentPort.postMessage(qualities.reduce((sum, value) => sum + value, 0) / qualities.length);
} else {
  const { captureSimulationSession, restoreSimulationSession, seekSimulationSession } = await import('../frontend/src/features/playbook/simulationSession.ts');
  const { validatePlaybookDocument, validateReadCoachSessionRecord } = await import('../frontend/src/features/playbook/documentValidation.ts');
  const { arrowControl } = await import('../frontend/src/features/playbook/playbookPaths.ts');
  const { mirrorPlaybook } = await import('../frontend/src/features/playbook/mirrorPlay.ts');
  const { possessionReport } = await import('../frontend/src/features/playbook/possessionReport.ts');

  assert.deepEqual(AI_LEVELS, ['standard', 'pro', 'elite']);
  assert.equal(PLAYBOOK_DEFAULT_SETTINGS.offenseAI, 'elite');
  assert.equal(PLAYBOOK_DEFAULT_SETTINGS.defenseAI, 'elite');
  assert.equal('offenseAI' in DEFAULT_SIMULATION_SETTINGS, false, 'older recordings and Counter Lab keep the standard AI');

  // Naming the standard level is the same possession as omitting it.
  const horns = play('Horns');
  assert.deepEqual(finish(createSimulationRun(horns, settingsFor('standard', 'standard'), undefined, { seed: 7 })), finish(createSimulationRun(horns, settingsFor(), undefined, { seed: 7 })));
  // "Follow the drawing" and "Hold positions" never hand control to a planner.
  const scripted = { offenseMode: 'scripted' }, still = { defenseStrategy: 'off' };
  assert.deepEqual(finish(createSimulationRun(horns, settingsFor('elite', undefined, scripted), undefined, { seed: 7 })).players, finish(createSimulationRun(horns, settingsFor(undefined, undefined, scripted), undefined, { seed: 7 })).players);
  const held = createSimulationRun(horns, settingsFor(undefined, 'elite', still), undefined, { seed: 7 }), before = structuredClone(held.defenders);
  finish(held);
  const plain = createSimulationRun(horns, settingsFor(undefined, undefined, still), undefined, { seed: 7 });
  finish(plain);
  assert.deepEqual(held.defenders, plain.defenders);
  assert.equal(held.defenders.length, before.length);

  for (const key of ['offenseAI', 'defenseAI']) assert.throws(() => createSimulationRun(horns, { ...settingsFor(), [key]: 'genius' }), new RegExp(key), 'unknown levels are refused');

  // The same seed gives the same possession, a level can change mid-play, and
  // the recording replays both exactly and through saved-lesson validation.
  const record = () => {
    const run = createSimulationRun(horns, settingsFor('elite', 'elite'), undefined, { recordSession: true, seed: 11 });
    for (let step = 0; step < 40; step++) advanceSimulationState(run, 50);
    setSimulationRunSettings(run, settingsFor('pro', 'elite'));
    for (let step = 0; step < 40; step++) advanceSimulationState(run, 50);
    return run;
  };
  const first = record(), second = record();
  assert.deepEqual(frameOf(first), frameOf(second), 'smarter levels stay deterministic');
  seekSimulationSession(first, first.elapsedMs);
  const session = captureSimulationSession(first);
  assert.equal(session.initialSettings.offenseAI, 'elite');
  validateReadCoachSessionRecord(session);
  const restored = frameOf(restoreSimulationSession(session));
  assert.deepEqual(restored.players, frameOf(first).players);
  assert.deepEqual(restored.defenders, frameOf(first).defenders);
  // Rewinding and playing forward again repeats the recorded possession.
  for (const name of ['Horns', 'Spain pick and roll', 'Triangle']) {
    const live = createSimulationRun(play(name), settingsFor('elite', 'elite'), undefined, { recordSession: true, seed: 5 });
    for (let step = 0; step < 150; step++) advanceSimulationState(live, 50);
    const end = live.elapsedMs, middle = end * 0.45;
    seekSimulationSession(live, end);
    const expected = structuredClone(frameOf(live));
    seekSimulationSession(live, middle);
    seekSimulationSession(live, end);
    assert.deepEqual(frameOf(live), expected, `${name}: rewinding keeps the same possession`);
  }
  const damaged = structuredClone(session);
  damaged.initialSettings.defenseAI = 'genius';
  assert.throws(() => validateReadCoachSessionRecord(damaged), /settings/);

  // Flip side: positions mirror, everything else stays, and twice is a no-op.
  for (const source of STARTER_PLAYS) {
    const flipped = mirrorPlaybook(source), back = mirrorPlaybook(flipped);
    source.players.forEach((player, index) => {
      assert.ok(Math.abs(flipped.players[index].x - (100 - player.x)) < 1e-9);
      assert.equal(flipped.players[index].y, player.y);
      assert.equal(flipped.players[index].id, player.id);
      assert.ok(Math.abs(back.players[index].x - player.x) < 1e-9, `${source.name}: flipping twice restores the play`);
    });
    source.arrows.forEach((arrow, index) => {
      assert.ok(Math.abs(flipped.arrows[index].end.x - (100 - arrow.end.x)) < 1e-9);
      assert.equal(flipped.arrows[index].kind, arrow.kind);
      assert.equal(flipped.arrows[index].id, arrow.id);
    });
  }
  const area = { center: { x: 20, y: 30 }, radiusFeet: 4 }, arrow = { id: 'a', kind: 'movement', start: { x: 10, y: 20 }, end: { x: 30, y: 40 }, control: { x: 15, y: 25 }, exit_target: { x: 5, y: 5 } };
  const extras = { ...structuredClone(horns), branches: [{ id: 'b', name: 'Ending', afterActionId: 'a', continuation: [structuredClone(arrow)] }], spacingGates: { version: 1, gates: [{ id: 'g', playerId: 1, area: structuredClone(area) }] } };
  const original = structuredClone(extras), flippedExtras = mirrorPlaybook(extras);
  assert.deepEqual(extras, original, 'flipping never edits the source play');
  assert.deepEqual(flippedExtras.branches[0].continuation[0], { ...arrow, start: { x: 90, y: 20 }, end: { x: 70, y: 40 }, control: { x: 85, y: 25 }, exit_target: { x: 95, y: 5 } });
  assert.deepEqual(flippedExtras.spacingGates.gates[0].area, { center: { x: 80, y: 30 }, radiusFeet: 4 });
  // Waits, route-point gates, and unsaved curve bends survive the flip.
  const routePoint = { routePhase: 'main', routeSegment: 2, progress: 0.5 };
  const connected = { ...structuredClone(horns), branches: [], arrows: [
    { id: 'curl', kind: 'movement', sequence: 1, timing: 1.2, path: 'curve', actor_id: 2, start: { x: horns.players[1].x, y: horns.players[1].y }, end: { x: 40, y: 60 }, timingPlan: { startAtMs: 0, waits: [] } },
    { id: 'after', kind: 'movement', sequence: 2, timing: 1.2, path: 'straight', actor_id: 3, start: { x: horns.players[2].x, y: horns.players[2].y }, end: { x: 70, y: 60 },
      timingPlan: { startAtMs: 0, waits: [{ id: 'wait', actionId: 'curl', event: 'route-point', playerId: 2, ...routePoint }] } },
  ], spacingGates: { version: 1, gates: [{ id: 'gate', playerId: 3, area: { shape: 'circle', center: { x: 30, y: 50 }, radiusFeet: 5 }, rule: 'inside', scope: 'shared',
    trigger: { actionId: 'curl', event: 'route-point', routePlayerId: 2, ...routePoint }, beforeSeconds: 0, afterSeconds: 0 }] } };
  validatePlaybookDocument(connected);
  const flippedConnected = mirrorPlaybook(connected);
  validatePlaybookDocument(flippedConnected);
  assert.deepEqual(flippedConnected.arrows[1].timingPlan, connected.arrows[1].timingPlan);
  assert.deepEqual(flippedConnected.spacingGates.gates[0].trigger, connected.spacingGates.gates[0].trigger);
  const bend = arrowControl(connected.arrows[0]), flippedBend = arrowControl(flippedConnected.arrows[0]);
  assert.ok(Math.abs(flippedBend.x - (100 - bend.x)) < 1e-9 && flippedBend.y === bend.y, 'a default curve bends toward the mirrored side');
  assert.ok(finish(createSimulationRun(mirrorPlaybook(horns), settingsFor('elite', 'elite'), undefined, { seed: 7 })).shotRelease, 'a flipped play still runs');

  // The possession report repeats the engine's own release record.
  const reported = createSimulationRun(horns, settingsFor('elite', 'elite'), undefined, { seed: 7 });
  assert.equal(possessionReport(frameOf(reported)), null, 'there is no report before the shot');
  const ended = finish(reported), report = possessionReport(ended);
  assert.equal(report.result, ended.shotResult);
  assert.equal(report.quality, ended.shotRelease.quality);
  assert.equal(report.shooterId, ended.shotRelease.shooter.id);
  assert.equal(report.result === 'made', report.quality >= 68);

  // Each smarter side has to actually play better across every starter play.
  const average = (...matchup) => new Promise((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: matchup }).once('message', resolve).once('error', reject));
  const [base, proOffense, eliteOffense, bothElite] = await Promise.all([average('standard', 'standard'), average('pro', 'standard'), average('elite', 'standard'), average('elite', 'elite')]);
  const line = `standard ${base.toFixed(1)}, pro offense ${proOffense.toFixed(1)}, elite offense ${eliteOffense.toFixed(1)}, elite both ${bothElite.toFixed(1)}`;
  assert.ok(proOffense > base + 12, `Pro offense creates better shots (${line})`);
  assert.ok(eliteOffense > proOffense - 0.5, `Elite offense keeps up with Pro (${line})`);
  assert.ok(bothElite < eliteOffense - 1.5, `Elite defense lowers an Elite offense's shot quality (${line})`);
  console.log(`Playbook AI, flip side, and possession report checks passed · average shot quality: ${line}`);
}
