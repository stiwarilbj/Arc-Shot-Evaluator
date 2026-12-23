import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { trackPoseDetections, mirrorPose } from "../frontend/src/domain/browserPoseDetections.ts";
import { assessRimWatch, findRimArrivals, RIM_LOOKS, rimWindows, watchRim } from "../frontend/src/domain/browserRimWatch.ts";
import { blendPoses, refineRelease } from "../frontend/src/domain/browserShooter.ts";
import { ballFramesFromRim, findBrowserShots, rimWatchFrames } from "../frontend/src/domain/browserShots.ts";
import { BROWSER_MOTION_WINDOW_FLAG } from "../frontend/src/domain/browserPose.ts";
import { ACTUAL_LABELS, browserShotReview, PREDICTED_LABELS, shotCalls, upgradeBrowserReview } from "../frontend/src/domain/shotReview.ts";

/*
 * What a person sees in each supplied clip. `side` is where the shooter stands
 * at release as a share of the picture width. A `review` result needs the net's
 * pixels, which the prepared data leaves out: the ball drops close to the hoop
 * and only the net shows whether it went through. The app reads those pixels.
 */
const CLIPS = {
  "9d07df92-9175-9d5f-0b91-5ded80044c3e_1280x720": [{ release: 3.05, side: 0.71, predicted: "make", actual: "make" }],
  "70b413a5-8796-119b-f09d-a60370eff456_1280x720": [{ release: 4.18, side: 0.71, predicted: "miss", actual: "miss" }],
  "195d59e5-bee1-0f97-3f5d-25144f1dba0e_1280x720": [{ release: 3.68, side: 0.69, predicted: "make", actual: "review" }],
  "500ed956-1d96-21c6-0901-2444bace171d_1280x720": [{ release: 0.72, side: 0.69, predicted: "make", actual: "make" }],
  "5927dc9e-af89-0ed3-ab1f-8a0acdfdf7be_1280x720": [{ release: 3.58, side: 0.71, predicted: "miss", actual: "miss" }],
  "6780e35b-0ddf-cba1-a979-1c2634c51eea_1280x720": [{ release: 5.12, side: 0.29, predicted: "make", actual: "make" }],
  "a9dbfe7f-11d3-b580-fefc-dc310cdd9e0d_1280x720": [{ release: 3.7, side: 0.7, predicted: "make", actual: "make" }],
  "a090504f-62b8-9820-fb69-58fecfd5fe12_1280x720": [{ release: 3.97, side: 0.31, predicted: "miss", actual: "miss" }],
  "aa7dbd16-c28f-b2a5-9a73-264418c65c4b_1280x720": [{ release: 3.67, side: 0.32, predicted: "make", actual: "make" }],
  "YTDown.com_Shorts_This-free-throw_Media_Sq5yS3L56Ek_001_1080p": [{ release: 10.56, side: 0.82, predicted: "miss", actual: "miss" }],
  "YTDown.com_YouTube_Kevin-Durant-shooting-free-throws_Media_-qySIh0H1Ug_001_720p": [
    { release: 9.8, side: 0.74, predicted: "make", actual: "make" },
  ],
  "YTDown.com_YouTube_LeBron-Jokes-After-Steph-Misses-Free-Thr_Media_welHDbZ0KBY_001_720p": [
    { release: 4.3, side: 0.72, predicted: "make", actual: "review" },
    // The ball leaves the top of the picture before the release, then the camera cuts.
    { release: 21, side: 0.51, tolerance: 0.12, predicted: "make", actual: "make" },
  ],
  "20.0-26.0": [
    { release: 7.12, side: 0.27, predicted: "make", actual: "review" },
    // The clip ends before this ball comes down.
    { release: 29.0, side: 0.28, tolerance: 0.15, predicted: "make", actual: "review" },
  ],
};

const overlays = new Map(await Promise.all(Object.keys(CLIPS).map(async (name) => {
  const url = new URL(`../examples/pose-data/${name}.mp4.json`, import.meta.url);
  return [name, JSON.parse(await readFile(url, "utf8"))];
})));

for (const [name, expected] of Object.entries(CLIPS)) {
  const overlay = overlays.get(name);
  for (const mode of ["fast", "normal", "deep"]) {
    const shots = findBrowserShots(overlay, mode);
    assert.equal(shots.length, expected.length, `${name} (${mode}) has ${expected.length} shot(s), found ${shots.length}`);
    for (const [index, { release, side, tolerance = 0.07, predicted, actual }] of expected.entries()) {
      const shot = shots[index];
      const label = `${name} shot ${index + 1} (${mode})`;
      assert.ok(Math.abs(shot.release.time - release) <= tolerance, `${label} released at ${shot.release.time}, expected ${release}`);
      assert.equal(shot.rim?.result.prediction.outcome, predicted, `${label} prediction`);
      assert.equal(shot.rim.result.actual.outcome, actual, `${label} result`);
      assert.ok(shot.release.shooterTrackId, `${label} follows a player`);
      const pose = overlay.frames.filter(({ track_id }) => track_id === shot.release.shooterTrackId)
        .reduce((a, b) => Math.abs(b.frame - shot.release.frame) < Math.abs(a.frame - shot.release.frame) ? b : a);
      assert.ok(Math.abs((pose.box[0] + pose.box[2]) / 2 / overlay.width - side) < 0.05, `${label} follows the shooter`);
    }
  }
}

// Reading only some frames must not change the answer. Start the search on every
// possible frame, then look closely only where the app would.
const normalise = (shots) => shots.map(({ result }) => [result.prediction.outcome, result.actual.outcome]);
for (const [name, expected] of Object.entries(CLIPS)) {
  if (name === "20.0-26.0") continue; // The ball in this small clip shows in too few frames to drop any.
  const { rim_frames: all, fps, cuts = [] } = overlays.get(name);
  const rows = rimWatchFrames(all, fps);
  const cutTimes = cuts.map((frame) => frame / fps);
  const stride = 4;
  for (let offset = 0; offset < stride; offset++) {
    const seen = new Set(rows.keys().filter((index) => index % stride === offset));
    const read = () => rows.filter((_, index) => seen.has(index));
    const arrivals = findRimArrivals(read());
    for (let look = 0; look < RIM_LOOKS; look++) {
      for (const { start, end } of rimWindows(look, arrivals, read(), fps, cutTimes)) {
        rows.forEach(({ time }, index) => { if (time >= start && time <= end) seen.add(index); });
      }
    }
    assert.deepEqual(normalise(watchRim(read(), fps, cutTimes)), expected.map(({ predicted, actual }) => [predicted, actual]),
      `${name} reads the same when the search starts on frame ${offset}`);
  }
}

// A drawn hoop 60 px wide with a patterned net, and a ball that follows a real arc into it.
const RIM = { x: 500, top: 200, width: 60, height: 50 };
const CROP = { x: 440, y: 180, width: 120, height: 90 };
function court({ aim, after, swing, camera = () => 0 }) {
  return Array.from({ length: 60 }, (_, index) => {
    const time = index / 30;
    const pan = camera(time);
    const t = time - 1;
    const point = t <= 0 ? { x: aim - 6.4 * t * -1, y: 0.12 + 5.4 * t + 7 * t * t } : after(t);
    const ball = point && [RIM.x + pan + point.x * RIM.width, RIM.top + point.y * RIM.width, 0.8, 30];
    const data = new Uint8Array(CROP.width * CROP.height);
    const moving = swing === true ? 0.1 : swing;
    const shift = swing && t > moving ? 6 * Math.cos((t - moving) * 9) : 0;
    for (let row = 0; row < CROP.height; row++) for (let column = 0; column < CROP.width; column++) {
      const x = CROP.x + column - RIM.x;
      const y = CROP.y + row - RIM.top;
      let value = 40 + (column * 3 + row) % 11;
      if (Math.abs(x) <= 30 && Math.abs(y - 7) <= 2) value = 190;
      if (Math.abs(x) < 26 && y > 14 && y < 52) value = (Math.floor((x + shift * (y - 14) / 20) / 4) + Math.floor(y / 4)) % 2 ? 225 : 90;
      if (ball && Math.hypot(CROP.x + pan + column - ball[0], CROP.y + row - ball[1]) < 15) value = 130;
      data[row * CROP.width + column] = value;
    }
    return {
      time, balls: ball ? [ball] : [],
      rim: [RIM.x + pan, RIM.top + RIM.height / 2, 0.9, RIM.width, RIM.height],
      crop: { ...CROP, x: CROP.x + pan, scale: 1, data },
    };
  });
}
const through = (aim) => (t) => t < 0.9 ? { x: aim * 0.4, y: 0.12 + 3 * t + 5 * t * t } : null;
const bounceOut = (t) => t < 0.8 ? { x: 0.35 + 2.2 * t, y: 0 - 3 * t + 7 * t * t } : null;
const dropInFront = (t) => t < 0.35 ? { x: 0.1, y: 0.05 - 2.4 * t + 7 * t * t } : { x: 0.12, y: 0.05 - 2.4 * t + 7 * t * t };
const call = (options) => {
  const { prediction, actual } = assessRimWatch(court(options), 30);
  return [prediction.outcome, actual.outcome];
};
assert.deepEqual(call({ aim: 0.05, after: through(0.05), swing: true }), ["make", "make"], "A swish");
assert.deepEqual(call({ aim: 0.05, after: through(0.05), swing: true, camera: (time) => time * 40 }), ["make", "make"], "A swish while the camera pans");
assert.deepEqual(call({ aim: 0.6, after: bounceOut, swing: false }), ["miss", "miss"], "Off the back of the rim");
assert.deepEqual(call({ aim: 0.05, after: bounceOut, swing: false }), ["make", "miss"], "On target, then rims out");
assert.deepEqual(call({ aim: 0.05, after: dropInFront, swing: false }), ["make", "miss"], "Bounces up, then falls in front of a still net");
const hidden = () => null;
assert.deepEqual(call({ aim: 0.05, after: hidden, swing: true }), ["make", "make"], "The ball is hidden but the net moves");
assert.deepEqual(call({ aim: 0.05, after: hidden, swing: 0.6 }), ["make", "make"], "The ball hangs on the rim out of sight, then drops in");
assert.deepEqual(call({ aim: 0.05, after: hidden, swing: false }), ["make", "miss"], "The ball is hidden and the net never moves");
const read = (frames) => assessRimWatch(frames, 30).actual.outcome;
const hiddenShot = court({ aim: 0.05, after: hidden, swing: false });
assert.equal(read(hiddenShot.filter(({ time }) => time < 1.6)), "review", "The video ends before the ball could have dropped in");
assert.equal(read(hiddenShot.map(({ crop, ...frame }) => frame)), "review", "Neither the ball nor the net can be seen, so the result stays open");
assert.equal(assessRimWatch(court({ aim: 0, after: through(0) }).map((frame) => ({ ...frame, rim: null })), 30), undefined, "No hoop, no call");
assert.equal(assessRimWatch(court({ aim: 0, after: through(0) }).map((frame) => ({ ...frame, balls: [] })), 30), undefined, "No ball, no call");
const parked = court({ aim: 0, after: through(0) }).map((frame) => ({ ...frame, balls: [[RIM.x - 200, RIM.top + 80, 0.9, 30]] }));
assert.deepEqual(watchRim(parked, 30), [], "A ball on a rack is not a shot");

// Splitting each camera view keeps a shot from being matched to a hoop somewhere else in the picture.
const steady = court({ aim: 0.05, after: through(0.05), swing: true });
assert.equal(watchRim(steady, 30, [1.9]).length, 1);
assert.deepEqual(watchRim(steady, 30, [0.97]), [], "Too little of the flight remains after the cut");

// Release timing comes from the ball leaving the hand at a steady speed, wherever the wrist was drawn.
function hand(frame, offset = 0) {
  const keypoints = Array.from({ length: 17 }, () => [300, 400, 0.9]);
  for (const [index, x, y] of [[5, 290, 250], [6, 310, 250], [11, 292, 400], [12, 308, 400], [13, 292, 500], [14, 308, 500], [15, 292, 600], [16, 308, 600]]) keypoints[index] = [x, y, 0.9];
  keypoints[9] = [295 + offset, 150, 0.9];
  keypoints[10] = [305 + offset, 150, 0.9];
  return { frame, track_id: "shooter", confidence: 0.9, box: [250, 180, 350, 620], keypoints };
}
for (const offset of [-15, 0, 15]) {
  const poses = Array.from({ length: 30 }, (_, index) => hand(index * 2, offset));
  const rows = Array.from({ length: 30 }, (_, index) => {
    const time = index / 30;
    const flown = Math.max(0, time - 0.5);
    return { time, balls: [[300 + flown * 700, 100 - flown * 900, 0.9, 30]] };
  });
  const refined = refineRelease(poses, rows, 60, "shooter", 0.55);
  assert.ok(refined && Math.abs(refined.frame / 60 - 0.5) <= 0.06, `Release found at ${refined?.frame / 60} with the wrist ${offset} px off`);
}
assert.equal(refineRelease([hand(0), hand(2), hand(4)], [], 60, "shooter", 0.05), undefined, "No ball, keep the first estimate");
const halfway = blendPoses(hand(0, 0), hand(4, 20), 1);
assert.deepEqual([halfway.frame, halfway.keypoints[9][0]], [1, 300]);

// A mirrored view swaps left and right, so flipping it back must swap them again.
const oneArm = hand(0);
oneArm.keypoints[9] = [200, 150, 0.4];
const flipped = mirrorPose(oneArm, 300);
assert.deepEqual(flipped.keypoints[10], [400, 150, 0.4]);
assert.deepEqual(flipped.box, [250, 180, 350, 620]);
assert.deepEqual(mirrorPose(flipped, 300), oneArm);

// Two players the arc cannot tell apart: report the shot, but draw nobody.
const durant = overlays.get("YTDown.com_YouTube_Kevin-Durant-shooting-free-throws_Media_-qySIh0H1Ug_001_720p");
const [solo] = findBrowserShots(durant, "normal");
const doubled = { ...durant, frames: durant.frames.flatMap((pose) =>
  pose.track_id === solo.release.shooterTrackId ? [pose, { ...pose, track_id: "rival" }] : [pose]) };
const [unclear] = findBrowserShots(doubled, "normal");
assert.equal(unclear.release.shooterTrackId, undefined);
assert.equal(unclear.rim.result.prediction.outcome, "make");

const thinned = ballFramesFromRim(durant.rim_frames, durant.fps);
assert.ok(thinned.every(({ frame }, index) => index === 0 || frame - thinned[index - 1].frame >= 2));
assert.deepEqual(trackPoseDetections([], 30), []);

// The two answers stay separate all the way to the screen.
const prediction = { outcome: "make", basis: "The ball’s path lined up with the hoop.", rim_offset: 0.1, ball_samples: 12 };
const rimmedOut = {
  id: 1, outcome: "miss", release_time: 3.68, release_frame: 221, end_frame: 260, confidence: 0.8, confidence_label: "observed",
  form: {}, flags: [BROWSER_MOTION_WINDOW_FLAG],
  evidence: { shot_prediction: prediction, outcome_basis: "The net stayed still.",
    outcome_assessment: { outcome: "miss", source: "observed", basis: "The net stayed still.", crossing_frame: 278 } },
};
const labels = (shot) => {
  const { predicted, actual } = shotCalls(shot);
  return [PREDICTED_LABELS[predicted.outcome], ACTUAL_LABELS[actual.outcome]];
};
assert.deepEqual(labels(rimmedOut), ["Will go in", "Missed"]);
const reviewed = { ...rimmedOut, outcome: "make", evidence: { ...rimmedOut.evidence, correction: { source: "local_user", fields: ["outcome"] } } };
assert.deepEqual(labels(reviewed), ["Will go in", "Made it"], "A correction changes the result and leaves the prediction alone");
const oldGuess = { ...rimmedOut, evidence: { outcome_assessment: { outcome: "miss", source: "predicted", basis: "Heading short.", crossing_frame: 1 } } };
assert.deepEqual(labels(oldGuess), ["Will miss", "Can’t tell"], "Older reviews stored a guess as the result");
assert.deepEqual(labels({ ...rimmedOut, evidence: {} }), ["No prediction", "Missed"], "Downloaded-app shots have no flight prediction");
const { summary } = browserShotReview("calls", [rimmedOut, { ...reviewed, id: 2 }, { ...oldGuess, id: 3 }], "free_throw");
assert.deepEqual([summary.makes, summary.misses, summary.review, summary.predicted_makes, summary.predicted_misses], [1, 1, 1, 2, 1]);
assert.equal(summary.observed_ft_pct, 50);

// Bringing an older saved example up to date keeps what the reviewer decided.
const session = (shots) => ({ session: { id: "saved", fps: 60, created_at: 1 }, shot_mode: "free_throw", shots, artifacts: {}, summary: {} });
const fresh = { ...session([rimmedOut, { ...rimmedOut, id: 2, release_time: 9, release_frame: 540 }]), session: { id: "fresh", fps: 60, created_at: 2 } };
const manual = { ...rimmedOut, id: 7, outcome: "make", release_time: 6, release_frame: 360, flags: ["Added in browser review"], evidence: {} };
const staleOutcome = { ...rimmedOut, outcome: "make", evidence: { outcome_basis: "Projected", correction: undefined } };
const upgraded = upgradeBrowserReview(session([{ ...reviewed, id: 4 }, manual]), fresh);
assert.equal(upgraded.session.id, "saved");
assert.deepEqual(upgraded.shots.map(({ id, outcome }) => [id, outcome]).sort((a, b) => a[0] - b[0]), [[4, "make"], [7, "make"], [8, "miss"]]);
assert.deepEqual(upgraded.shots.find(({ id }) => id === 4).evidence.shot_prediction, prediction);
const replaced = upgradeBrowserReview(session([staleOutcome]), fresh);
assert.equal(replaced.shots[0].outcome, "miss", "An old automatic result gives way to the new one");

// Older saves listed only the latest edit, so earlier ones are recognized by what they left behind.
const edited = (fields, changes = {}, evidence = {}) => ({ ...rimmedOut, ...changes,
  evidence: { ...rimmedOut.evidence, pose_track_id: "p001", shooter_id: "p001", ...evidence, correction: { source: "local_user", fields } } });
const setOutcome = { outcome_basis: "Outcome set during local review", outcome_assessment: undefined };
const setRelease = { release_frame: 230, release_time: 230 / 60 };
const timedByHand = { motion_events: { release_frame: 230, release_time: 230 / 60, timing_source: "manual_review" } };
const upgrade = (shot) => upgradeBrowserReview(session([shot]), fresh).shots.find(({ id }) => id === shot.id);
const outcomeFirst = edited(["release_frame", "shooter_id"], { outcome: "make", ...setRelease }, { ...setOutcome, ...timedByHand });
const timingFirst = edited(["outcome"], { outcome: "make", ...setRelease }, { ...setOutcome, ...timedByHand, shooter_id: "Alex" });
for (const [name, shot] of Object.entries({ outcomeFirst, timingFirst })) {
  const result = upgrade(shot);
  assert.deepEqual([result.outcome, result.release_frame], ["make", 230], `${name}: both edits survive an upgrade`);
  assert.equal(shotCalls(shot).actual.basis, "You set this result.");
  assert.deepEqual([...result.evidence.correction.fields].sort(), ["outcome", "release_frame", "shooter_id"]);
  assert.deepEqual(upgrade(result).outcome, "make", `${name}: and the next one`);
}
assert.equal(upgrade(timingFirst).evidence.shooter_id, "Alex");
const timingOnly = upgrade(edited(["release_frame"], { outcome: "make", ...setRelease }, timedByHand));
assert.deepEqual([timingOnly.outcome, timingOnly.release_frame], ["miss", 230], "A result nobody corrected still updates");
const addedThenTimed = upgrade({ ...manual, release_time: 230 / 60, release_frame: 230,
  evidence: { outcome_basis: "Added manually in browser review", correction: { source: "local_user", fields: ["release_frame"] } } });
assert.deepEqual([addedThenTimed.outcome, addedThenTimed.release_frame], ["make", 230], "An attempt added by hand keeps its result");

console.log("Predicted and actual results, shooters, and releases match all 13 supplied clips. Drawn makes, rim-outs, hidden balls, and saved reviews passed");
