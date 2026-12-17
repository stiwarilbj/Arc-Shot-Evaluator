import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { browserPoseAtTime, browserReleasePose, browserShotMotion, browserTemporalMechanics, BROWSER_MOTION_WINDOW_FLAG } from "../frontend/src/domain/browserPose.ts";
import { browserFlightReleases } from "../frontend/src/domain/browserShotFlight.ts";
import { assessBrowserFlight, browserFlightMetrics, fitBrowserBallFlight } from "../frontend/src/domain/browserShotMetrics.ts";
import { browserRimReference, measureRimPixels } from "../frontend/src/domain/browserRim.ts";
import { browserShotReview, refreshBrowserShotReview } from "../frontend/src/domain/shotReview.ts";
import { browserCoaching } from "../frontend/src/domain/browserCoaching.ts";
import { decodePoseDetections, trackPoseDetections } from "../frontend/src/domain/browserPoseDetections.ts";

// The model returns coordinates relative to the resized crop. Restore the
// video coordinates before matching the pose and ball observations.
const modelValues = Float32Array.from([40, 60, 20, 60, 0.9, ...Array.from({ length: 17 }, () => [42, 62, 0.8]).flat()]);
const [detected] = decodePoseDetections(modelValues, 1, 24, 2, -100, -180);
assert.deepEqual(detected.box, [65, 105, 75, 135]);
assert.deepEqual(detected.keypoints[9].slice(0, 2), [71, 121]);
const secondPerson = { ...detected, box: [90, 105, 100, 135], keypoints: detected.keypoints.map(([x, y, c]) => [x + 25, y, c]) };
const tracked = trackPoseDetections([
  [detected, secondPerson],
  [{ ...secondPerson, frame: 26 }, { ...detected, frame: 26 }],
  [{ ...detected, frame: 36 }],
], 30);
assert.deepEqual(tracked.map((frame) => frame.track_id), ["person-1", "person-2", "person-2", "person-1", "person-3"]);

function sample(frame) {
  const keypoints = Array.from({ length: 17 }, () => [0, 0, 0]);
  for (const [index, x, y] of [[5, 1, 1], [7, 1, 2], [9, 2, 2], [11, 0, 2], [13, 0, 3], [15, 1, 3]]) {
    keypoints[index] = [x, y, 1];
  }
  return { frame, confidence: 0.8, keypoints };
}

const track = { width: 1280, height: 720, fps: 60, stride: 2, frames: [sample(6), sample(4), sample(10)] };
const at = (frame) => browserPoseAtTime(track, frame / track.fps)?.frame;
assert.equal(at(2), undefined);
assert.equal(at(3), 4);
assert.equal(at(5), 4, "Exact ties favor the earlier sample even when the track is unsorted");
assert.equal(at(6.2), 6);
assert.equal(at(8), undefined);
assert.equal(at(10), 10);
assert.equal(at(11), 10);
assert.equal(at(11.01), undefined);
assert.equal(browserPoseAtTime({ ...track, stride: 1 }, 7 / 60), undefined);
assert.equal(browserPoseAtTime({ ...track, stride: undefined }, 7 / 60)?.frame, 6);
assert.equal(browserPoseAtTime({ ...track, fps: 30, stride: undefined }, 7 / 30), undefined);
assert.equal(browserPoseAtTime(track, NaN), undefined);
const hidden = { ...sample(8), keypoints: Array.from({ length: 17 }, () => [0, 0, 0.1]) };
assert.equal(browserPoseAtTime({ ...track, frames: [...track.frames, hidden] }, 8 / 60), undefined);

function playerPose(frame, trackId, centerX, progress) {
  const keypoints = Array.from({ length: 17 }, () => [0, 0, 0]);
  const raisedElbowY = 300 - progress * 110;
  const raisedWristY = 350 - progress * 240;
  const ankleX = centerX - 60 + progress * 42;
  const ankleY = 590 + progress * 40;
  for (const [index, x, y] of [
    [5, centerX - 18, 250], [6, centerX + 18, 250],
    [7, centerX - 18, 300], [8, centerX + 20, raisedElbowY],
    [9, centerX - 22, 350], [10, centerX + 20, raisedWristY],
    [11, centerX - 15, 400], [12, centerX + 15, 400],
    [13, centerX - 16, 505], [14, centerX + 16, 505],
    [15, centerX - 58, 590], [16, ankleX, ankleY],
  ]) keypoints[index] = [x, y, 0.95];
  return {
    frame, track_id: trackId, confidence: 0.9,
    box: [centerX - 50, 85, centerX + 50, 660], keypoints,
  };
}

const trackedFrames = [];
for (let frame = 12; frame <= 72; frame += 3) {
  const time = frame / 30;
  const progress = Math.max(0, Math.min(1, (time - 1.2) / 0.7));
  trackedFrames.push(playerPose(frame, "shooter", 450, progress));
  trackedFrames.push(playerPose(frame, "referee", 700, 0));
}
const multiPerson = { width: 1280, height: 720, fps: 30, stride: 3, frames: trackedFrames };
assert.equal(browserPoseAtTime(multiPerson, 2, undefined), undefined, "Do not guess which person to draw");
assert.equal(browserPoseAtTime(multiPerson, 2, "referee")?.track_id, "referee");
const motion = browserShotMotion(multiPerson, 2);
assert.equal(motion.shooterTrackId, "shooter", "Hand and leg motion should beat a static official");
assert.ok(motion.motionStartTime >= 1.0 && motion.motionStartTime <= 1.4, `Unexpected motion start ${motion.motionStartTime}`);
assert.ok(motion.releaseTime >= 1.8 && motion.releaseTime <= 2.2, `Unexpected release ${motion.releaseTime}`);
assert.ok(motion.uncertaintyFrames >= 6);
assert.equal(browserReleasePose(multiPerson, motion.releaseTime, motion.shooterTrackId).evidence.pose_sample_frame, motion.releaseFrame);

const suppliedExample = JSON.parse(await readFile(new URL(
  "../examples/pose-data/a9dbfe7f-11d3-b580-fefc-dc310cdd9e0d_1280x720.mp4.json",
  import.meta.url,
), "utf8"));
for (const mode of ["fast", "normal", "deep"]) {
  const releases = browserFlightReleases(suppliedExample, mode);
  assert.equal(releases.length, 1, `${mode} should find the one visible free throw across the whole clip`);
  const [release] = releases;
  const pose = browserPoseAtTime(suppliedExample, release.releaseTime, release.shooterTrackId);
  assert.ok(pose && (pose.box[0] + pose.box[2]) / 2 > 840, "The overlay follows the shooter on screen right");
  assert.ok(release.motionStartTime >= 3.10 && release.motionStartTime <= 3.45);
  assert.ok(release.releaseTime >= 3.65 && release.releaseTime <= 3.80);
}
const occludedExample = JSON.parse(await readFile(new URL(
  "../examples/pose-data/6780e35b-0ddf-cba1-a979-1c2634c51eea_1280x720.mp4.json",
  import.meta.url,
), "utf8"));
const [occludedRelease] = browserFlightReleases(occludedExample, "deep");
assert.ok(occludedRelease?.releaseTime >= 5.0 && occludedRelease.releaseTime <= 5.2);
assert.ok(occludedRelease.motionStartTime < occludedRelease.releaseTime);
const occludedShooter = browserPoseAtTime(occludedExample, occludedRelease.releaseTime, occludedRelease.shooterTrackId);
assert.ok(occludedShooter && (occludedShooter.box[0] + occludedShooter.box[2]) / 2 < 500);
const insufficientFlight = { ...suppliedExample, ball_frames: suppliedExample.ball_frames.filter(({ frame }) => frame >= 220 && frame <= 235) };
assert.equal(browserFlightReleases(insufficientFlight, "fast").length, 1);
assert.equal(browserFlightReleases(insufficientFlight, "normal").length, 1);
assert.deepEqual(browserFlightReleases(insufficientFlight, "deep"), []);
const ambiguous = {
  ...suppliedExample,
  frames: suppliedExample.frames.flatMap((frame) => frame.track_id === "p013"
    ? [frame, { ...frame, track_id: "competing-track" }] : [frame]),
};
assert.deepEqual(browserFlightReleases(ambiguous, "normal"), [], "A competing shooter with equal evidence must not be drawn");

const supported = browserReleasePose(track, 6 / 60);
assert.equal(supported.evidence.pose_sample_frame, 6);
assert.equal(supported.evidence.pose_confidence, 0.8);
assert.equal(supported.form.elbow, 90);
assert.equal(supported.evidence.metric_availability.elbow, true);
const unsupported = browserReleasePose(track, 8 / 60);
assert.equal(unsupported.evidence.pose_sample_frame, null);
assert.equal(unsupported.evidence.pose_confidence, 0);
assert.equal(unsupported.evidence.shot_quality, null);
assert.equal(unsupported.evidence.mechanics_quality, null);
assert.ok(Object.values(unsupported.form).every((angle) => angle === null));

const correction = { source: "local_user", fields: ["release_frame", "outcome"] };
const shot = {
  id: 1, outcome: "make", release_time: 8 / 60, release_frame: 8, observation_confidence: 0.62,
  form: supported.form, flags: [BROWSER_MOTION_WINDOW_FLAG, "Visible form needs review", "Other evidence"],
  evidence: {
    ...supported.evidence,
    metric_availability: { entry_angle_deg: true },
    motion_events: { motion_start_time: 0.3, release_frame: 8, release_time: 8 / 60, timing_source: "tracked_shooter_pose" },
    correction,
  },
};
const manual = { ...shot, id: 2, outcome: "miss", flags: ["Added in browser review"] };
const session = { session: { id: "browser-pose", fps: 60 }, shots: [shot, manual], artifacts: {}, pose_overlay: track };
const refreshed = refreshBrowserShotReview(session);
assert.equal(refreshed.pose_overlay, track);
assert.deepEqual({ ...refreshed.shots[1], coaching: undefined }, { ...manual, coaching: undefined });
assert.equal(refreshed.shots[0].evidence.correction, correction);
assert.equal(refreshed.shots[0].evidence.metric_availability.entry_angle_deg, false);
assert.equal(refreshed.shots[0].evidence.metric_availability.elbow, false);
assert.equal(refreshed.shots[0].evidence.pose_sample_frame, null);
assert.equal(refreshed.shots[0].observation_confidence, 0.62);
assert.deepEqual(refreshed.shots[0].flags, [BROWSER_MOTION_WINDOW_FLAG, "Other evidence"]);
assert.deepEqual(refreshed.shots[0].form, unsupported.form);
assert.equal(refreshed.summary.observed_ft_pct, 50);
const limitedCoach = refreshed.shots[0].coaching;
assert.equal(limitedCoach.limited, true);
assert.ok(limitedCoach.sources.some(({ id }) => id === "arc-footage"));
assert.ok(limitedCoach.tips.every(({ evidence }) => !evidence || evidence.metric === "session.attempts"));
const exported = await (await fetch(refreshed.artifacts.shots_jsonl)).json();
assert.deepEqual(exported, refreshed.shots);

const approach = { release_frame: 8, degrees: 47.2, method: "observed_approach", spread_deg: 3.1, ball_samples: 7 };
const grounded = refreshBrowserShotReview({
  ...session,
  shots: [{ ...shot, evidence: { ...shot.evidence, entry_angle_estimate: approach } }],
}).shots[0].coaching;
assert.equal(grounded.limited, false);
assert.equal(grounded.tips[0].evidence.value, "47.2°");
assert.deepEqual(grounded.tips[0].source_ids, ["trajectory", "jr-form"]);
assert.equal(grounded.tips[1].evidence.value, "1");
assert.ok(grounded.sources.every(({ id }) => grounded.tips.some(({ source_ids }) => source_ids.includes(id))));

const shooting = {
  ...shot,
  shot_mode: "free_throw",
  form: { ...shot.form, knee: 140, shoulder: null, hip: null },
  evidence: { ...shot.evidence, shooter_id: "shooter", pose_sample_frame: 8, pose_confidence: 0.9,
    shooting_hand: "right", temporal_mechanics: {
      elbow_extension_angle_deg: 127, follow_through_duration_ms: 180, follow_through_truncated: false,
    } },
};
const personal = browserCoaching(shooting, 1);
assert.match(personal.tips[0].text, /right elbow.*Tuck your shooting elbow/);
assert.match(personal.tips[1].text, /wrist|fingers/);
assert.match(personal.tips[2].text, /knees/);
assert.deepEqual(personal.tips.map((tip) => tip.evidence.value), ["127.0°", "180 ms", "140.0°"]);
assert.ok(personal.tips.every((tip) => tip.source_ids.length && tip.evidence));
const partial = browserCoaching({ ...shooting, shot_mode: "jump_shot", evidence: {
  ...shooting.evidence, temporal_mechanics: { ...shooting.evidence.temporal_mechanics, follow_through_truncated: true },
} }, 1);
assert.ok(partial.tips.every((tip) => tip.evidence?.metric !== "follow_through_duration_ms"));
assert.notDeepEqual(personal.tips.map((tip) => tip.text), partial.tips.map((tip) => tip.text));
const unidentified = browserCoaching({ ...shooting, evidence: { ...shooting.evidence, shooter_id: null } }, 1);
assert.ok(unidentified.tips.every((tip) => !tip.evidence || tip.evidence.metric === "session.attempts"));

const moved = { ...refreshed.shots[0], release_time: 6 / 60, release_frame: 6 };
const corrected = refreshBrowserShotReview({ ...refreshed, shots: [moved, manual] });
assert.deepEqual(corrected.shots[0].form, supported.form);
assert.equal(corrected.shots[0].evidence.pose_sample_frame, 6);
assert.equal(corrected.shots[0].evidence.metric_availability.elbow, true);
assert.equal(corrected.shots[0].evidence.motion_events.release_time, 6 / 60);
assert.equal(corrected.shots[0].evidence.motion_events.timing_source, "manual_review");
assert.equal(corrected.summary.observed_ft_pct, 50);
console.log("Shooter matching, motion start, release timing, pose cadence, corrections, and shot-data exports passed");

const syntheticRows = Array.from({ length: 13 }, (_, index) => {
  const t = index / 10;
  const pan = 14 * t;
  const rim = [600 + pan, 300 - pan, 0.9];
  const ball = [rim[0] - 400 + 400 * t, rim[1] + 70 - 520 * t + 450 * t ** 2, 0.8];
  return { frame: 100 + index * 6, balls: [[20, 20, 0.99], ball], rim, rim_width_px: 60 };
});
const seed = syntheticRows.slice(0, 5).map(({ frame, balls }) => ({ frame, ball: balls[1] }));
const rimSample = { xOffset: 0, yOffset: 0, widthRatio: 1 };
const reference = browserRimReference([rimSample, rimSample, rimSample, { ...rimSample, yOffset: 0.45 }], 5);
assert.equal(reference.sampleCount, 3, "Require agreement and ignore a conflicting rim measurement");
assert.equal(browserRimReference([rimSample, rimSample], 5), undefined);
const pixels = { width: 66, height: 25, data: new Uint8ClampedArray(66 * 25 * 4) };
assert.equal(measureRimPixels(pixels, 60), undefined, "A missing rim has no usable reference");
for (let y = 9; y < 12; y++) {
  for (let x = 4; x < 55; x++) pixels.data.set([170, 66, 30, 255], (y * pixels.width + x) * 4);
  pixels.data.set([190, 65, 32, 255], (y * pixels.width + 65) * 4);
}
const metal = measureRimPixels(pixels, 60);
assert.equal(metal.width, 51, "Ignore detached red objects beside the rim");
assert.ok(Math.abs(metal.centerY - 10) <= 2);

const fit = fitBrowserBallFlight(syntheticRows, seed, 100, 60, reference, 3);
assert.ok(fit, "Follow the accepted ball even through camera panning and competing detections");
const metrics = browserFlightMetrics(fit, 100, 60);
const scale = 0.4572 / 60;
assert.ok(Math.abs(metrics.release_speed_ms - Math.hypot(400, 520) * scale) < 0.01);
assert.ok(Math.abs(metrics.release_height_m - (3.048 - 70 * scale)) < 0.01);
assert.ok(Math.abs(metrics.arc_peak_m - (3.048 - (70 - (520 ** 2) / 1800) * scale)) < 0.01);
assert.ok(Math.abs(metrics.entry_angle_deg - Math.atan2(380, 400) * 180 / Math.PI) < 0.01);
assert.equal(browserFlightMetrics(fit, 150, 60).release_speed_ms, null, "A correction away from the fitted release clears the flight stats");
assert.ok(metrics.metric_uncertainty.release_height_m > 0);
assert.ok(browserFlightMetrics(fit, 100, 60, true).metric_uncertainty.release_height_m < metrics.metric_uncertainty.release_height_m);
const ascent = fitBrowserBallFlight(syntheticRows.slice(0, 5), seed, 100, 60, reference, 3);
assert.ok(ascent);
assert.equal(ascent.arc_peak_m, null);
assert.equal(ascent.entry_angle_deg, null);
const wideMiss = syntheticRows.map((row) => ({ ...row, rim: [row.rim[0] + 100, ...row.rim.slice(1)] }));
const missedRim = fitBrowserBallFlight(wideMiss, seed, 100, 60, reference, 3);
assert.ok(missedRim.arc_peak_m);
assert.equal(missedRim.entry_angle_deg, null, "A descending ball away from the rim does not have an entry angle");

// The track disappears two frames before rim height, with the approach still visible.
const interrupted = syntheticRows.slice(0, 9);
const recovered = assessBrowserFlight(interrupted, 100, 60, seed, reference)?.entryAngle;
assert.equal(recovered?.method, "projected_rim_height");
assert.ok(Math.abs(recovered.degrees - Math.atan2(380, 400) * 180 / Math.PI) < 1);
assert.equal(browserFlightMetrics(undefined, 100, 60, false, recovered).entry_angle_deg, recovered.degrees);
assert.equal(browserFlightMetrics(undefined, 140, 60, false, recovered).entry_angle_deg, null);
assert.equal(assessBrowserFlight(interrupted.map((row) => ({ ...row, rim: null })), 100, 60), undefined);
assert.equal(assessBrowserFlight(syntheticRows.slice(0, 5), 100, 60, seed, reference), undefined);

async function exampleOutcome(filename, selectRows = (rows) => rows) {
  const overlay = JSON.parse(await readFile(new URL(`../examples/pose-data/${filename}.mp4.json`, import.meta.url), "utf8"));
  const [release] = browserFlightReleases(overlay, "normal");
  return assessBrowserFlight(selectRows(overlay.ball_frames), release.releaseFrame, overlay.fps, release.trace)?.outcome;
}

const rimOut = await exampleOutcome("70b413a5-8796-119b-f09d-a60370eff456_1280x720");
assert.equal(rimOut?.outcome, "miss");
assert.equal(rimOut?.source, "observed");
const hiddenRim = await exampleOutcome("70b413a5-8796-119b-f09d-a60370eff456_1280x720",
  (rows) => rows.map((row) => ({ ...row, rim: null })));
assert.equal(hiddenRim, undefined);
const trackedMake = await exampleOutcome("9d07df92-9175-9d5f-0b91-5ded80044c3e_1280x720");
assert.equal(trackedMake?.outcome, "make");
assert.equal(trackedMake?.source, "observed");
const rebound = await exampleOutcome("5927dc9e-af89-0ed3-ab1f-8a0acdfdf7be_1280x720");
assert.equal(rebound?.outcome, "miss");
assert.equal(rebound?.source, "predicted");

const screenshotExample = JSON.parse(await readFile(new URL(
  "../examples/pose-data/5927dc9e-af89-0ed3-ab1f-8a0acdfdf7be_1280x720.mp4.json",
  import.meta.url,
), "utf8"));
for (const mode of ["fast", "normal", "deep"]) {
  const [release] = browserFlightReleases(screenshotExample, mode);
  const mechanics = browserTemporalMechanics(screenshotExample, release.releaseTime, release.shooterTrackId, release.releaseArm);
  assert.ok(Math.abs(mechanics.elbow_extension_angle_deg - 161) < 1);
  assert.ok(mechanics.follow_through_duration_ms > 400);
  assert.equal(mechanics.follow_through_truncated, true);
}

const confirmedMake = { ...shot, evidence: { ...shot.evidence, pose_track_id: "shooter-one" } };
const unreviewed = { ...confirmedMake, id: 2, outcome: "review" };
const predicted = { ...confirmedMake, id: 3, outcome: "miss", evidence: {
  ...confirmedMake.evidence, outcome_assessment: rebound,
} };
const predictionSummary = browserShotReview("outcome", [confirmedMake, predicted, unreviewed], "free_throw").summary;
assert.equal(predictionSummary.observed_ft_pct, 100);
assert.equal(predictionSummary.predicted_misses, 1);
assert.equal(predictionSummary.review, 1);
const forecast = browserShotReview("forecast", [confirmedMake, unreviewed], "free_throw");
assert.equal(forecast.summary.observed_ft_pct, 100);
assert.equal(forecast.summary.predicted_ft_pct, null);
assert.equal(forecast.shots[1].evidence.predicted_ft_pct, undefined);
const legacy = { ...confirmedMake, evidence: {
  ...confirmedMake.evidence, predicted_ft_pct: 67, prediction_status: "confirmed_attempt_estimate", prediction_sample_size: 1,
} };
const migrated = browserShotReview("legacy", [legacy], "free_throw");
assert.equal(migrated.summary.observed_ft_pct, 100);
assert.equal(migrated.shots[0].evidence.predicted_ft_pct, undefined);
assert.equal(migrated.shots[0].evidence.prediction_sample_size, undefined);
assert.equal(browserShotReview("forecast", [unreviewed], "free_throw").summary.predicted_ft_pct, null);
assert.equal(browserShotReview("forecast", [confirmedMake], "jump_shot").summary.predicted_ft_pct, null);
console.log("Rim checks, projected flight, incomplete evidence, release pose, and observed FT% passed");
