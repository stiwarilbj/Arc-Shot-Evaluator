import assert from "node:assert/strict";
import knowledge from "../backend/coaching/knowledge/shooting_coach.json" with { type: "json" };
import { browserCoaching, coachingMeasurements, drills, rankDrills } from "../frontend/src/domain/browserCoaching.ts";
import { topics } from "../frontend/src/domain/coachingLibrary.ts";
import { browserShotReview } from "../frontend/src/domain/shotReview.ts";
import { previousDrills, rememberDrills } from "../frontend/src/services/coachingHistory.ts";

assert.equal(Object.keys(topics).length, 10);
assert.equal(drills.length, 200);
assert.equal(new Set(drills.map((d) => d.id)).size, 200);
assert.equal(new Set(drills.map((d) => d.instruction)).size, 200);
for (const [name, topic] of Object.entries(topics)) {
  assert.equal(drills.filter((d) => d.key === name).length, 20);
  for (const ref of topic.sources) assert.ok(knowledge.sources.find((source) => source.id === ref)?.url);
}

// Every instruction must win within its category at its own measured pair.
for (const drill of drills) {
  const readings = {
    [drill.key]: { value: drill.center, reliability: 1 },
    [drill.support]: { value: drill.target, reliability: 1 },
  };
  const first = rankDrills(readings).find((row) => row.key === drill.key);
  assert.equal(first.id, drill.id);
  assert.equal(first.match, 1);
  readings[drill.support].value += topics[drill.support].scale;
  assert.ok(rankDrills(readings).find((row) => row.id === drill.id).match < first.match);
}

const shot = {
  id: 1, release_frame: 183, release_time: 3.05, confidence: 0.58, outcome: "make", shot_mode: "free_throw",
  release_speed_ms: 5.6, release_height_m: 2.54, entry_angle_deg: 47.5, arc_peak_m: 3.83,
  form: { elbow: 170, knee: 157, shoulder: 139, hip: 172 },
  evidence: {
    shooter_id: "A", pose_sample_frame: 185, pose_confidence: 0.625, shot_quality: 0.72,
    temporal_mechanics: { elbow_extension_timing_ms: -80, follow_through_duration_ms: 367 },
    browser_flight_fit: { verified_measurement: { ball_samples: 7 }, rim_confidence: 0.87 },
  },
};
const readings = coachingMeasurements(shot);
assert.equal(Object.keys(readings).length, 10);
const ranked = rankDrills(readings);
const best = ranked.filter((d, i) => ranked.findIndex((other) => other.key === d.key) === i).slice(0, 3);
const initial = browserCoaching(shot, 1);
assert.deepEqual(initial.tips.map((tip) => tip.id), best.map((d) => d.id));
assert.equal(new Set(initial.tips.map((tip) => tip.topic)).size, 3);
assert.ok(initial.tips.every((tip) => tip.similarity > 0 && tip.similarity <= 1 && !tip.text.includes("°")));
const lessReliable = coachingMeasurements({ ...shot, metric_uncertainty: { release_speed_ms: 1.2 } });
assert.ok(lessReliable.speed.reliability < readings.speed.reliability);
assert.deepEqual(coachingMeasurements({ ...shot, evidence: {
  ...shot.evidence, pose_confidence: 0.4, browser_flight_fit: undefined,
} }), {});
assert.equal(coachingMeasurements({ ...shot, evidence: { ...shot.evidence, metric_availability: { knee: false } } }).knee, undefined);

const ids = (s) => s.coaching.tips.map((tip) => tip.id);
const same = Array.from({ length: 6 }, (_, i) => ({ ...shot, id: i + 1, release_frame: 183 + i * 100 }));
let last = [];
for (let run = 0; run < 8; run++) {
  const prior = previousDrills();
  const { shots } = browserShotReview("clip-" + run, same, "free_throw", prior);
  rememberDrills(shots, prior);
  for (const [i, s] of shots.entries()) {
    assert.ok(ids(s).every((id) => !last[i]?.includes(id) && (!i || !ids(shots[i - 1]).includes(id))));
  }
  last = shots.map(ids);
  assert.deepEqual(browserShotReview("clip-" + run, shots, "free_throw", prior).shots, shots);
}
const mixed = [...same.slice(0, 4), { ...same[4], evidence: { ...shot.evidence, shooter_id: "B" } }];
const { shots } = browserShotReview("mixed", mixed);
assert.ok(shots[3].coaching.tips.every((tip) => tip.comparison?.includes("previous 3 shots")));
assert.ok(shots[4].coaching.tips.every((tip) => !tip.comparison));
const deviating = rankDrills(readings, Array(3).fill({ knee: { value: 125 } }));
assert.ok(deviating.find((row) => row.key === "knee").score > ranked.find((row) => row.key === "knee").score);
console.log("All 200 coaching drills, similarity, top three, repeat variation, saved reviews and shooter isolation passed");
