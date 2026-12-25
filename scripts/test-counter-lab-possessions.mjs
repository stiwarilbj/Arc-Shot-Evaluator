import assert from 'node:assert/strict';
import { STARTER_PLAYS } from '../frontend/src/features/playbook/data.ts';
import { validatePlaybookDocument } from '../frontend/src/features/playbook/documentValidation.ts';
import { advanceSimulationState, bindAuthoredActions, createSimulationRun, finishSimulationQuietly, getAuthoritativeSimulationFrame } from '../frontend/src/features/playbook/simulation.ts';
import { pointDistanceFeet } from '../frontend/src/features/playbook/courtFeet.ts';
import { decodeReplayForPlayback } from '../frontend/src/features/playbook/counterLabReplayValidation.ts';
import { COUNTER_LAB_DEFAULT_AI, COUNTER_LAB_DEFAULT_PROFILES, COUNTER_LAB_MIXED_PROFILES, compareDefenses, counterLabSettings, openingLook, possessionsOf } from '../frontend/src/features/playbook/counterLabTypes.ts';
import { runCounterLabTrial } from '../frontend/src/features/playbook/counterLabEngine.ts';
import { pickPossessions, playPossession, possessionDraft, POSSESSION_SPOT_FEET, sampleOf } from '../frontend/src/features/playbook/counterLabSampling.ts';
import { createHelperRunner, localRunner, recordPossession } from '../frontend/src/features/playbook/counterLabRunner.ts';
import { analyzeCounterLabSamples, counterLabDefenses, sampleEvidence, writeAICounter } from '../frontend/src/features/playbook/counterLabAnalysis.ts';
import { bestRepairPossession, describeMoves, endingLabel, explainResult, matchupHeadline, repairHeadline, resultLabel } from '../frontend/src/features/playbook/counterLabText.ts';
import { createDecodedReplayCache } from '../frontend/src/features/playbook/decodedReplayCache.ts';

const elite = COUNTER_LAB_DEFAULT_AI, standard = { offense: 'standard', defense: 'standard' };
const play = (name) => STARTER_PLAYS.find((item) => item.name === name);
const profile = (id) => COUNTER_LAB_MIXED_PROFILES.find((item) => item.id === id);
const horns = play('Horns'), driveKick = play('Drive and kick');

// Settings: the original test stays exactly what it was; anything else is the smarter AI.
assert.deepEqual(counterLabSettings(profile('switch'), 'adaptive', standard), counterLabSettings(profile('switch'), 'adaptive'));
assert.equal(counterLabSettings(profile('switch'), 'adaptive').aiVersion, undefined);
const smart = counterLabSettings(profile('switch'), 'adaptive', { offense: 'standard', defense: 'elite' });
assert.deepEqual([smart.offenseAI, smart.defenseAI, smart.aiVersion, smart.steals], ['standard', 'elite', 4, true]);

// A quiet run skips the drawing work and nothing else.
for (const [name, id, mode] of [['Horns', 'trap', 'adaptive'], ['Flex', 'zone-2-3', 'adaptive'], ['Pick and roll', 'switch', 'scripted']]) {
  const settings = counterLabSettings(profile(id), mode, elite), loud = createSimulationRun(play(name), settings, undefined, { seed: 5 });
  while (loud.elapsedMs < loud.durationMs) advanceSimulationState(loud, 1000 / 30);
  assert.deepEqual(finishSimulationQuietly(createSimulationRun(play(name), settings, undefined, { seed: 5 })), getAuthoritativeSimulationFrame(loud), `${name} ends the same way when nobody is watching`);
}

// Possession 1 is the drawing. The others move people a little, always the same way.
assert.equal(possessionDraft(horns, 0), horns, 'the first possession uses the exact spots');
for (const starter of STARTER_PLAYS) for (const index of [1, 7, 31]) {
  const before = structuredClone(starter), moved = possessionDraft(starter, index);
  assert.deepEqual(starter, before, 'setting up a possession never edits the play');
  assert.deepEqual(moved, possessionDraft(starter, index));
  for (const side of ['players', 'defenders']) moved[side].forEach((marker, at) => assert.ok(pointDistanceFeet(marker, starter[side][at]) <= POSSESSION_SPOT_FEET + 1e-6));
  assert.deepEqual(moved.arrows, starter.arrows);
  const who = (draft) => bindAuthoredActions(draft).map((action) => [action.arrow.id, action.actorId, action.recipientId]);
  assert.deepEqual(who(moved), who(starter), `${starter.name} keeps the same players on every move`);
}
assert.notDeepEqual(possessionDraft(horns, 1).players, possessionDraft(horns, 2).players);

// The recording a person watches is the possession that was counted.
for (const [name, id, mode, index] of [['Horns', 'trap', 'adaptive', 0], ['Drive and kick', 'zone-1-3-1', 'adaptive', 3], ['Pick and roll', 'switch', 'scripted', 2]]) {
  const job = { draft: play(name), profile: profile(id), mode, ai: elite };
  const { summary, replay } = await recordPossession(job, index, () => false);
  assert.deepEqual(summary.ending, playPossession(job.draft, job.profile, mode, elite, index), `${name} possession ${index + 1} replays as scored`);
  assert.ok(decodeReplayForPlayback(replay).length > 10, 'the replay reads back');
}
await assert.rejects(recordPossession({ draft: play('Zipper') ?? horns, profile: profile('drop'), mode: 'adaptive', ai: elite }, 9, () => true), (error) => error.name === 'AbortError');

// A steal ends the possession, and the report says so.
let stolen;
search: for (const starter of [driveKick, ...STARTER_PLAYS]) for (const id of ['zone-1-3-1', 'trap', 'pack-line']) for (let index = 0; index < 4; index++) {
  if (playPossession(starter, profile(id), 'scripted', elite, index).result === 'stolen') { stolen = { draft: starter, profile: profile(id), mode: 'scripted', ai: elite, index }; break search; }
}
assert.ok(stolen, 'some drawn play throws the ball away');
const theft = (await recordPossession(stolen, stolen.index, () => false)).summary;
assert.equal(theft.firstBreakdown.kind, 'stolen-pass');
assert.equal(theft.ending.points, 0); assert.equal(theft.ending.look, 0);
assert.match(theft.outcome, /^Defender \d stole the pass from Player \d to Player \d at \d+\.\ds$/);
assert.match(resultLabel(theft), /^Pass stolen/); assert.match(explainResult(theft), /passing lane/); assert.equal(endingLabel(theft.ending), 'Stolen pass');

// The original single test, with the original AI, still runs and carries an ending.
const classic = runCounterLabTrial(horns, COUNTER_LAB_DEFAULT_PROFILES[0], 'adaptive');
assert.ok(['made', 'missed'].includes(classic.ending.result)); assert.equal(classic.steal, null);
assert.equal(possessionsOf(classic).possessions.length, 1);

// Counting
const ending = (index, result, points, look, three = false) => ({ index, result, points, look, three });
const sample = sampleOf([ending(0, 'made', 2, 70), ending(1, 'missed', 0, 50), ending(2, 'stolen', 0, 0), ending(3, 'made', 3, 80, true)]);
assert.deepEqual([sample.made, sample.stolen, sample.points, sample.look], [2, 1, 1.25, 50]);
assert.deepEqual(pickPossessions(sample, [1, 3]).possessions.map((item) => item.index), [1, 3]);
assert.equal(sampleOf([]).look, 0);
assert.equal(openingLook({ quality: 48, points: 3 }), openingLook({ quality: 68, points: 2 }), 'an open three and an open two read the same');
assert.ok(compareDefenses(sampleOf([ending(0, 'missed', 0, 40)]), sampleOf([ending(0, 'made', 2, 70)])) < 0, 'giving up less is tougher');
const better = sampleEvidence('a', sampleOf([ending(8, 'missed', 0, 50), ending(9, 'missed', 0, 50)]), sampleOf([ending(8, 'missed', 0, 52), ending(9, 'made', 2, 70)]), true);
assert.ok(better.verified); assert.equal(repairHeadline(better), 'Scored 0 → 1 of 2'); assert.equal(bestRepairPossession(better), 9);
assert.equal(sampleEvidence('a', better.original, better.repaired, false).verified, false, 'a quick check never counts as proof');
assert.equal(sampleEvidence('a', better.repaired, better.original, true).verified, false);

// Headlines
const result = (id, possessions) => ({ profile: { id, label: id }, mode: 'adaptive', sample: sampleOf(possessions), ending: possessions[0] });
const hard = result('Hard', [ending(0, 'missed', 0, 40), ending(1, 'missed', 0, 44)]), soft = result('Soft', [ending(0, 'made', 2, 72), ending(1, 'missed', 0, 60)]);
assert.equal(matchupHeadline([soft, hard], 'adaptive').title, 'Toughest: Hard · gave up 0 of 2');
assert.match(matchupHeadline([soft, hard], 'adaptive').detail, /^Easiest: Soft · gave up 1 of 2/);
assert.match(matchupHeadline([hard, { ...hard, profile: { id: 'x', label: 'X' } }], 'adaptive').title, /^No defense gave up a basket/);
assert.equal(matchupHeadline([soft, { ...soft }], 'adaptive').title, 'Every defense did equally well');
assert.equal(matchupHeadline([soft], 'adaptive').title, 'Soft gave up 1 of 2');
assert.equal(matchupHeadline([soft], 'scripted'), null);

// A play the AI writes is one a person could have drawn.
const marked = { ...structuredClone(horns), branches: undefined, roleCues: [{ id: 'x' }], flipbooks: [{ id: 'y' }] };
const counter = writeAICounter(marked, profile('switch'), elite, 0);
assert.ok(counter); validatePlaybookDocument(counter);
assert.deepEqual([counter.players, counter.defenders], [horns.players, horns.defenders], 'the AI keeps the same lineup and spots');
for (const field of ['branches', 'baitPayoffs', 'spacingGates', 'roleCues', 'readCoach', 'flipbooks']) assert.equal(field in counter, false, `${field} pointed at the old moves`);
const words = describeMoves(counter);
assert.ok(words.length); words.forEach((line, at) => { assert.match(line, /^Player \d (dribbles|moves|passes to Player \d|hands off to Player \d|screens for (Player \d|a teammate))$/); assert.notEqual(line, words[at - 1]); });

assert.deepEqual(describeMoves(driveKick), ['Player 1 dribbles', 'Player 1 passes to Player 4', 'Player 3 moves'], 'the ball is followed through a pass');

// Helpers give the same answers, in any order, and their failures are covered.
const job = { draft: driveKick, profile: profile('drop'), mode: 'adaptive', ai: elite, indexes: [0, 1] };
const local = await localRunner.play(job);
let started = 0, ended = 0;
const helper = (answer) => () => { started++; const self = { onmessage: null, onerror: null, terminate: () => { ended++; }, postMessage: (message) => answer(self, structuredClone(message)) }; return self; };
const working = createHelperRunner(2, helper((self, { jobId, work, job: given }) => { void localRunner[work](given).then((result) => self.onmessage({ data: { jobId, result } })); }));
assert.deepEqual(await Promise.all([working.play(job), working.play(job)]), [local, local]); assert.equal(started, 2); assert.equal(working.size, 2);
const crashing = createHelperRunner(3, helper((self) => setTimeout(() => self.onerror({}), 0)));
assert.deepEqual(await crashing.play(job), local, 'a helper that crashes is replaced by playing here'); assert.equal(crashing.size, 1); assert.ok(ended >= 1);
const missing = createHelperRunner(3, () => { throw new Error('no workers'); });
assert.deepEqual(await missing.play(job), local); assert.equal(missing.size, 1);
const failing = createHelperRunner(1, helper((self, { jobId }) => setTimeout(() => self.onmessage({ data: { jobId, error: 'Broken possession' } }), 0)));
await assert.rejects(failing.play(job), /Broken possession/);

// The whole test
const request = { draft: driveKick, profiles: [profile('zone-2-3'), profile('drop')], modes: ['scripted', 'adaptive'], ai: elite, possessions: 4 };
const stages = []; let baseline = null;
const analysis = await analyzeCounterLabSamples(request, { onProgress: (progress) => { assert.ok(progress.completed <= progress.total); if (stages.at(-1) !== progress.stage) stages.push(progress.stage); }, onBaseline: (results, archives) => { baseline = { results: structuredClone(results), keys: [...archives.keys()] }; } });
assert.deepEqual(stages, ['defenses', 'repairs']);
assert.equal(baseline.results.length, 4); assert.deepEqual(baseline.results, analysis.results);
assert.deepEqual(baseline.keys.sort(), analysis.results.map((item) => `original:${item.key}`).sort());
for (const item of analysis.results) {
  assert.deepEqual(item.sample.possessions.map((one) => one.index), [0, 1, 2, 3]);
  assert.deepEqual(item.sample.possessions[0], item.ending, 'the replay on screen is the first possession counted');
  assert.deepEqual(item.sample.possessions[2], playPossession(driveKick, item.profile, item.mode, elite, 2));
}
assert.ok(analysis.repairs.length, 'something helps this play');
for (const repair of analysis.repairs) {
  validatePlaybookDocument(repair.play); assert.equal(repair.evidence.length, 4);
  assert.ok(repair.evidence.some((item) => item.verified));
  for (const evidence of repair.evidence.filter((item) => item.verified)) {
    assert.deepEqual(evidence.repaired.possessions.map((one) => one.index), [4, 5, 6, 7], 'proof comes from possessions the change was not picked on');
    assert.deepEqual(evidence.original.possessions.map((one) => one.index), [4, 5, 6, 7]);
    assert.ok(evidence.gain >= 0 && evidence.pointsGain >= 0);
  }
}
let polls = 0;
await assert.rejects(analyzeCounterLabSamples(request, { onProgress: () => { polls++; }, shouldCancel: () => polls > 3 }), (error) => error.name === 'AbortError');
await assert.rejects(analyzeCounterLabSamples({ ...request, profiles: [] }, { onProgress: () => {} }), /Choose at least one defense/);

// One possession keeps the exact-spots test, and helpers do not change it.
const exact = { draft: driveKick, profiles: [profile('drop')], modes: ['adaptive'], ai: elite, possessions: 1 };
const single = await analyzeCounterLabSamples(exact, { onProgress: () => {} });
assert.equal(single.results[0].sample, undefined); assert.deepEqual(single.results[0].ending, playPossession(driveKick, profile('drop'), 'adaptive', elite, 0));

// The AI picks the defenses.
assert.equal(new Set(counterLabDefenses(horns).map((item) => item.id)).size, counterLabDefenses(horns).length);
const scouted = await analyzeCounterLabSamples({ draft: play('Give and go'), profiles: [profile('switch')], modes: ['adaptive'], ai: elite, possessions: 4, scout: true },
  { onProgress: ({ stage }) => { if (stage === 'defenses') throw new Error('scouted enough'); if (stage === 'scout') stages.push('scout'); } }).catch((error) => error.message);
assert.equal(scouted, 'scouted enough', 'scouting finishes before the test starts'); assert.ok(stages.includes('scout'));

// Decoded replays are kept per possession.
const cache = createDecodedReplayCache(); cache.reset('a');
const picked = { id: 'a', key: 'drop:adaptive', repairId: 'original', possession: 1 };
cache.set(picked, { original: decodeReplayForPlayback(single.detailArchives.get('original:drop:adaptive')), repaired: null, summaries: { original: single.results[0], repaired: null } });
assert.ok(!cache.get({ ...picked, possession: 2 })); assert.ok(cache.get(picked).summaries);
console.log('Counter Lab possessions, helpers, scouting, and AI counters passed');
