import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/* The fourth generation of Playbook AI: an offense that works for a make and
 * judges a shot by its release, and a defense that walls off the rim, swarms a
 * shooter, and strips a dribble caught between two defenders. Recordings from the
 * third generation have to keep replaying move for move. */
const { STARTER_PLAYS } = await import('../frontend/src/features/playbook/data.ts');
const { DEFAULT_SIMULATION_SETTINGS } = await import('../frontend/src/features/playbook/types.ts');
const { advanceSimulationState, createSimulationRun, finishSimulationQuietly, getAuthoritativeSimulationFrame, pointDistanceFeet } = await import('../frontend/src/features/playbook/simulation.ts');
const { OFFENSE_PROFILES_BY_VERSION } = await import('../frontend/src/features/playbook/offenseAI.ts');
const { DEFENSE_PROFILES_BY_VERSION, STRIP_ZONE_FEET } = await import('../frontend/src/features/playbook/defenseAI.ts');

const settingsFor = (offenseAI, defenseAI, extra = {}) => ({ ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', offenseAI, defenseAI, aiVersion: 4, steals: true, ...extra });
const play = (name) => STARTER_PLAYS.find((item) => item.name === name);
function finish(run, onStep = () => {}) {
  for (let step = 0; run.elapsedMs < run.durationMs; step++) {
    assert.ok(step < 2000, 'every possession ends');
    advanceSimulationState(run, 50);
    onStep(run);
  }
  return getAuthoritativeSimulationFrame(run);
}

if (!isMainThread) {
  // Both teams share one version, so an older side borrows its old profile.
  const { offense, defense, olderOffense, olderDefense } = workerData;
  if (olderOffense) OFFENSE_PROFILES_BY_VERSION[4].elite = OFFENSE_PROFILES_BY_VERSION[3].elite;
  if (olderDefense) DEFENSE_PROFILES_BY_VERSION[4].elite = DEFENSE_PROFILES_BY_VERSION[3].elite;
  let points = 0, strips = 0, steals = 0, possessions = 0;
  for (const source of STARTER_PLAYS) for (const [defenseScheme, defenseStrategy] of [['man-to-man', 'help'], ['zone-2-3', 'help'], ['pack-line', 'drop']]) {
    const frame = finishSimulationQuietly(createSimulationRun(source, settingsFor(offense, defense, { defenseScheme, defenseStrategy }), undefined, { seed: 42 }));
    possessions++;
    assert.ok(Boolean(frame.shotRelease) !== Boolean(frame.turnover), `${source.name}: a possession ends with one shot or one steal`);
    if (frame.turnover) frame.turnover.receiverId === null ? strips++ : steals++;
    else if (frame.shotResult === 'made') points += frame.shotRelease.shooter.skill === 'threePoint' ? 3 : 2;
  }
  parentPort.postMessage({ points: points / possessions, strips: strips / possessions, steals: steals / possessions });
} else {
  const totals = (offense, defense, older = {}) => new Promise((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: { offense, defense, ...older } }).once('message', resolve).once('error', reject));
  const everyPlay = Promise.all([totals('elite', 'elite'), totals('elite', 'elite', { olderOffense: true }), totals('elite', 'elite', { olderDefense: true }), totals('elite', 'elite', { olderOffense: true, olderDefense: true })])
    .then(async (current) => [...current, ...await Promise.all([totals('elite', 'pro'), totals('elite', 'standard')])]);
  const { captureSimulationSession, restoreSimulationSession, seekSimulationSession } = await import('../frontend/src/features/playbook/simulationSession.ts');
  const { validateReadCoachSessionRecord } = await import('../frontend/src/features/playbook/documentValidation.ts');
  const { turnoverReport } = await import('../frontend/src/features/playbook/possessionReport.ts');
  const { createPlaybookSimulationHost } = await import('../frontend/src/features/playbook/playbookSimulationHost.ts');
  const { parseSimulationCommand, parseSimulationResponse } = await import('../frontend/src/features/playbook/playbookSimulationProtocol.ts');
  const { HOOP_POINT } = await import('../frontend/src/features/playbook/courtFeet.ts');
  const { COUNTER_LAB_DEFAULT_PROFILES, describeEnding } = await import('../frontend/src/features/playbook/counterLabTypes.ts');
  const { runCounterLabTrial } = await import('../frontend/src/features/playbook/counterLabEngine.ts');
  const { endingLabel, explainResult, resultLabel } = await import('../frontend/src/features/playbook/counterLabText.ts');

  // Every position at every step of a third-generation recording.
  const fingerprint = (offense, defense) => {
    const hash = createHash('sha256');
    for (const [name, defenseScheme, defenseStrategy] of [['Horns', 'man-to-man', 'help'], ['Spain pick and roll', 'zone-2-3', 'switch'], ['Drive and kick', 'man-to-man', 'trap-rotate'], ['Chicago', 'pack-line', 'drop']]) {
      finish(createSimulationRun(play(name), settingsFor(offense, defense, { defenseScheme, defenseStrategy, aiVersion: 3 }), undefined, { seed: 42 }), (run) =>
        hash.update([...run.players, ...run.defenders].map((marker) => `${marker.x.toFixed(6)},${marker.y.toFixed(6)}`).join('|')));
    }
    return hash.digest('hex').slice(0, 16);
  };
  assert.deepEqual({ elite: fingerprint('elite', 'elite'), pro: fingerprint('pro', 'pro'), mixed: fingerprint('elite', 'pro') },
    { elite: '9bffebb1df09367f', pro: 'dfe6f5a573560273', mixed: 'f44a14a7d6674806' }, 'third-generation recordings keep replaying as they were');

  // Find a stripped dribble, then hold the whole flow to it.
  let found = null;
  const search = [];
  for (let seed = 1; seed < 6; seed++) for (const source of STARTER_PLAYS) search.push([source, seed]);
  for (const [source, seed] of search) {
    const settings = settingsFor('standard', 'elite');
    if (finishSimulationQuietly(createSimulationRun(source, settings, undefined, { seed })).turnover?.receiverId === null) { found = { source, seed, settings }; break; }
  }
  assert.ok(found, 'the simplest offense dribbles into two defenders sometimes');
  let sinceMs = null, last = null;
  const run = createSimulationRun(found.source, found.settings, undefined, { recordSession: true, seed: found.seed });
  const ending = finish(run, () => {
    if (run.turnover) return;
    last = { handler: run.players.find((player) => player.id === run.ballHandlerId), defenders: structuredClone(run.defenders) };
    const close = last.handler ? last.defenders.filter((defender) => pointDistanceFeet(defender, last.handler) <= 2.9).length : 0;
    sinceMs = close > 1 && pointDistanceFeet(last.handler, HOOP_POINT) <= STRIP_ZONE_FEET ? sinceMs ?? run.elapsedMs : null;
  });
  const { turnover } = ending;
  assert.deepEqual([turnover.receiverId, ending.shotRelease, ending.shotResult, ending.ballHandlerId], [null, null, 'pending', null]);
  assert.equal(last.handler.id, turnover.passerId);
  assert.ok(pointDistanceFeet(turnover.point, HOOP_POINT) <= STRIP_ZONE_FEET, 'only near the rim');
  assert.ok(sinceMs !== null && turnover.atMs - sinceMs >= 250 && turnover.atMs - sinceMs <= 460, `two defenders were there long enough (${turnover.atMs - sinceMs} ms)`);
  const report = turnoverReport(ending);
  assert.equal(report.title, 'Stripped dribble');
  assert.deepEqual(report.lost, { label: 'Lost by', text: `Player ${turnover.passerId}` });
  assert.match(report.takeaway, new RegExp(`defender ${turnover.defenderId} knocked it loose`));
  assert.ok(!ending.execution.some((action) => ['approach', 'windup', 'active'].includes(action.phase)), 'nothing keeps running after it');
  const end = run.elapsedMs;
  seekSimulationSession(run, turnover.atMs - 200);
  assert.equal(getAuthoritativeSimulationFrame(run).turnover, undefined, 'rewinding gives the ball back');
  seekSimulationSession(run, end);
  assert.deepEqual(getAuthoritativeSimulationFrame(run), ending);
  const session = captureSimulationSession(run);
  assert.deepEqual([session.initialSettings.aiVersion, session.initialSettings.steals], [4, true]);
  validateReadCoachSessionRecord(session);
  assert.deepEqual(getAuthoritativeSimulationFrame(restoreSimulationSession(JSON.parse(JSON.stringify(session)))), ending);
  assert.equal(finish(createSimulationRun(found.source, { ...found.settings, steals: false }, undefined, { seed: found.seed })).turnover, undefined, 'the steals setting covers it');
  assert.notEqual(finish(createSimulationRun(found.source, { ...found.settings, aiVersion: 3 }, undefined, { seed: found.seed })).turnover?.receiverId, null, 'earlier generations never strip');

  // The board gets the same thing through its worker.
  const host = createPlaybookSimulationHost();
  let request = 0, revision = 0;
  const send = (command) => {
    const message = { sessionId: 'strip', requestId: ++request, revision: command.type === 'frame' ? revision : ++revision, ...command };
    parseSimulationCommand(structuredClone(message));
    return parseSimulationResponse(structuredClone(host(message)));
  };
  let view = send({ type: 'start', drawing: found.source, settings: found.settings, seed: found.seed }).view;
  for (let step = 0; view.playing; step++) { assert.ok(step < 1000); view = send({ type: 'frame', deltaMs: 50 }).view; }
  assert.equal(view.frame.turnover.receiverId, null);
  assert.throws(() => { const bad = structuredClone(host({ sessionId: 'strip', requestId: ++request, revision, type: 'frame', deltaMs: 0 })); delete bad.view.frame.turnover.receiverId; parseSimulationResponse(bad); }, /turnover/);

  // Counter Lab names it, with advice that fits.
  assert.deepEqual(describeEnding(ending, 2), { index: 2, result: 'stolen', points: 0, look: 0, three: false, stripped: true });
  assert.equal(endingLabel(describeEnding(ending, 2)), 'Stripped dribble');
  let trial = null;
  for (const source of STARTER_PLAYS) for (const profile of COUNTER_LAB_DEFAULT_PROFILES) for (const mode of ['scripted', 'adaptive']) {
    if (trial) break;
    const result = runCounterLabTrial(source, profile, mode, undefined, { offense: 'standard', defense: 'elite' });
    if (result.steal?.receiverId === null) trial = result;
  }
  assert.ok(trial, 'Counter Lab sees one too');
  const event = { kind: 'stripped-dribble', atMs: trial.steal.atMs, sequence: null, actionId: null, playerId: trial.steal.passerId };
  assert.match(trial.outcome, /^Defender \d stripped Player \d at \d+\.\ds$/);
  assert.match(resultLabel({ ...trial, firstBreakdown: event }), /^Ball stripped · \d/);
  assert.match(explainResult({ ...trial, firstBreakdown: event }), /Two defenders closed around Player \d/);

  const { executeAuditCase, generateAuditCase } = await import('./lib/simulation-adversarial.mjs');
  for (let index = 0; index < 14; index++) {
    const test = generateAuditCase(940000 + index, { index, commands: 40 }), level = index % 2 ? 'elite' : 'pro';
    const upgrade = (settings) => Object.assign(settings, { offenseMode: 'adaptive', offenseAI: level, defenseAI: 'elite', aiVersion: 4, steals: true });
    upgrade(test.settings);
    test.commands.filter((command) => command.kind === 'settings').forEach((command) => upgrade(command.settings));
    // As in the second-generation checks, a move may finish early beside a defender.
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

  // Each side has to beat the one it replaces, on every starter play.
  const [both, olderOffense, olderDefense, older, againstPro, againstStandard] = await everyPlay;
  const points = (total) => total.points.toFixed(2);
  const line = `points per possession, Elite against Elite: ${points(older)} before, ${points(olderDefense)} with the new offense, ${points(olderOffense)} with the new defense, ${points(both)} with both; ${points(againstPro)} against Pro, ${points(againstStandard)} against Standard; ${(both.steals * 100).toFixed(0)}% stolen passes, ${(both.strips * 100).toFixed(0)}% strips, down from ${(olderOffense.strips * 100).toFixed(0)}% with the old offense`;
  assert.ok(olderDefense.points > older.points + 0.1 && both.points > olderOffense.points + 0.1, `the new offense scores more against either defense (${line})`);
  assert.ok(olderOffense.points < older.points && both.points < olderDefense.points, `the new defense gives up less to either offense (${line})`);
  assert.ok(againstPro.points > both.points + 0.2 && againstStandard.points > againstPro.points, `better defenses give up less (${line})`);
  assert.ok(both.strips < olderOffense.strips * 0.5 && both.strips + both.steals < 0.16, `the offense sees a double team coming, and turnovers stay occasional (${line})`);
  console.log(`Fourth-generation Playbook AI checks passed · ${line}`);
}
