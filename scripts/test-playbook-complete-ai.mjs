import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/* The third generation of Playbook AI: threes with their own make line, ball
 * screens the offense calls itself, team closeouts, Auto defenses that adjust
 * after a score, and keeping a finished possession as a drawing. Recordings from
 * the first two generations are held in place by test-playbook-live-ai.mjs. */
const { STARTER_PLAYS } = await import('../frontend/src/features/playbook/data.ts');
const { DEFAULT_SIMULATION_SETTINGS, PLAYBOOK_DEFAULT_SETTINGS, DEFENSE_SCHEME_ORDER } = await import('../frontend/src/features/playbook/types.ts');
const { advanceSimulationState, chooseDefenseScheme, createSimulationRun, getAuthoritativeSimulationFrame, pointDistanceFeet, setSimulationRunSettings } = await import('../frontend/src/features/playbook/simulation.ts');

const settingsFor = (offenseAI, defenseAI, extra = {}) => ({ ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', offenseAI, defenseAI, aiVersion: 3, steals: true, ...extra });
const play = (name) => STARTER_PLAYS.find((item) => item.name === name);
function finish(run) {
  for (let step = 0; run.elapsedMs < run.durationMs; step++) {
    assert.ok(step < 2000, 'every possession ends');
    advanceSimulationState(run, 50);
  }
  return getAuthoritativeSimulationFrame(run);
}
const worth = (frame) => frame.shotResult === 'made' ? frame.shotRelease.shooter.skill === 'threePoint' ? 3 : 2 : 0;

if (!isMainThread) {
  const { drawPossession } = await import('../frontend/src/features/playbook/possessionDrawing.ts');
  const { validatePlaybookDocument } = await import('../frontend/src/features/playbook/documentValidation.ts');
  const { mirrorPlaybook } = await import('../frontend/src/features/playbook/mirrorPlay.ts');
  // Which side of the screen the handler's route really passes, from the court itself.
  const sideOf = (step) => {
    const start = step.partnerStart, screen = step.arrow.end, around = step.execution.paths.get(step.partnerId).points[1];
    return Math.sign((screen.x - start.x) * (around.y - start.y) - (screen.y - start.y) * (around.x - start.x));
  };
  const { offense, defense, extra } = workerData;
  const total = { possessions: 0, points: 0, threes: 0, forced: 0, steals: 0, screens: 0, kept: 0, screen: null, sides: [], againstNumber: 0, reused: 0 };
  for (const source of STARTER_PLAYS) for (const [defenseScheme, defenseStrategy] of [['man-to-man', 'switch'], ['zone-2-3', 'help'], ['pack-line', 'drop']]) {
    const settings = settingsFor(offense, defense, { defenseScheme, defenseStrategy, ...extra });
    const run = createSimulationRun(source, settings, undefined, { seed: 42 }), frame = finish(run), label = `${source.name} against ${defenseScheme}`;
    total.possessions++;
    assert.ok(Boolean(frame.shotRelease) !== Boolean(frame.turnover), `${label}: a possession ends with one shot or one steal`);
    total.points += worth(frame);
    if (frame.turnover) total.steals++;
    else if (frame.shotRelease.shooter.skill === 'threePoint') {
      total.threes++;
      if (frame.shotRelease.quality < 30) total.forced++;
      if (extra?.aiVersion !== 2) {
        assert.equal(frame.makeLine, 48);
        assert.equal(frame.shotResult, frame.shotRelease.quality >= 48 ? 'made' : 'missed', `${label}: threes use their own line`);
      }
    } else {
      assert.equal(frame.makeLine ?? 68, 68);
      assert.equal(frame.shotResult, frame.shotRelease.quality >= 68 ? 'made' : 'missed', `${label}: twos keep theirs`);
    }
    const screen = run.actions.find((action) => action.arrow.id === 'adaptive-read-screen');
    if (screen) {
      total.screens++;
      assert.ok(['pick-roll', 'pick-pop'].includes(screen.arrow.kind) && screen.actorId !== screen.partnerId, `${label}: a real screen for the ball handler`);
      if (screen.execution.usedAtMs != null) total.screen ??= { name: source.name, settings };
    }

    // The same possession as a drawing: valid, in order, and joined up.
    if (frame.turnover) continue;
    const arrows = drawPossession(run, source.players), at = new Map(source.players.map((player) => [player.id, player]));
    validatePlaybookDocument({ ...structuredClone(source), arrows });
    assert.deepEqual(arrows.map((arrow) => arrow.sequence), arrows.map((arrow) => arrow.sequence).toSorted((a, b) => a - b), `${label}: moves stay in order`);
    let holder = null;
    for (const arrow of arrows) {
      const transfer = arrow.kind === 'pass' || arrow.kind === 'handoff';
      if (transfer) {
        if (holder !== null) assert.equal(arrow.actor_id, holder, `${label}: only the player with the ball passes it`);
        holder = arrow.recipient_id;
      }
      if (arrow.kind === 'movement') {
        assert.ok(pointDistanceFeet(arrow.start, arrow.end) >= 1.9, `${label}: no invisible moves`);
        const last = at.get(arrow.actor_id);
        if (last) assert.ok(pointDistanceFeet(last, arrow.start) < 4.1, `${label}: player ${arrow.actor_id} starts where they stopped`);
        at.set(arrow.actor_id, arrow.end);
      } else {
        if (transfer) at.set(arrow.recipient_id, arrow.end);
        for (const id of [transfer ? arrow.actor_id : arrow.screener_id, arrow.handler_id, arrow.cutter_id]) at.delete(id);
      }
    }
    if (holder !== null) assert.equal(holder, frame.shotRelease.shooter.id, `${label}: the drawing ends with the shooter`);

    // A screen the AI called keeps the side its user went, whoever set it.
    for (const step of run.actions.filter((item) => item.arrow.id === 'adaptive-read-screen' && item.execution?.usedAtMs != null)) {
      const drawn = arrows.find((arrow) => arrow.kind === step.arrow.kind && arrow.screener_id === step.actorId && arrow.handler_id === step.partnerId && pointDistanceFeet(arrow.end, step.arrow.end) < 0.1);
      assert.equal(drawn?.use_side, step.useSide, `${label}: the drawing keeps the side of the screen`);
      assert.equal(sideOf(step), step.useSide);
      total.sides.push(step.useSide);
      if (step.useSide !== (step.actorId % 2 ? -1 : 1)) total.againstNumber++;
      const alone = { ...structuredClone(source), arrows: [{ ...drawn, sequence: 1 }] };
      for (const [copy, side] of [[alone, step.useSide], [mirrorPlaybook(alone), -step.useSide]]) {
        validatePlaybookDocument(structuredClone(copy));
        const again = createSimulationRun(copy, { ...DEFAULT_SIMULATION_SETTINGS, offenseMode: 'scripted' }, undefined, { seed: 1 });
        const bound = again.actions.find((item) => item.arrow.id === drawn.id);
        for (let tick = 0; tick < 200 && !bound.execution?.paths.get(bound.partnerId); tick++) advanceSimulationState(again, 50);
        if (bound.partnerId !== step.partnerId) continue;
        total.reused++;
        assert.equal(sideOf(bound), side, `${label}: the kept screen is used from the same side`);
      }
    }
    total.kept++;
  }
  parentPort.postMessage(total);
} else {
  const { makeLineFor, shotReturn } = await import('../frontend/src/features/playbook/offenseAI.ts');
  const { possessionReport } = await import('../frontend/src/features/playbook/possessionReport.ts');
  const { captureSimulationSession, restoreSimulationSession } = await import('../frontend/src/features/playbook/simulationSession.ts');
  const { validateReadCoachSessionRecord } = await import('../frontend/src/features/playbook/documentValidation.ts');
  const { createPlaybookSimulationHost } = await import('../frontend/src/features/playbook/playbookSimulationHost.ts');
  const { parseSimulationCommand, parseSimulationResponse } = await import('../frontend/src/features/playbook/playbookSimulationProtocol.ts');
  const kick = play('Drive and kick');

  const totals = (offense, defense, extra) => new Promise((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: { offense, defense, extra } }).once('message', resolve).once('error', reject));
  const everyPlay = Promise.all([totals('elite', 'elite'), totals('elite', 'standard'), totals('elite', 'elite', { aiVersion: 2 })]);

  assert.deepEqual([PLAYBOOK_DEFAULT_SETTINGS.aiVersion, PLAYBOOK_DEFAULT_SETTINGS.steals], [4, true]);
  assert.equal('aiVersion' in DEFAULT_SIMULATION_SETTINGS, false, 'the earlier AI keeps one make line');

  // Threes score differently at every AI level, so the version always stays on
  // the record, and an open average three is worth taking while a forced one isn't.
  const plain = createSimulationRun(kick, settingsFor('standard', 'standard'), undefined, { seed: 1 });
  assert.deepEqual([plain.settings.aiVersion, plain.settings.steals], [3, undefined]);
  setSimulationRunSettings(plain, settingsFor('elite', 'elite'));
  assert.equal(plain.settings.aiVersion, 3);
  assert.deepEqual([makeLineFor(3, 3), makeLineFor(3, 2), makeLineFor(2, 3), makeLineFor(undefined, 3), makeLineFor(4, 3)], [48, 68, 68, 68, 48]);
  assert.ok(shotReturn(53, 3, 48) > shotReturn(68, 2, 48), 'an open three beats a coin-flip two');
  assert.ok(shotReturn(34, 3, 48) < shotReturn(60, 2, 48), 'a forced three does not');
  assert.ok(shotReturn(53, 3, 48) > shotReturn(53, 3), 'the older single line never let it go in');

  // The report names the line that shot was judged by.
  const base = finish(createSimulationRun(kick, settingsFor('elite', 'standard'), undefined, { seed: 7 }));
  const threeRelease = { ...base.shotRelease, quality: 50, shooter: { ...base.shotRelease.shooter, skill: 'threePoint' } };
  assert.equal(possessionReport({ ...base, makeLine: 48, shotResult: 'made', shotRelease: threeRelease }).takeaway, 'Cleared the 48% line for threes by 2');
  assert.equal(possessionReport({ ...base, makeLine: undefined, shotResult: 'missed', shotRelease: { ...base.shotRelease, quality: 60 } }).takeaway, '8 short of the 68% make line');

  // Auto leaves a defense that was just scored on, unless nothing else is left.
  const lineup = { players: kick.players, hoop: { x: 50, y: 12 } }, rolls = [0, 0.2, 0.4, 0.6, 0.8, 0.99];
  for (const roll of rolls) {
    const first = chooseDefenseScheme('auto', 5, 5, () => roll, lineup), second = chooseDefenseScheme('auto', 5, 5, () => roll, { ...lineup, avoid: [first.scheme] });
    assert.equal(first.notice, null);
    assert.notEqual(second.scheme, first.scheme);
    assert.match(second.notice, /changed defenses/);
  }
  assert.equal(chooseDefenseScheme('auto', 5, 5, () => 0, { ...lineup, avoid: [...DEFENSE_SCHEME_ORDER] }).notice, null);
  assert.deepEqual([chooseDefenseScheme('zone-2-3', 5, 5, () => 0, { ...lineup, avoid: ['zone-2-3'] }).scheme], ['zone-2-3'], 'a defense you picked stays');
  const avoiding = settingsFor('elite', 'elite', { defenseScheme: 'auto', avoidSchemes: ['man-to-man', 'pack-line'] });
  const adjusted = createSimulationRun(kick, avoiding, undefined, { recordSession: true, seed: 3 });
  assert.ok(!avoiding.avoidSchemes.includes(adjusted.activeDefenseScheme));
  assert.equal(createSimulationRun(kick, { ...avoiding, defenseScheme: 'man-to-man' }, undefined, { seed: 3 }).settings.avoidSchemes, undefined);
  assert.equal(createSimulationRun(kick, { ...avoiding, defenseAI: 'standard' }, undefined, { seed: 3 }).settings.avoidSchemes, undefined);
  const adjustedEnd = finish(adjusted), session = JSON.parse(JSON.stringify(captureSimulationSession(adjusted)));
  validateReadCoachSessionRecord(session);
  assert.deepEqual(session.initialSettings.avoidSchemes, avoiding.avoidSchemes);
  assert.deepEqual(getAuthoritativeSimulationFrame(restoreSimulationSession(session)), adjustedEnd, 'the adjusted possession replays exactly');
  for (const avoidSchemes of ['zone-2-3', ['auto'], ['zone-2-3', 'zone-2-3'], [3]]) {
    assert.throws(() => createSimulationRun(kick, { ...avoiding, avoidSchemes }), /avoidSchemes/);
    assert.throws(() => validateReadCoachSessionRecord({ ...session, initialSettings: { ...session.initialSettings, avoidSchemes } }), /settings/);
  }

  // Keeping a possession goes through the worker, once it's over and unedited.
  const open = (edit) => {
    const host = createPlaybookSimulationHost();
    let request = 0, revision = 0;
    const send = (command) => {
      const message = { sessionId: 'keep', requestId: ++request, revision: command.type === 'frame' ? revision : ++revision, ...command };
      parseSimulationCommand(structuredClone(message));
      return parseSimulationResponse(structuredClone(host(message)));
    };
    send({ type: 'start', drawing: kick, settings: PLAYBOOK_DEFAULT_SETTINGS, seed: 8 });
    for (let step = 0; step < 10; step++) send({ type: 'frame', deltaMs: 50 });
    const early = send({ type: 'draw-possession' });
    if (edit) {
      const moved = structuredClone(kick), player = moved.players.find((item) => item.id === 3);
      player.y += 3;
      assert.equal(send({ type: 'edit', drawing: moved, relocation: { type: 'player', id: 3, point: { x: player.x, y: player.y } } }).type, 'state');
    }
    let view = send({ type: 'playback', playing: true }).view;
    for (let step = 0; view.playing; step++) { assert.ok(step < 1000); view = send({ type: 'frame', deltaMs: 50 }).view; }
    return { early, view, drawing: send({ type: 'draw-possession' }), again: send({ type: 'draw-possession' }) };
  };
  const kept = open(false);
  assert.match(kept.early.message, /Finish the possession/);
  assert.equal(kept.drawing.type, 'possession-drawing');
  assert.ok(kept.drawing.arrows.length > 0 && kept.drawing.arrows.length <= 30);
  assert.deepEqual(kept.again.arrows, kept.drawing.arrows);
  assert.match(open(true).drawing.message, /edited/);

  const { executeAuditCase, generateAuditCase } = await import('./lib/simulation-adversarial.mjs');
  for (let index = 0; index < 14; index++) {
    const test = generateAuditCase(930000 + index, { index, commands: 40 }), level = index % 2 ? 'elite' : 'pro';
    const upgrade = (settings) => Object.assign(settings, { offenseMode: 'adaptive', offenseAI: level, defenseAI: 'elite', aiVersion: 3, steals: true });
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

  const [elite, againstStandard, older] = await everyPlay;
  const each = (total, key) => total[key] / total.possessions;
  const line = `points ${each(elite, 'points').toFixed(2)} against Elite and ${each(againstStandard, 'points').toFixed(2)} against Standard, ${elite.threes} threes (${older.threes} before), ${elite.screens} called screens, ${elite.kept + againstStandard.kept} possessions drawn`;
  assert.ok(elite.threes > older.threes * 2, `threes are back in the offense (${line})`);
  assert.ok(elite.forced <= 4, `hopeless ones aren't (${elite.forced} forced, ${line})`);
  assert.ok(elite.screens >= 8 && elite.screen, `the offense calls its own screens (${line})`);
  const sides = [...elite.sides, ...againstStandard.sides];
  assert.ok(sides.includes(1) && sides.includes(-1) && elite.againstNumber + againstStandard.againstNumber > 0, 'both sides of a screen were drawn');
  assert.ok(elite.reused + againstStandard.reused >= 8, `kept screens were run again (${elite.reused + againstStandard.reused})`);
  assert.ok(each(againstStandard, 'points') > each(elite, 'points') + 0.3, `Elite defense still matters (${line})`);
  assert.ok(each(elite, 'steals') < 0.12, line);
  console.log(`Third-generation Playbook AI checks passed · ${line}`);
}
