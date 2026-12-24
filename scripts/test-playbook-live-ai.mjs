import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/* The second generation of Pro and Elite play, plus everything it must not
 * change: recordings saved with the first one still replay move for move. */
const root = process.env.ARC_PLAYBOOK_SOURCE ?? new URL('../frontend/src/features/playbook/', import.meta.url).href;
const { STARTER_PLAYS } = await import(`${root}data.ts`);
const { DEFAULT_SIMULATION_SETTINGS, PLAYBOOK_DEFAULT_SETTINGS } = await import(`${root}types.ts`);
const { advanceSimulationState, createSimulationRun, getAuthoritativeSimulationFrame } = await import(`${root}simulation.ts`);

const live = { aiVersion: 2, steals: true };
const settingsFor = (offenseAI, defenseAI, extra = {}) => ({ ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', offenseAI, defenseAI, ...extra });
const play = (name) => STARTER_PLAYS.find((item) => item.name === name);
function finish(run, onStep = () => {}) {
  for (let step = 0; run.elapsedMs < run.durationMs; step++) {
    assert.ok(step < 2000, 'every possession ends');
    advanceSimulationState(run, 50);
    onStep(run);
  }
  return getAuthoritativeSimulationFrame(run);
}
/** Every position at every step, rounded only past what the engine can repeat. */
function fingerprint(offense, defense, extra) {
  const hash = createHash('sha256');
  for (const [name, defenseScheme, defenseStrategy] of [['Horns', 'man-to-man', 'help'], ['Spain pick and roll', 'zone-2-3', 'switch'], ['Drive and kick', 'man-to-man', 'trap-rotate'], ['Chicago', 'pack-line', 'drop']]) {
    finish(createSimulationRun(play(name), settingsFor(offense, defense, { defenseScheme, defenseStrategy, ...extra }), undefined, { seed: 42 }), (run) =>
      hash.update([...run.players, ...run.defenders].map((marker) => `${marker.x.toFixed(6)},${marker.y.toFixed(6)}`).join('|')));
  }
  return hash.digest('hex').slice(0, 16);
}
if (process.env.ARC_PRINT_FINGERPRINTS) {
  console.log(JSON.stringify({ elite: fingerprint('elite', 'elite'), pro: fingerprint('pro', 'pro'), standard: fingerprint(undefined, undefined) }));
  process.exit(0);
}
const SECOND_GENERATION = { elite: 'a247539a876e58be', pro: '8358de58cdc24f63', mixed: 'cf6eaceda91bb934' };
const FIRST_GENERATION = { elite: '1c187a1a46ef1acd', pro: 'ef914e2fe2fbdc24', standard: 'b2bbb9594c773c64' };

if (!isMainThread) {
  const { offense, defense, extra } = workerData;
  let grind = 0, quality = 0, shots = 0, made = 0, steals = 0, possessions = 0;
  const coverages = [['man-to-man', 'switch'], ['box-and-one', 'drop'], ['pack-line', 'help']];
  for (const source of STARTER_PLAYS) for (const [defenseScheme, defenseStrategy] of coverages) {
    const run = createSimulationRun(source, settingsFor(offense, defense, { defenseScheme, defenseStrategy, ...extra }), undefined, { seed: 42 });
    const frame = finish(run, () => {
      const drive = run.actions.find((action) => action.adaptiveReadLabel && action.arrow.kind === 'movement' && action.execution?.phase === 'approach');
      const speed = drive && run.velocities.get(`player:${drive.actorId}`);
      if (drive && run.elapsedMs - drive.execution.startedAtMs > 350 && Math.hypot(speed?.x ?? 0, speed?.y ?? 0) < 4) grind += 50;
      for (const marker of [...run.players, ...run.defenders]) assert.ok(marker.x >= 0 && marker.x <= 100 && marker.y >= 0 && marker.y <= 100, `${source.name}: everyone stays on the court`);
    });
    possessions++;
    assert.ok(Boolean(frame.shotRelease) !== Boolean(frame.turnover), `${source.name}: a possession ends with one shot or one steal`);
    if (frame.turnover) steals++;
    else { shots++; quality += frame.shotRelease.quality; made += frame.shotResult === 'made' ? 1 : 0; }
  }
  parentPort.postMessage({ grind: grind / possessions, quality: quality / shots, made: made / possessions, steals: steals / possessions });
} else {
  const { captureSimulationSession, restoreSimulationSession, seekSimulationSession } = await import('../frontend/src/features/playbook/simulationSession.ts');
  const { getOffenseReads, setSimulationRunSettings } = await import('../frontend/src/features/playbook/simulation.ts');
  const { validateReadCoachSessionRecord } = await import('../frontend/src/features/playbook/documentValidation.ts');
  const { laneThreat } = await import('../frontend/src/features/playbook/passingLanes.ts');
  const { planLateSwitch, planMatchupTrade } = await import('../frontend/src/features/playbook/defenseAI.ts');
  const { possessionReport, turnoverReport } = await import('../frontend/src/features/playbook/possessionReport.ts');
  const { DEFENSE_TEST_SCHEMES, rankDefenseTest, testAgainstDefense } = await import('../frontend/src/features/playbook/defenseTest.ts');
  const { createPlaybookSimulationHost } = await import('../frontend/src/features/playbook/playbookSimulationHost.ts');
  const { parseSimulationResponse } = await import('../frontend/src/features/playbook/playbookSimulationProtocol.ts');
  const { fromCourtFeet, HOOP_POINT } = await import('../frontend/src/features/playbook/courtFeet.ts');
  const horns = play('Horns');

  // Recordings carry their own settings. Without aiVersion they are first
  // generation, and every step has to match what was saved.
  assert.deepEqual({ elite: fingerprint('elite', 'elite'), pro: fingerprint('pro', 'pro'), standard: fingerprint(undefined, undefined) }, FIRST_GENERATION, 'saved Pro, Elite, and Standard recordings keep replaying as they were');
  assert.equal(fingerprint('elite', 'elite', { aiVersion: 1, steals: true }), FIRST_GENERATION.elite, 'steals need the second generation');
  assert.equal(fingerprint(undefined, undefined, live), FIRST_GENERATION.standard, 'Standard ignores the new settings');
  assert.deepEqual({ elite: fingerprint('elite', 'elite', live), pro: fingerprint('pro', 'pro', live), mixed: fingerprint('elite', 'pro', live) }, SECOND_GENERATION, 'second-generation recordings keep replaying as they were');
  assert.equal('aiVersion' in DEFAULT_SIMULATION_SETTINGS, false, 'Counter Lab and older recordings are untouched');
  for (const bad of [{ aiVersion: 4 }, { aiVersion: '2' }, { steals: 'yes' }]) assert.throws(() => createSimulationRun(horns, settingsFor('elite', 'elite', bad)), /aiVersion|steals/);
  // Dropping to Standard and coming back keeps the newer behavior.
  const toggled = createSimulationRun(horns, settingsFor('elite', 'elite', live), undefined, { seed: 3 });
  setSimulationRunSettings(toggled, settingsFor('standard', 'standard', live));
  assert.equal(toggled.settings.aiVersion, undefined);
  setSimulationRunSettings(toggled, settingsFor('elite', 'elite', live));
  assert.deepEqual([toggled.settings.aiVersion, toggled.settings.steals], [2, true]);

  // Passing lanes: a defender beside the lane is a threat, one behind the
  // passer or far away isn't, and neither end of the pass can be picked off.
  const at = (id, x, y) => ({ id, ...fromCourtFeet({ x, y }) });
  const from = fromCourtFeet({ x: -15, y: 25 }), to = fromCourtFeet({ x: 15, y: 25 });
  const beside = laneThreat(from, to, 900, [at(1, 0, 26), at(2, -14, 40)], 1);
  assert.equal(beside.defenderId, 1);
  assert.ok(beside.margin > 0.05, 'standing next to the lane beats the ball');
  assert.ok(laneThreat(from, to, 900, [at(1, 0, 42)], 1).margin < -0.2, 'a far defender is late');
  assert.ok(laneThreat(from, to, 900, [at(1, -18, 25)], 1).margin < beside.margin, 'a beaten defender is no threat');
  assert.equal(laneThreat(from, fromCourtFeet({ x: -7, y: 25 }), 400, [at(1, -11, 25)], 1), null, 'short passes are safe');

  // Rotating teammates trade players instead of running past each other.
  const men = { 1: at(1, 18, 20), 2: at(2, -18, 20) };
  assert.deepEqual(planMatchupTrade([at(1, -15, 18), at(2, 15, 18)], (id) => men[id], HOOP_POINT, 3), { first: 1, second: 2 });
  assert.equal(planMatchupTrade([at(1, 15, 18), at(2, -15, 18)], (id) => men[id], HOOP_POINT, 3), null, 'good matchups stay put');
  // Only a helper who is ahead of the ball can take over for a beaten defender.
  const handler = at(1, 0, 24), beaten = at(1, 0, 32);
  assert.equal(planLateSwitch(beaten, handler, [at(2, 2, 19), at(3, 0, 30)], HOOP_POINT), 2);
  assert.equal(planLateSwitch(beaten, handler, [at(3, 0, 30)], HOOP_POINT), null);
  assert.equal(planLateSwitch(at(1, 0, 21), handler, [at(2, 2, 19)], HOOP_POINT), null, 'a defender still in front keeps the ball');

  // Find a stolen pass, then hold the whole flow to it: no shot follows, the
  // report explains it, and rewinding or reloading repeats it exactly.
  let stolen = null;
  for (let seed = 1; !stolen && seed < 12; seed++) for (const name of ['Pistol', 'Princeton backdoor', 'Chicago', 'Floppy', 'Flex', 'Shuffle']) for (const defenseScheme of ['man-to-man', 'zone-2-3']) {
    if (stolen) break;
    const settings = settingsFor(seed % 2 ? 'standard' : 'pro', 'elite', { ...live, defenseScheme, defenseStrategy: 'deny-lanes' });
    const run = createSimulationRun(play(name), settings, undefined, { recordSession: true, seed });
    if (finish(run).turnover) stolen = { run, settings, name, seed };
  }
  assert.ok(stolen, 'an Elite defense steals some passes');
  const ending = getAuthoritativeSimulationFrame(stolen.run);
  assert.equal(ending.shotRelease, null);
  assert.equal(ending.shotResult, 'pending');
  assert.equal(ending.ballHandlerId, null);
  assert.equal(possessionReport(ending), null);
  assert.equal(turnoverReport(ending).defenderId, ending.turnover.defenderId);
  assert.match(turnoverReport(ending).takeaway, /passing lane/);
  assert.ok(ending.execution.some((action) => action.phase === 'obstructed' && /stole the pass/.test(action.notice ?? '')));
  assert.deepEqual(getOffenseReads(stolen.run), []);
  const end = stolen.run.elapsedMs;
  seekSimulationSession(stolen.run, ending.turnover.atMs * 0.6);
  assert.equal(getAuthoritativeSimulationFrame(stolen.run).turnover, undefined, 'rewinding gives the ball back');
  seekSimulationSession(stolen.run, end);
  assert.deepEqual(getAuthoritativeSimulationFrame(stolen.run), ending);
  const session = captureSimulationSession(stolen.run);
  assert.deepEqual([session.initialSettings.aiVersion, session.initialSettings.steals], [2, true]);
  validateReadCoachSessionRecord(session);
  assert.deepEqual(getAuthoritativeSimulationFrame(restoreSimulationSession(JSON.parse(JSON.stringify(session)))).turnover, ending.turnover);
  for (const bad of [{ aiVersion: 9 }, { steals: 1 }]) assert.throws(() => validateReadCoachSessionRecord({ ...session, initialSettings: { ...session.initialSettings, ...bad } }), /settings/);
  assert.equal(finish(createSimulationRun(play(stolen.name), { ...stolen.settings, steals: false }, undefined, { seed: stolen.seed })).turnover, undefined, 'the setting turns steals off');

  // A covered drawn pass waits for an opening, with or without Timing edits, and
  // moves pinned to start together still do.
  const waiting = { ...structuredClone(horns), branches: [], ball: null, arrows: [],
    players: [at(1, -18, 26), at(2, 18, 26), at(3, -20, 6), at(4, 20, 6), at(5, 0, 38)],
    defenders: [at(1, -15, 22), at(2, 1, 26.5), at(3, -16, 7), at(4, 16, 7), at(5, 0, 32)] };
  waiting.ball = { x: waiting.players[0].x, y: waiting.players[0].y };
  const drawnPass = (timing) => ({ id: 'swing', kind: 'pass', sequence: 1, timing: 1, path: 'straight', actor_id: 1, recipient_id: 2,
    start: { x: waiting.players[0].x, y: waiting.players[0].y }, end: { x: waiting.players[1].x, y: waiting.players[1].y }, ...timing });
  const cut = (timing) => ({ id: 'cut', kind: 'movement', sequence: 1, timing: 1, path: 'straight', actor_id: 5,
    start: { x: waiting.players[4].x, y: waiting.players[4].y }, end: fromCourtFeet({ x: 8, y: 40 }), ...timing });
  const holdFor = (arrows, level) => {
    const run = createSimulationRun({ ...waiting, arrows }, settingsFor(level, 'elite', live), undefined, { seed: 4 });
    while (run.elapsedMs < 400) advanceSimulationState(run, 50);
    return getAuthoritativeSimulationFrame(run).execution.filter((action) => ['swing', 'cut'].includes(action.actionId));
  };
  const timed = { timingPlan: { startAtMs: 0, waits: [] } }, pinned = { timingPlan: { startAtMs: 0, waits: [], syncId: 'pin' } };
  for (const [label, arrows] of [['untimed', [drawnPass({})]], ['timed', [drawnPass(timed)]], ['pinned', [drawnPass(pinned), cut(pinned)]]]) {
    const held = holdFor(arrows, 'elite');
    assert.equal(held.length, arrows.length);
    for (const action of held) assert.equal(action.startedAtMs, null, `${label}: Elite waits for the lane`);
    assert.ok(held.some((action) => /passing lane/.test(action.notice ?? '')), `${label}: the wait is explained`);
    assert.ok(holdFor(arrows, 'standard').every((action) => action.startedAtMs !== null), `${label}: Standard throws right away`);
  }

  // A make right on the line says so.
  const base = finish(createSimulationRun(horns, settingsFor('elite', 'standard', live), undefined, { seed: 7 }));
  const onLine = possessionReport({ ...base, shotResult: 'made', shotRelease: { ...base.shotRelease, quality: 68 } });
  assert.equal(onLine.takeaway, 'Right on the 68% make line');

  // Paused reads are ranked options from the live moment, and asking for them
  // never changes what happens next.
  const asked = createSimulationRun(horns, settingsFor('elite', 'elite', live), undefined, { seed: 5 }), quiet = createSimulationRun(horns, settingsFor('elite', 'elite', live), undefined, { seed: 5 });
  let offered = 0;
  while (asked.elapsedMs < asked.durationMs) {
    advanceSimulationState(asked, 50); advanceSimulationState(quiet, 50);
    const reads = getOffenseReads(asked);
    assert.ok(reads.length <= 3 && new Set(reads.map((read) => read.label)).size === reads.length);
    for (const read of reads) assert.ok(read.quality >= 0 && read.quality <= 100 && [2, 3].includes(read.points));
    offered += reads.length;
  }
  assert.ok(offered > 20);
  assert.deepEqual(getAuthoritativeSimulationFrame(asked), getAuthoritativeSimulationFrame(quiet));
  const host = createPlaybookSimulationHost();
  let request = 0, revision = 0;
  const send = (command) => host({ sessionId: 'reads', requestId: ++request, revision: command.type === 'frame' ? revision : ++revision, ...command });
  assert.equal(send({ type: 'start', drawing: horns, settings: PLAYBOOK_DEFAULT_SETTINGS, seed: 4 }).view.reads, undefined, 'nothing is computed during playback');
  let latest = null;
  for (let step = 0; step < 12 || latest.view.frame.ballPhase !== 'held'; step++) { latest = send({ type: 'frame', deltaMs: 50 }); assert.equal(latest.view.reads, undefined); }
  const paused = send({ type: 'playback', playing: false });
  assert.equal(paused.view.frame.ballPhase, 'held');
  parseSimulationResponse(structuredClone(paused));
  assert.ok(paused.view.reads.length > 0, 'pausing shows the options');
  const broken = structuredClone(paused);
  broken.view.reads[0].quality = 140;
  assert.throws(() => parseSimulationResponse(broken), /offense read/);

  // New possessions of the same play and defense don't all look alike, but any
  // one of them can be repeated.
  let varied = 0;
  for (const name of ['Drive and kick', 'Chicago', 'Floppy', '1-4 high', '3-out 2-in']) {
    const endings = [1, 2, 3, 4, 5].map((seed) => { const run = createSimulationRun(play(name), settingsFor('elite', 'elite', live), undefined, { seed: seed * 7919 }); finish(run); return JSON.stringify(run.players); });
    if (new Set(endings).size > 1) varied++;
  }
  assert.ok(varied >= 3, `new possessions vary (${varied} of 5 plays did)`);

  // The defense test counts every possession once and ranks the best stop first.
  const rows = ['man-to-man', 'zone-2-3'].map((scheme) => testAgainstDefense(play('Drive and kick'), { ...PLAYBOOK_DEFAULT_SETTINGS, ...live }, scheme, 2));
  for (const row of rows) assert.equal(row.made + row.missed + row.steals, 2);
  assert.deepEqual(testAgainstDefense(play('Drive and kick'), { ...PLAYBOOK_DEFAULT_SETTINGS, ...live }, 'zone-2-3', 2), rows[1], 'repeating a test repeats its result');
  assert.equal(DEFENSE_TEST_SCHEMES.length, 10);
  assert.deepEqual(rankDefenseTest([{ scheme: 'a', points: 4, quality: 70 }, { scheme: 'b', points: 0, quality: 60 }, { scheme: 'c', points: 0, quality: 55 }]).map((row) => row.scheme), ['c', 'b', 'a']);
  const short = { ...structuredClone(play('Drive and kick')), defenders: structuredClone(play('Drive and kick').defenders).slice(0, 3) };
  assert.throws(() => testAgainstDefense(short, PLAYBOOK_DEFAULT_SETTINGS, 'zone-2-3', 1), /five defenders/);

  // Random plays, edits, seeks, and setting changes from the engine auditor. It
  // expects a finished move to end on its spot; these levels may finish one
  // early beside a defender, so that one comparison uses the real position.
  const { executeAuditCase, generateAuditCase } = await import('./lib/simulation-adversarial.mjs');
  for (let index = 0; index < 14; index++) {
    const test = generateAuditCase(910000 + index, { index, commands: 40 }), level = index % 2 ? 'elite' : 'pro';
    const upgrade = (settings) => Object.assign(settings, { offenseMode: 'adaptive', offenseAI: level, defenseAI: 'elite', ...live });
    upgrade(test.settings);
    test.commands.filter((command) => command.kind === 'settings').forEach((command) => upgrade(command.settings));
    const result = executeAuditCase(test, { mutateSnapshot(snapshot) {
      const position = (id) => snapshot.markers.find((marker) => marker.team === 'player' && marker.id === id);
      for (const action of snapshot.actions) if (action.execution?.phase === 'completed') {
        const actor = position(action.actorId), user = position(action.userId);
        if (actor) { action.target = { x: actor.x, y: actor.y }; actor.velocity = { x: 0, y: 0 }; }
        if (user) action.userTarget = { x: user.x, y: user.y };
      }
    } });
    assert.ok(result.ok, `random case ${index}: ${result.failure?.code} ${result.failure?.message}`);
  }

  // Across every starter play: drives stop grinding into a set defender, steals
  // stay occasional, and each smarter side still helps its own team.
  const compare = (offense, defense, extra) => new Promise((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: { offense, defense, extra } }).once('message', resolve).once('error', reject));
  const [older, elite, eliteVsPro, eliteVsStandard] = await Promise.all([compare('elite', 'elite', {}), compare('elite', 'elite', live), compare('elite', 'pro', live), compare('elite', 'standard', live)]);
  const line = `stuck drives ${older.grind.toFixed(0)} to ${elite.grind.toFixed(0)} ms, steals ${(elite.steals * 100).toFixed(0)}%, quality ${elite.quality.toFixed(1)} / ${eliteVsPro.quality.toFixed(1)} / ${eliteVsStandard.quality.toFixed(1)} against Elite / Pro / Standard`;
  assert.ok(elite.grind < older.grind * 0.5, `cut-off drives become a new read (${line})`);
  assert.equal(older.steals, 0);
  assert.ok(elite.steals < 0.12, `steals stay occasional (${line})`);
  assert.ok(elite.quality < eliteVsPro.quality - 1 && eliteVsPro.quality < eliteVsStandard.quality + 0.5, `better defenses give up worse shots (${line})`);
  console.log(`Second-generation Playbook AI checks passed · ${line}`);
}
