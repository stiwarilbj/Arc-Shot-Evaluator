import { routeVisible, normalizeArrowVisibility, ARROW_VISIBILITY_OPTIONS } from '../frontend/src/features/playbook/arrowVisibility.ts';
import assert from 'node:assert/strict';
import { advanceReplay, matchesReplay, replayFrame } from '../frontend/src/features/playbook/counterLabReplay.ts';
import { analyzeCounterLab, runCounterLabTrial, validateCounterLabInput, diagnoseOpenings, repairEvidence, verifiedRecovery } from '../frontend/src/features/playbook/counterLabEngine.ts';
import { COUNTER_LAB_DEFAULT_PROFILES, createCounterLabRepairs, eligibleCounterLabSchemes } from '../frontend/src/features/playbook/counterLabTypes.ts';
import { bindAuthoredActions, createSimulationRun, prepareSimulationRun, authoredCourtRoutes, advanceSimulationRun, getSimulationFrame, observeCounterLabRun } from '../frontend/src/features/playbook/simulation.ts';
import { DEFAULT_SIMULATION_SETTINGS } from '../frontend/src/features/playbook/types.ts';
import { STARTER_PLAYS } from '../frontend/src/features/playbook/data.ts';
import { counterLabTrialKey, createCompletedTrialCache } from '../frontend/src/features/playbook/counterLabTrialCache.ts';
import { decodeReplayForPlayback } from '../frontend/src/features/playbook/counterLabReplayValidation.ts';
import { packReplay, unpackReplay } from '../frontend/src/features/playbook/counterLabReplayArchive.ts';

// Keep a genuine switch/opening-loss fixture with room for the screen user.
// The former crowded setup cannot create that opening; test it separately.
const switchSlipFixture = {
  id: 'switch-slip-fixture',
  version: 1,
  name: 'Switch slip fixture',
  defenders_visible: false,
  players: [
    { id: 1, x: 51.80839931126684, y: 57.520748605020344 },
    { id: 2, x: 46.11721276305616, y: 59.95294767897576 },
    { id: 3, x: 20, y: 35 },
    { id: 4, x: 15.666752534452826, y: 55.878381822258234 },
    { id: 5, x: 72.6544732763432, y: 53.517179004848 },
  ],
  defenders: [],
  ball: { x: 51.80839931126684, y: 57.520748605020344 },
  arrows: [{
    id: 'screen-one', kind: 'screen', sequence: 1, path: 'straight', timing: 3.6,
    start: { x: 46.11721276305616, y: 59.95294767897576 },
    end: { x: 52.11684093112126, y: 50.20973610528745 },
    screener_id: 2, handler_id: 1,
  }],
};
const switchProfile = COUNTER_LAB_DEFAULT_PROFILES.find((profile) => profile.id === 'switch');
assert.ok(switchProfile, 'the default test set includes a switch defense');

const original = structuredClone(switchSlipFixture);
const slip = createCounterLabRepairs(switchSlipFixture).find((repair) => repair.id === 'slip-screen-one');
assert.ok(slip, 'screen actions create a bounded slip-screen repair candidate');
assert.equal(slip.play.arrows[0].kind, 'slip-screen');
assert.equal(switchSlipFixture.arrows[0].kind, 'screen', 'candidate creation preserves the original play');

const defaultRun = createSimulationRun(switchSlipFixture, { ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', defenseStrategy: 'switch' });
const scriptedRun = createSimulationRun(switchSlipFixture, { ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', defenseStrategy: 'switch', offenseMode: 'scripted' });
assert.ok(defaultRun.actions.some((action) => action.automatic), 'existing Playbook simulation keeps its adaptive behavior by default');
assert.equal(scriptedRun.actions.some((action) => action.automatic), false, 'scripted runs suppress automatic and off-ball actions');

// Reused authored bindings preserve per-defense initialization and run isolation.
for (const play of [...STARTER_PLAYS,
  { ...switchSlipFixture, name: 'Partial roster without actions', players: switchSlipFixture.players.slice(0, 2), arrows: [] },
  { ...switchSlipFixture, name: 'Legacy participant binding', arrows: [{ id: 'legacy-pass', kind: 'pass', start: { ...switchSlipFixture.players[0] }, end: { ...switchSlipFixture.players[1] } }] },
]) {
  const createPreparedRun = prepareSimulationRun(play);
  const bindings = bindAuthoredActions(play);
  for (const profile of [...COUNTER_LAB_DEFAULT_PROFILES, { scheme: 'zone-2-3', strategy: 'help' }]) for (const offenseMode of ['scripted', 'adaptive']) {
    const settings = { ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: profile.scheme, defenseStrategy: profile.strategy, offenseMode };
    const prepared = createPreparedRun(settings);
    const fresh = createSimulationRun(play, settings);
    if (offenseMode === 'scripted') assert.deepEqual(bindings, fresh.actions, `${play.name}: inspection uses the same participants, sequence, geometry, and duration as execution`);
    assert.deepEqual(prepared, fresh, `${play.name}: prepared initialization matches fresh bindings for ${profile.scheme}/${profile.strategy}/${offenseMode}`);
    for (let step = 0; step < 3; step++) {
      assert.deepEqual(advanceSimulationRun(prepared, 1000 / 30), advanceSimulationRun(fresh, 1000 / 30), 'prepared execution preserves frames and automatic actions');
    }
  }
}
const inspected = bindAuthoredActions(switchSlipFixture);
const inspectedSnapshot = structuredClone(inspected);
inspected[0].arrow.end.x += 1;
inspected[0].plannedStart.y += 1;
inspected[0].partnerStart.x += 1;
assert.deepEqual(switchSlipFixture, original, 'inspection owns its geometry and leaves the draft unchanged');
assert.deepEqual(bindAuthoredActions(switchSlipFixture), inspectedSnapshot, 'mutating inspection results cannot affect later bindings');
const templateSource = structuredClone(switchSlipFixture);
templateSource.players[0].ratings = { threePoint: 4, midrange: 3, finishing: 5 };
const templateSnapshot = structuredClone(templateSource);
const createPreparedRun = prepareSimulationRun(templateSource);
const preparedSettings = { ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', defenseStrategy: 'switch', offenseMode: 'scripted' };
const firstPreparedRun = createPreparedRun(preparedSettings);
const secondPreparedRun = createPreparedRun(preparedSettings);
assert.equal(firstPreparedRun.actions[0].arrow, firstPreparedRun.source.arrows[0], 'bound arrows retain their own run source identity');
const secondPreparedSnapshot = structuredClone(secondPreparedRun);
advanceSimulationRun(firstPreparedRun, 1000 / 30);
firstPreparedRun.actions[0].arrow.end.x += 1;
firstPreparedRun.actions[0].plannedStart.y += 1;
firstPreparedRun.actions[0].startTime += 100;
firstPreparedRun.actions[0].execution.paths.clear();
firstPreparedRun.players[0].ratings.finishing = 1;
firstPreparedRun.source.ball.x += 1;
assert.deepEqual(secondPreparedRun, secondPreparedSnapshot, 'execution, delays, nested geometry, ratings, and source edits do not leak into sibling trials');
assert.deepEqual(templateSource, templateSnapshot, 'executing a prepared run leaves the imported draft unchanged');
templateSource.players[0].x += 1;
templateSource.arrows[0].timing = .5;
templateSource.ball.y += 1;
assert.deepEqual(createPreparedRun(preparedSettings), createSimulationRun(templateSnapshot, preparedSettings), 'later runs retain the captured template after caller edits and prior execution');
assert.deepEqual(prepareSimulationRun(templateSource)(preparedSettings), createSimulationRun(templateSource, preparedSettings), 'a newly prepared edited play binds its own current content');

// Recording snapshots contain only replay fields and own their mutable data.
const recordingRun = createSimulationRun({ ...switchSlipFixture,
  players: switchSlipFixture.players.map((player) => ({ ...player, ratings: { threePoint: 4, midrange: 3, finishing: 5 }, badges: ['slasher'] })),
}, { ...DEFAULT_SIMULATION_SETTINGS, defenseScheme: 'man-to-man', offenseMode: 'scripted' });
advanceSimulationRun(recordingRun, 1000 / 30);
const recording = observeCounterLabRun(recordingRun);
const expectedRecording = structuredClone({
  players: recordingRun.frame.players.map(({ id, x, y }) => ({ id, x, y })),
  defenders: recordingRun.frame.defenders.map(({ id, x, y }) => ({ id, x, y })),
  ball: recordingRun.frame.ball, shotPhase: recordingRun.frame.shotPhase, execution: recordingRun.frame.execution,
});
assert.deepEqual(recording.frame, expectedRecording, 'recording fields exactly match the original frame projection');
assert.deepEqual(Object.keys(recording.frame).sort(), ['ball', 'defenders', 'execution', 'players', 'shotPhase'], 'recordings omit unused routes, attributes, quality scores, and display fields');
assert.ok(recording.frame.execution.length > 0, 'isolation regression exercises an executing action');
const preservedRecording = structuredClone(recording);
recordingRun.frame.players[0].x += 1;
recordingRun.frame.defenders[0].y += 1;
recordingRun.frame.ball.x += 1;
recordingRun.frame.execution[0].progress += .1;
assert.deepEqual(recording, preservedRecording, 'live frame mutations cannot change a recorded sample');
const preservedLiveFrame = structuredClone(recordingRun.frame);
recording.frame.players[0].y += 1;
recording.frame.defenders[0].x += 1;
recording.frame.ball.y += 1;
recording.frame.execution[0].notice = 'recording-only edit';
assert.deepEqual(recordingRun.frame, preservedLiveFrame, 'recording mutations cannot affect simulation or Playbook display frames');
recordingRun.frame.ball = null;
recordingRun.frame.execution = undefined;
const emptyRecording = observeCounterLabRun(recordingRun);
assert.equal(emptyRecording.frame.ball, null, 'null balls remain null in recording snapshots');
assert.equal(emptyRecording.frame.execution, undefined, 'missing execution diagnostics remain optional');

const crowdedSwitchFixture = structuredClone(switchSlipFixture);
crowdedSwitchFixture.players[2] = { id: 3, x: 52.65480529051274, y: 53.28355757519603 };
crowdedSwitchFixture.arrows[0].end.x = 57.11684093112126;
crowdedSwitchFixture.arrows[0].end.y = 47.20973610528745;
crowdedSwitchFixture.arrows[0].timing = 3.591288176830858;
const crowdedSwitchRun = runCounterLabTrial(crowdedSwitchFixture, switchProfile, 'adaptive');
assert.equal(crowdedSwitchRun.createdAdvantage, false, 'the crowded screen cannot manufacture an eligible opening');
assert.equal(crowdedSwitchRun.firstLostOpeningMs, null, 'an advantage that never existed cannot be lost');
assert.equal(crowdedSwitchRun.firstBreakdown?.kind, 'obstructed-action', 'the blocked screen remains diagnosed rather than hidden');
assert.equal(crowdedSwitchRun.actionDiagnostics[0].phase, 'obstructed');

const brokenRun = runCounterLabTrial(switchSlipFixture, switchProfile, 'adaptive');
const repeatedRun = runCounterLabTrial(switchSlipFixture, switchProfile, 'adaptive');
assert.deepEqual(repeatedRun, brokenRun, 'explicit Counter Lab matchups produce deterministic replays');
assert.deepEqual(switchSlipFixture, original, 'trial runs preserve the original fixture');
assert.ok(brokenRun.firstLostOpeningMs != null, 'the fixture records a sustained loss during a switch');
assert.ok(brokenRun.firstLostOpeningMs < brokenRun.releasedAtMs, 'the switch breakdown occurs before shot release');
assert.equal(typeof brokenRun.adaptiveAttempts, 'number', 'adaptive attempts are recorded independently of the outcome');
assert.ok(brokenRun.recoveredAtMs == null || brokenRun.recoveredAtMs > brokenRun.firstLostOpeningMs, 'recovery requires evidence after the breakdown');
assert.ok(brokenRun.trace.some((frame) => frame.activeRoutes.length), 'replay frames retain the currently executed route');
assert.ok(brokenRun.trace.slice(1,-1).every((frame,index)=>Math.abs(frame.elapsedMs-brokenRun.trace[index].elapsedMs-1000/30)<.01), 'replay captures positions at 30Hz separately from diagnostic sampling');
assert.ok(brokenRun.actionDiagnostics.every(action=>'recipientId' in action && 'partnerId' in action), 'execution diagnostics retain the actual participants');

const slipRun = runCounterLabTrial(slip.play, switchProfile, 'adaptive');
assert.equal(slipRun.firstLostOpeningMs, null, 'the slip repair removes the sustained breakdown in the switch fixture');
assert.ok(slipRun.trace.some((frame) => frame.activeRoutes.some((route) => route.kind === 'slip-screen')), 'the repair executes as a slip in playback');

const spainPickAndRoll = STARTER_PLAYS.find((play) => play.name === 'Spain pick and roll');
assert.ok(spainPickAndRoll, 'the adaptive transfer regression uses a shipped starter play');
const spainSlipRepair = createCounterLabRepairs(spainPickAndRoll).find((repair) => repair.id.startsWith('slip-'));
assert.ok(spainSlipRepair, 'the Spain pick-and-roll starter offers a slip variant');
const spainAdaptiveSlip = runCounterLabTrial(spainSlipRepair.play, switchProfile, 'adaptive');
assert.ok(spainAdaptiveSlip.trace.at(-1).elapsedMs < 20_000, 'an uncaught adaptive transfer ends inside the simulator retry bound');

const analysis = await analyzeCounterLab(switchSlipFixture, COUNTER_LAB_DEFAULT_PROFILES, ['scripted', 'adaptive'], () => {});
const verifiedSlip = analysis.repairs.find((repair) => repair.id === 'slip-screen-one');
assert.ok(verifiedSlip, 'the engine offers the repair only after a comparison confirms an improvement');
assert.ok(verifiedSlip.resolvedBreakdowns > 0, 'the verified repair clears at least one recorded breakdown');
assert.equal(analysis.results.find((result) => result.key === 'switch:adaptive')?.firstLostOpeningMs, brokenRun.firstLostOpeningMs);
assert.ok(analysis.detailArchives.has(`slip-screen-one:switch:adaptive`), 'selected repair details are retained for lazy replay');
assert.equal(switchSlipFixture.arrows[0].kind, 'screen', 'analysis never mutates the authored play');
// Every selectable baseline/repair keeps exact samples and diagnostics after
// the analysis has released its raw trial results, including cache hits.
const expectedArchiveKeys = [];
for (const variant of [{ id: 'original', play: switchSlipFixture, results: analysis.results }, ...analysis.repairs]) {
  for (const result of variant.results) {
    const key = `${variant.id}:${result.key}`;
    expectedArchiveKeys.push(key);
    const expected = runCounterLabTrial(variant.play, result.profile, result.mode);
    const { trace, ...summary } = expected;
    assert.deepEqual(result, summary, 'packing leaves repair evidence and diagnostics unchanged');
    assert.deepEqual(decodeReplayForPlayback(analysis.detailArchives.get(key)), trace, 'all selectable comparisons retain every exact replay sample');
  }
}
assert.deepEqual([...analysis.detailArchives.keys()].sort(), expectedArchiveKeys.sort(), 'only baseline and qualifying repair archives are retained');


const blockedPassPlay = {
  ...structuredClone(switchSlipFixture),
  id: 'blocked-pass-fixture',
  name: 'Blocked authored pass',
  players: [{ id: 1, x: 50, y: 80 }, { id: 2, x: 50, y: 55 }],
  defenders: [{ id: 1, x: 50, y: 55 }, { id: 2, x: 35, y: 65 }],
  defenders_visible: true,
  ball: { x: 50, y: 80 },
  arrows: [{ id: 'pass-one', kind: 'pass', sequence: 1, path: 'straight', timing: 1, start: { x: 50, y: 80 }, end: { x: 50, y: 55 } }],
};
const holdProfile = { id: 'hold', label: 'Hold positions', strategy: 'off', scheme: 'man-to-man' };
const blockedRun = runCounterLabTrial(blockedPassPlay, holdProfile, 'scripted');
assert.equal(blockedRun.firstUnsafePass?.sequence, 1, 'an unsafe authored pass uses its own action sequence');
assert.equal(blockedRun.firstUnsafePass?.unsafeAtMs, 0, 'the warning records the actual unsafe window');
assert.equal(blockedRun.firstBlockedPass, null, 'a contested but delivered pass is not called a failure');
assert.equal(blockedRun.passDiagnostics[0].status, 'delivered');

const noAdvantagePlay = {
  ...structuredClone(switchSlipFixture),
  id: 'no-advantage-fixture',
  name: 'No clear advantage',
  players: [{ id: 1, x: 50, y: 45, ratings: { threePoint: 1, midrange: 1, finishing: 1 } }],
  defenders: [{ id: 1, x: 50, y: 44.6 }],
  defenders_visible: true,
  ball: { x: 50, y: 45 },
  arrows: [],
};
const noAdvantage = runCounterLabTrial(noAdvantagePlay, holdProfile, 'scripted');
assert.equal(noAdvantage.createdAdvantage, false, 'a covered low-skill shot is not mislabeled as an advantage');

// Completed trials own cached snapshots, obey both limits, and retry failures.
const completedCache = createCompletedTrialCache(16 * 1024 * 1024, 2);
let computations = 0;
const cachedTrial = (key) => completedCache(key, () => { computations++; return structuredClone(noAdvantage); });
const firstCached = cachedTrial('a'), expectedCached = structuredClone(firstCached);
firstCached.trace[0].players[0].x = -99;
firstCached.profile.label = 'caller edit';
const secondCached = cachedTrial('a');
assert.deepEqual(secondCached, expectedCached, 'the initial caller cannot mutate the retained cache');
secondCached.trace[0].players[0].x = -88;
assert.deepEqual(cachedTrial('a'), expectedCached, 'cache hits also receive independent replay data');
assert.equal(computations, 1);
cachedTrial('b'); cachedTrial('a'); cachedTrial('c'); cachedTrial('b');
assert.equal(computations, 4, 'entry eviction retains the most recently used trial');
for (const error of [new Error('failed simulation'), new DOMException('cancelled', 'AbortError')]) {
  assert.throws(() => completedCache('failed', () => { throw error; }), (actual) => actual === error);
}
cachedTrial('failed');
assert.equal(computations, 5, 'errors and cancelled runs never become cache hits');
cachedTrial(undefined); cachedTrial(undefined);
assert.equal(computations, 7, 'unsupported keys bypass reuse');
const byteCache = createCompletedTrialCache(2400, 24);
let byteComputations = 0;
const byteTrial = (key, length = 200) => byteCache(key, () => { byteComputations++; return { trace: [], outcome: 'x'.repeat(length) }; });
byteTrial('a'); byteTrial('a');
assert.equal(byteComputations, 1);
byteTrial('b'); byteTrial('a');
assert.equal(byteComputations, 3, 'the byte budget evicts entries before the entry limit');
byteTrial('large', 2000); byteTrial('large', 2000);
assert.equal(byteComputations, 5, 'oversized results are usable but are not retained');
byteTrial('a');
assert.equal(byteComputations, 5, 'an oversized trial does not evict a fitting completed trial');

const packedCache = createCompletedTrialCache(16 * 1024 * 1024, 1);
let packedComputations = 0;
const computePacked = async () => { packedComputations++; return structuredClone(noAdvantage); };
const packedFirst = await packedCache.packedAsync('packed', computePacked);
assert.equal('trace' in packedFirst, false, 'packed analysis results never retain raw replay arrays');
const packedSecond = await packedCache.packedAsync('packed', computePacked);
assert.equal(packedComputations, 1);
assert.equal(packedFirst.replay, packedSecond.replay, 'analysis and cache share the same packed archive without repacking or decoding');
packedFirst.summary.profile.label = 'caller edit';
assert.deepEqual(packedSecond.summary.profile, noAdvantage.profile, 'cached summaries remain isolated');
assert.deepEqual(unpackReplay(packedSecond.replay), noAdvantage.trace);
await packedCache.packedAsync('evict', computePacked);
assert.deepEqual(unpackReplay(packedFirst.replay), noAdvantage.trace, 'analysis-owned archives survive trial cache eviction');
await assert.rejects(packedCache.packedAsync('failed', async () => { throw new Error('failed'); }), /failed/);
await packedCache.packedAsync('failed', computePacked);
assert.equal(packedComputations, 3, 'failed packed trials are retried');

const baseKey = counterLabTrialKey(noAdvantagePlay, holdProfile, 'scripted', DEFAULT_SIMULATION_SETTINGS);
assert.equal(baseKey, counterLabTrialKey(structuredClone(noAdvantagePlay), { ...holdProfile }, 'scripted', { ...DEFAULT_SIMULATION_SETTINGS }));
assert.equal(counterLabTrialKey({ a: 1, b: 2 }), counterLabTrialKey({ b: 2, a: 1 }), 'property order does not change trial identity');
for (const value of [undefined, null, NaN, Infinity, -Infinity, -0, 0, 'NaN', ['number', 'NaN']]) {
  for (const other of [undefined, null, NaN, Infinity, -Infinity, -0, 0, 'NaN']) if (!Object.is(value, other)) assert.notEqual(counterLabTrialKey(value), counterLabTrialKey(other));
}
const cyclicKey = {}; cyclicKey.self = cyclicKey;
assert.equal(counterLabTrialKey(cyclicKey), undefined);
assert.equal(counterLabTrialKey('x'.repeat(70_000)), undefined);
for (const change of [
  (play) => { play.players[0].x += 1; },
  (play) => { play.players[0].ratings.threePoint = 5; },
  (play) => { play.players[0].badges = ['slasher']; },
  (play) => { play.defenders[0].x += 1; },
  (play) => { play.defenders[0].badges = ['lockdown']; },
  (play) => { play.ball.x += 1; },
  (play) => { play.arrows = [{ id: 'new', kind: 'movement', start: { x: 50, y: 45 }, end: { x: 40, y: 40 }, sequence: 1, timing: 1 }]; },
]) {
  const changed = structuredClone(noAdvantagePlay); change(changed);
  assert.notEqual(baseKey, counterLabTrialKey(changed, holdProfile, 'scripted', DEFAULT_SIMULATION_SETTINGS), 'changed simulation inputs cannot hit the old trial');
}
assert.notEqual(baseKey, counterLabTrialKey(noAdvantagePlay, { ...holdProfile, strategy: 'help' }, 'scripted', DEFAULT_SIMULATION_SETTINGS));
assert.notEqual(baseKey, counterLabTrialKey(noAdvantagePlay, { ...holdProfile, scheme: 'zone-2-3' }, 'scripted', DEFAULT_SIMULATION_SETTINGS));
assert.notEqual(baseKey, counterLabTrialKey(noAdvantagePlay, holdProfile, 'adaptive', DEFAULT_SIMULATION_SETTINGS));
assert.notEqual(baseKey, counterLabTrialKey(noAdvantagePlay, holdProfile, 'scripted', { ...DEFAULT_SIMULATION_SETTINGS, offBallIntensity: 25 }));
assert.throws(() => runCounterLabTrial(noAdvantagePlay, holdProfile, 'scripted', () => true), (error) => error.name === 'AbortError', 'warm cache hits still honor cancellation');
const trialProbe = { ...structuredClone(noAdvantagePlay), id: 'completed-cache-probe' };
let trialPolls = 0;
const probeTrial = () => { trialPolls = 0; return runCounterLabTrial(trialProbe, holdProfile, 'scripted', () => { trialPolls++; return false; }); };
const freshProbe = probeTrial();
assert.ok(trialPolls > 1, 'a new input actually executes the simulation');
assert.deepEqual(probeTrial(), freshProbe);
assert.equal(trialPolls, 1, 'a completed identical trial bypasses simulation execution');
trialProbe.players[0].x += 1;
probeTrial();
assert.ok(trialPolls > 1, 'editing a player forces fresh execution');
const previousIntensity = DEFAULT_SIMULATION_SETTINGS.offBallIntensity;
try {
  DEFAULT_SIMULATION_SETTINGS.offBallIntensity = 25;
  probeTrial();
  assert.ok(trialPolls > 1, 'effective default settings are part of the cache identity');
} finally { DEFAULT_SIMULATION_SETTINGS.offBallIntensity = previousIntensity; }
trialProbe.id = 'cancelled-cache-probe'; trialPolls = 0;
assert.throws(() => runCounterLabTrial(trialProbe, holdProfile, 'scripted', () => ++trialPolls === 3), (error) => error.name === 'AbortError');
probeTrial();
assert.ok(trialPolls > 1, 'cancelled partial execution must be simulated again');
probeTrial();
assert.equal(trialPolls, 1, 'the successful retry becomes reusable');

const requestPlay = structuredClone(noAdvantagePlay);
const requestProfiles = [structuredClone(holdProfile)];
const requestModes = ['scripted', 'adaptive'];
const expectedSnapshot = await analyzeCounterLab(requestPlay, requestProfiles, requestModes, () => {});
const isolatedSnapshot = await analyzeCounterLab(requestPlay, requestProfiles, requestModes, () => {
  requestPlay.players[0].x = NaN;
  requestPlay.arrows.push({ id: 'invalid', kind: 'unknown' });
  requestProfiles[0].id = 'changed';
  requestModes.splice(0, requestModes.length, 'invalid');
});
assert.deepEqual(isolatedSnapshot, expectedSnapshot, 'validated analysis owns the play and selection across asynchronous caller edits');
for (const invalidPlay of [
  { ...noAdvantagePlay, players: [] },
  { ...noAdvantagePlay, players: [{ id: 1, x: NaN, y: 10 }] },
  { ...noAdvantagePlay, players: [noAdvantagePlay.players[0], noAdvantagePlay.players[0]] },
  { ...noAdvantagePlay, arrows: [{ id: 'bad', kind: 'pass', start: { x: 10, y: 10 }, end: { x: 20, y: 20 }, recipient_id: 999 }] },
]) {
  assert.throws(() => runCounterLabTrial(invalidPlay, holdProfile, 'scripted'), Error, 'public trials retain validation');
  await assert.rejects(analyzeCounterLab(invalidPlay, [holdProfile], ['scripted'], () => assert.fail('invalid requests must not publish progress')), Error);
}
await assert.rejects(analyzeCounterLab(noAdvantagePlay, [holdProfile], ['invalid'], () => {}), /Choose at least one defense/);
await assert.rejects(analyzeCounterLab(noAdvantagePlay, [], ['scripted'], () => {}), /Choose at least one defense/);

assert.deepEqual(eligibleCounterLabSchemes(2, 2), [], 'small lineups do not offer ineligible zone schemes');
assert.ok(!eligibleCounterLabSchemes(5, 1).some((profile) => profile.id === 'triangle-and-two'), 'Triangle-and-two requires two offensive players');
const shortRosterRun = runCounterLabTrial({ ...noAdvantagePlay, players: noAdvantagePlay.players.concat([{ id: 2, x: 25, y: 55 }]), defenders: [{ id: 1, x: 50, y: 44.6 }, { id: 2, x: 25, y: 54.6 }] }, holdProfile, 'scripted');
assert.equal(shortRosterRun.trace[0].defenders.length, 2, 'partial rosters run without inventing extra defenders');

let cancelRequested = false;
await assert.rejects(
  analyzeCounterLab(switchSlipFixture, [switchProfile], ['scripted', 'adaptive'], ({ completed }) => {
    if (completed === 1) cancelRequested = true;
  }, () => cancelRequested),
  (error) => error instanceof DOMException && error.name === 'AbortError',
  'cancellation stops a comparison after its current simulation',
);

// Cancellation must arrive from a macrotask while the first trial is still
// running, rather than relying on a progress callback after it has finished.
const chunkPlay = { ...structuredClone(switchSlipFixture), id: 'chunk-cancel-probe' };
let chunkCancelled = false, chunkProgress = 0, chunkPolls = 0;
const cancelTimer = setTimeout(() => { chunkCancelled = true; }, 0);
try {
  await assert.rejects(analyzeCounterLab(chunkPlay, [switchProfile], ['scripted'], () => { chunkProgress++; },
    () => { chunkPolls++; return chunkCancelled; }), (error) => error.name === 'AbortError');
} finally { clearTimeout(cancelTimer); }
assert.equal(chunkProgress, 0, 'an event-loop cancellation interrupts the first trial before completion');
assert.ok(chunkPolls > 2 && chunkPolls < 20, 'cancellation is observed at the first bounded chunk');

// Separate cold cache identities ensure this compares actual chunked execution
// with synchronous execution, not two reads of an already cached result.
for (const mode of ['scripted', 'adaptive']) {
  const play = { ...structuredClone(switchSlipFixture), id: `chunk-parity-${mode}` };
  const analysis = await analyzeCounterLab(play, [switchProfile], [mode], () => {});
  const expected = runCounterLabTrial({ ...play, id: `${play.id}-sync` }, switchProfile, mode);
  const { trace, ...summary } = expected;
  assert.deepEqual(analysis.results[0], summary, 'chunking preserves exact diagnostics and outcomes');
  assert.deepEqual(unpackReplay(analysis.detailArchives.get(`original:${expected.key}`)), trace, 'chunking preserves every full-precision replay sample');
}
let retainedBaseline;
let stopRepairs = false;
await assert.rejects(analyzeCounterLab({ ...structuredClone(switchSlipFixture), id: 'chunk-retain-baseline' }, [switchProfile], ['scripted'], () => {},
  () => stopRepairs, (results, traces) => {
    retainedBaseline = structuredClone({ results, traces });
    setTimeout(() => { stopRepairs = true; }, 0);
  }), (error) => error.name === 'AbortError');
assert.equal(retainedBaseline.results.length, 1, 'completed baseline remains available when repairs are cancelled');
assert.ok(unpackReplay(retainedBaseline.traces.get('original:switch:scripted')).length > 1);
const asyncCache = createCompletedTrialCache();
let asyncComputations = 0;
await assert.rejects(asyncCache.async('cancelled', async () => { throw new DOMException('cancelled', 'AbortError'); }), (error) => error.name === 'AbortError');
await asyncCache.async('cancelled', async () => { asyncComputations++; return brokenRun; });
await asyncCache.async('cancelled', async () => { asyncComputations++; return brokenRun; });
assert.equal(asyncComputations, 1, 'cancelled async trials are retried, completed async trials are cached');

const forcedShot = runCounterLabTrial(STARTER_PLAYS.find((play) => play.name === 'Flex'), COUNTER_LAB_DEFAULT_PROFILES.find((profile) => profile.id === 'help'), 'adaptive');
assert.ok(forcedShot.adaptiveAttempts > 0, 'the forced-shot regression actually attempts adaptive reads');
assert.ok(forcedShot.score < 55);
assert.equal(forcedShot.recoveredAtMs, null);
assert.doesNotMatch(forcedShot.outcome, /^Recovered/, 'low-quality improvisation is not claimed as recovery');
const makeFrame = (time, quality, phase = 'idle') => ({ ...brokenRun.trace[0], elapsedMs: time, shotPhase: phase, opportunities: [{ kind: 'shot', playerId: 1, quality, score: 1, receiverGap: 5, laneGap: 5 }] });
assert.equal(diagnoseOpenings([makeFrame(0, 70), makeFrame(100, 30), makeFrame(300, 30)]).firstLostOpeningMs, null, 'brief closure is not a sustained breakdown');
assert.equal(diagnoseOpenings([makeFrame(0, 70), makeFrame(100, 30), makeFrame(400, 30)]).firstLostOpeningMs, 100, '300ms closure is confirmed at its onset');
assert.equal(diagnoseOpenings([makeFrame(0, 70), makeFrame(100, 30, 'air'), makeFrame(500, 30, 'result')]).firstLostOpeningMs, null, 'released shots cannot create an opening-loss diagnosis');
assert.equal(verifiedRecovery([makeFrame(300, 65), makeFrame(600, 65)], 200, [], 70), null, 'unexecuted adaptive attempts cannot recover');
assert.equal(verifiedRecovery([makeFrame(300, 65), makeFrame(600, 65)], 200, [250], 70), 300, 'a completed read followed by sustained eligibility recovers');
assert.equal(verifiedRecovery([makeFrame(300, 30), makeFrame(600, 30, 'air')], 200, [250], 22), null, 'a low-quality forced shot does not recover');
assert.equal(verifiedRecovery([makeFrame(600, 30, 'air')], 200, [250], 60), 600, 'a qualifying released shot after a completed read recovers');
const endingAt = (look) => ({ ...brokenRun.ending, look });
const baseSummary = { ...brokenRun, score: 50, finalShotQuality: 50, ending: endingAt(50), createdAdvantage: true, firstLostOpeningMs: 1000, firstBreakdown: { kind: 'opening-lost', atMs: 1000 }, firstBlockedPass: null };
assert.equal(repairEvidence(baseSummary, { ...baseSummary, firstLostOpeningMs: 1400, firstBreakdown: { kind: 'opening-lost', atMs: 1400 } }).verified, false, 'delay alone is not a verified repair');
assert.equal(repairEvidence(baseSummary, { ...baseSummary, firstLostOpeningMs: 1400 }).opening, 'delayed');
assert.equal(repairEvidence(baseSummary, { ...baseSummary, firstLostOpeningMs: null, firstBreakdown: null, createdAdvantage: false }).cleared, false, 'eliminating the advantage is not holding it');
assert.equal(repairEvidence(baseSummary, { ...baseSummary, firstLostOpeningMs: null, firstBreakdown: null, finalShotQuality: 49, ending: endingAt(49) }).cleared, false, 'a resolution must preserve final quality');
assert.equal(repairEvidence(baseSummary, { ...baseSummary, firstLostOpeningMs: null, firstBreakdown: null }).cleared, true);
const laterPass = { actionId: 'later-pass', sequence: 3, actorId: 1, playerId: 2, status: 'failed', atMs: 1800, unsafeAtMs: 1700, receiverGap: 1, laneGap: 1 };
assert.equal(repairEvidence({ ...baseSummary, firstBlockedPass: laterPass }, { ...baseSummary, passDiagnostics: [{ ...laterPass, status: 'delivered' }] }).cleared, false, 'clearing a later pass must not label the first opening loss as cleared');

assert.equal(advanceReplay(0, 1100, 1, 10000), 1100, 'normal replay uses actual elapsed time');
assert.equal(advanceReplay(0, 1000, .5, 10000), 500);
assert.equal(advanceReplay(0, 1000, 2, 10000), 2000);
const detail = { type: 'details', id: 'run', detailId: 'detail', key: 'switch:scripted', repairId: 'original' };
assert.ok(matchesReplay(detail, detail));
for (const field of ['id', 'detailId', 'key', 'repairId']) assert.equal(matchesReplay({ ...detail, [field]: 'stale' }, detail), false, `stale ${field} is rejected`);
assert.equal(matchesReplay({ ...detail, possession: 3 }, detail), false, 'a replay of another possession is rejected');
assert.ok(matchesReplay({ ...detail, possession: 0 }, detail), 'the first possession is the default');
const interpolated = replayFrame([{ ...makeFrame(0, 60), players: [{ id: 1, x: 10, y: 20 }] }, { ...makeFrame(100, 60), players: [{ id: 1, x: 30, y: 40 }] }], 50);
assert.deepEqual(interpolated.players[0], { id: 1, x: 20, y: 30 }, 'motion interpolates between recorded samples');
assert.equal(replayFrame(null, 50), null);
let baselineWasFirst = false;
await analyzeCounterLab(switchSlipFixture, [switchProfile], ['adaptive'], ({ stage }) => { if (stage === 'repairs') assert.ok(baselineWasFirst, 'baseline arrives before candidate trials'); }, () => false, (results, traces) => { baselineWasFirst = true; assert.equal(results.length, 1); assert.ok(traces.has('original:switch:adaptive')); });
assert.ok(baselineWasFirst);
// A complete repair sweep must not evict every baseline and make repeat tests
// simulate the entire chosen play again. Request progress stays independent.
const repeatedPlay = { ...structuredClone(STARTER_PLAYS[0]), id: 'full-analysis-cache-probe' };
const analyses = [], progressSequences = [], pollCounts = [];
for (let repeat = 0; repeat < 2; repeat++) {
  let polls = 0; const progress = [];
  analyses.push(await analyzeCounterLab(repeatedPlay, COUNTER_LAB_DEFAULT_PROFILES, ['scripted', 'adaptive'],
    (value) => progress.push(value), () => { polls++; return false; }));
  progressSequences.push(progress); pollCounts.push(polls);
}
assert.deepEqual(analyses[1], analyses[0], 'warm full analyses preserve all reports and replay samples');
assert.deepEqual(progressSequences[1], progressSequences[0], 'cached trials still publish the same request progress');
assert.ok(pollCounts[1] < pollCounts[0], 'repeat analyses skip simulation work despite a repair sweep');
const beforeAll = JSON.stringify(STARTER_PLAYS);
for (const play of STARTER_PLAYS) {
  for (const mode of ['scripted', 'adaptive']) for (const profile of COUNTER_LAB_DEFAULT_PROFILES) {
    const result = runCounterLabTrial(play, profile, mode);
    assert.deepEqual(decodeReplayForPlayback(packReplay(result.trace)), result.trace, 'every starter replay retains exact samples, routes and diagnostics');
    assert.equal(result.trace[0].elapsedMs, 0, 'action capture retains the initial sample');
    assert.deepEqual(result.trace.at(-1).execution, result.actionDiagnostics, 'the final sample includes the final action outcomes');
    for (const pass of result.passDiagnostics) {
      if (pass.status === 'delivered' || pass.status === 'failed') {
        const action = result.actionDiagnostics.find((action) => action.actionId === pass.actionId);
        assert.equal(pass.atMs, action.completedAtMs, 'transfer diagnostics retain the exact execution timestamp');
      }
    }
    if (result.firstUnsafePass) assert.ok(play.arrows.some((arrow, index) => arrow.id === result.firstUnsafePass.actionId && (arrow.sequence ?? index + 1) === result.firstUnsafePass.sequence), 'contested-pass mapping survives simultaneous phase boundaries');
    if (result.firstLostOpeningMs != null && result.releasedAtMs != null) assert.ok(result.firstLostOpeningMs < result.releasedAtMs);
    const events = [result.firstLostOpeningMs, result.firstBlockedPass?.atMs, ...result.actionDiagnostics.filter((action) => ['obstructed', 'conflict'].includes(action.phase) && !result.passDiagnostics.some((pass) => pass.actionId === action.actionId)).map((action) => action.completedAtMs)].filter((time) => time != null);
    assert.equal(result.firstBreakdown?.atMs ?? null, events.length ? Math.min(...events) : null, 'first breakdown is chronological');
  }
  const candidates = createCounterLabRepairs(play);
  assert.ok(candidates.length <= 8);
  for (const candidate of candidates) {
    validateCounterLabInput(candidate.play, COUNTER_LAB_DEFAULT_PROFILES, ['scripted', 'adaptive']);
    const originalActions = createSimulationRun(play, { ...DEFAULT_SIMULATION_SETTINGS, offenseMode: 'scripted' }).actions;
    const candidateActions = createSimulationRun(candidate.play, { ...DEFAULT_SIMULATION_SETTINGS, offenseMode: 'scripted' }).actions;
    for (const action of candidateActions) if (candidate.id.startsWith('pass-') && action.arrow.id === candidate.id.slice(5).replace(/-[0-9]+$/, '')) {
      assert.notEqual(action.recipientId, originalActions.find((original) => original.arrow.id === action.arrow.id).recipientId);
      assert.notEqual(action.actorId, action.recipientId);
    }
  }
}
assert.equal(JSON.stringify(STARTER_PLAYS), beforeAll, 'all starter trials and repairs preserve source plays');
assert.throws(() => runCounterLabTrial({ ...noAdvantagePlay, players: [{ id: 1, x: NaN, y: 10 }] }, holdProfile, 'scripted'), /invalid court positions/);
assert.throws(() => runCounterLabTrial({ ...noAdvantagePlay, arrows: [{ id: 'bad', kind: 'pass', start: { x: 10, y: 10 }, end: { x: 20, y: 20 }, timing: Infinity }] }, holdProfile, 'scripted'), /invalid action/);
console.log('Counter Lab tests passed: deterministic comparisons, switch-slip fixture, recovery, action diagnosis, bounded repairs, replay routes, partial rosters, eligibility, and cancellation');


assert.equal(normalizeArrowVisibility(null), 'main-on-ball');
assert.equal(normalizeArrowVisibility('invalid'), 'main-on-ball');
const routeCases = [
  { scope: 'on-ball', importance: 'main' },
  { scope: 'off-ball', importance: 'main' },
  { scope: 'on-ball', importance: 'adjustment' },
  { scope: 'off-ball', importance: 'adjustment' },
];
assert.deepEqual(ARROW_VISIBILITY_OPTIONS.map(({value}) => routeCases.map(route => routeVisible(route, value))), [
  [false,false,false,false], [true,false,false,false], [true,true,false,false], [true,false,true,false], [true,true,true,true],
]);
const visibilityFixture = {
  version: 1, id: 'visibility-fixture', name: 'Visibility', defenders_visible: false,
  players: [{id:1,x:50,y:70},{id:2,x:70,y:60},{id:3,x:20,y:60}],
  defenders: [], ball: {x:50,y:70},
  arrows: [
    {id:'offball', kind:'movement', start:{x:20,y:60}, end:{x:20.2,y:60}, sequence:1},
    {id:'transfer', kind:'pass', start:{x:50,y:70}, end:{x:70,y:60}, sequence:2},
    {id:'after-catch', kind:'movement', start:{x:70,y:60}, end:{x:70.1,y:60}, sequence:3},
    {id:'support',kind:'pick-roll',screener_id:1,handler_id:2,start:{x:50,y:70},end:{x:65,y:50},sequence:4},
    {id:'cut',kind:'off-ball-screen',screener_id:1,cutter_id:3,start:{x:65,y:50},end:{x:25,y:45},exit_target:{x:40,y:30},sequence:5},
  ],
};
const routes = authoredCourtRoutes(visibilityFixture);
assert.equal(routes.find(r=>r.actionId==='offball').scope,'off-ball');
assert.equal(routes.find(r=>r.actionId==='offball').importance,'main','short authored actions remain main');
assert.equal(routes.find(r=>r.actionId==='after-catch').scope,'on-ball','binding follows possession changes');
assert.equal(routes.find(r=>r.actionId==='after-catch').sequence,3,'filtering preserves original move numbers');
assert.equal(routes.find(r=>r.actionId==='support' && r.kind==='pick-roll').scope,'on-ball');
assert(routes.some(r=>r.actionId==='support' && r.kind==='handler-support' && r.playerId===2));
assert(routes.some(r=>r.actionId==='support' && r.via),'screen/roll preserves both legs');
assert(routes.some(r=>r.actionId==='cut' && r.kind==='cutter' && r.scope==='off-ball' && r.via));
const trailRun=createSimulationRun(STARTER_PLAYS[0],DEFAULT_SIMULATION_SETTINGS);
for(let i=0;i<50;i++)advanceSimulationRun(trailRun,20);
const trailFrame=getSimulationFrame(trailRun);
assert(trailFrame.routes.some(r=>r.importance==='adjustment' && r.points.length>1),'small movements are recorded');
assert(trailFrame.routes.filter(r=>routeVisible(r,'main-on-ball')).every(r=>r.scope==='on-ball'&&r.importance==='main'));
assert(trailRun.routeHistory.length<=24,'recent movement history is bounded');
const snapshot=JSON.stringify(trailRun.players);
for(const {value} of ARROW_VISIBILITY_OPTIONS)trailFrame.routes.filter(r=>routeVisible(r,value));
assert.equal(JSON.stringify(trailRun.players),snapshot,'filtering cannot change simulation');
for(const play of STARTER_PLAYS){
 const before=JSON.stringify(play);const rs=authoredCourtRoutes(play);
 assert.equal(JSON.stringify(play),before);
 assert.equal(new Set(rs.map(r=>r.id)).size,rs.length,'route IDs are unique');
 assert(rs.every(r=>r.actionId && r.sequence>=1));
}
console.log('Arrow visibility tests passed: five modes, default fallback, possession binding, connected support, short authored actions, stable sequence numbers, trails and all starters');
