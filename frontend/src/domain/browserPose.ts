import type { BrowserPoseFrame, BrowserPoseOverlay, PoseKeypoint, ShotAnalysis } from "./analysisTypes";
import { blendPoses } from "./browserShooter.ts";

export const BROWSER_MOTION_WINDOW_FLAG = "Motion window ready for review";
export const VISIBLE_FORM_REVIEW_FLAG = "Visible form needs review";

type Point = [number, number];

interface PoseMotionSample {
  frame: BrowserPoseFrame;
  time: number;
  handLift: number;
  elbowExtension: number;
  kneeAngle: number | null;
  torsoScale: number;
  relativeJoints: Map<number, Point>;
}

function point(frame: BrowserPoseFrame, index: number): PoseKeypoint | undefined {
  const candidate = frame.keypoints[index];
  return candidate && candidate[2] >= 0.16 ? candidate : undefined;
}

function center(first?: PoseKeypoint, second?: PoseKeypoint): Point | undefined {
  if (first && second) return [(first[0] + second[0]) / 2, (first[1] + second[1]) / 2];
  const only = first ?? second;
  return only ? [only[0], only[1]] : undefined;
}

function angle(first?: PoseKeypoint, middle?: PoseKeypoint, last?: PoseKeypoint) {
  if (!first || !middle || !last) return null;
  const a = [first[0] - middle[0], first[1] - middle[1]];
  const b = [last[0] - middle[0], last[1] - middle[1]];
  const lengths = Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1]);
  if (!lengths) return null;
  const cosine = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / lengths));
  return (Math.acos(cosine) * 180) / Math.PI;
}

export function browserPoseAtTime(
  overlay: BrowserPoseOverlay | undefined,
  time: number,
  trackId?: string,
): BrowserPoseFrame | undefined {
  if (!overlay || !Number.isFinite(overlay.fps) || overlay.fps <= 0 || !Number.isFinite(time) || time < 0) return undefined;
  const frame = time * overlay.fps;
  const stride = overlay.stride && Number.isSafeInteger(overlay.stride) && overlay.stride > 0
    ? overlay.stride
    : Math.max(1, Math.round(overlay.fps / 30));
  const hasTrackedPeople = overlay.frames.some((candidate) => typeof candidate.track_id === "string");
  // Multi-person tracks must be tied to a shooter decision before drawing.
  // Falling back to the first person in a frame was how officials ended up
  // wearing the shot angles in crowded broadcast clips.
  if (hasTrackedPeople && !trackId) return undefined;
  let best: BrowserPoseFrame | undefined;
  let bestDistance = stride / 2;
  for (const candidate of overlay.frames) {
    if (hasTrackedPeople && candidate.track_id !== trackId) continue;
    const nextDistance = Math.abs(candidate.frame - frame);
    if (nextDistance < bestDistance || (nextDistance === bestDistance && (!best || candidate.frame < best.frame))) {
      best = candidate;
      bestDistance = nextDistance;
    }
  }
  return best?.keypoints.some((candidate) => candidate?.[2] >= 0.16) ? best : undefined;
}

/** The pose to draw at a moment, blended between samples so the skeleton keeps up with fast arms. */
export function browserPoseBetween(overlay: BrowserPoseOverlay | undefined, time: number, trackId?: string) {
  const nearest = browserPoseAtTime(overlay, time, trackId);
  if (!overlay || !nearest) return nearest;
  const frame = time * overlay.fps;
  const step = Math.max(overlay.stride ?? 1, overlay.fps * 0.05) * 2.1;
  let before: BrowserPoseFrame | undefined;
  let after: BrowserPoseFrame | undefined;
  for (const pose of overlay.frames) {
    if (pose.track_id !== nearest.track_id) continue;
    if (pose.frame <= frame && (!before || pose.frame > before.frame)) before = pose;
    if (pose.frame >= frame && (!after || pose.frame < after.frame)) after = pose;
  }
  return before && after && after.frame - before.frame <= step ? blendPoses(before, after, frame) : nearest;
}

function motionSample(frame: BrowserPoseFrame, fps: number): PoseMotionSample | undefined {
  const leftShoulder = point(frame, 5);
  const rightShoulder = point(frame, 6);
  const leftHip = point(frame, 11);
  const rightHip = point(frame, 12);
  const shoulderCenter = center(leftShoulder, rightShoulder);
  const hipCenter = center(leftHip, rightHip);
  if (!shoulderCenter || !hipCenter) return undefined;

  const boxHeight = frame.box ? Math.max(1, frame.box[3] - frame.box[1]) : 0;
  const torsoScale = Math.max(16, Math.hypot(hipCenter[0] - shoulderCenter[0], hipCenter[1] - shoulderCenter[1]), boxHeight * 0.25);
  const wrists = [point(frame, 9), point(frame, 10)].filter((candidate): candidate is PoseKeypoint => Boolean(candidate));
  const handLift = wrists.length
    ? Math.max(...wrists.map((wrist) => (shoulderCenter[1] - wrist[1]) / torsoScale))
    : 0;
  const elbowExtension = Math.max(
    angle(leftShoulder, point(frame, 7), point(frame, 9)) ?? 0,
    angle(rightShoulder, point(frame, 8), point(frame, 10)) ?? 0,
  );
  const kneeAngles = [
    angle(leftHip, point(frame, 13), point(frame, 15)),
    angle(rightHip, point(frame, 14), point(frame, 16)),
  ].filter((candidate): candidate is number => candidate != null);
  const kneeAngle = kneeAngles.length ? kneeAngles.reduce((sum, candidate) => sum + candidate, 0) / kneeAngles.length : null;
  const relativeJoints = new Map<number, Point>();
  for (const index of [7, 8, 9, 10]) {
    const candidate = point(frame, index);
    if (candidate) relativeJoints.set(index, [(candidate[0] - shoulderCenter[0]) / torsoScale, (candidate[1] - shoulderCenter[1]) / torsoScale]);
  }
  for (const index of [13, 14, 15, 16]) {
    const candidate = point(frame, index);
    if (candidate) relativeJoints.set(index, [(candidate[0] - hipCenter[0]) / torsoScale, (candidate[1] - hipCenter[1]) / torsoScale]);
  }
  return { frame, time: frame.frame / fps, handLift, elbowExtension, kneeAngle, torsoScale, relativeJoints };
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function mean(values: number[]) {
  return values.length ? values.reduce((sum, candidate) => sum + candidate, 0) / values.length : 0;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function trackSamples(overlay: BrowserPoseOverlay, trackId: string | undefined, eventTime: number) {
  const hasTrackedPeople = overlay.frames.some((candidate) => typeof candidate.track_id === "string");
  return overlay.frames
    .filter((frame) => (!hasTrackedPeople || frame.track_id === trackId)
      && frame.frame / overlay.fps >= eventTime - 1.35
      && frame.frame / overlay.fps <= eventTime + 0.25)
    .map((frame) => motionSample(frame, overlay.fps))
    .filter((candidate): candidate is PoseMotionSample => Boolean(candidate))
    .sort((left, right) => left.frame.frame - right.frame.frame);
}

function armAndLegMovement(first: PoseMotionSample, second: PoseMotionSample) {
  const movement = (indices: number[]) => {
    const distances = indices.flatMap((index) => {
      const a = first.relativeJoints.get(index);
      const b = second.relativeJoints.get(index);
      return a && b ? [Math.hypot(a[0] - b[0], a[1] - b[1])] : [];
    });
    return mean(distances);
  };
  return movement([7, 8, 9, 10]) * 0.75 + movement([13, 14, 15, 16]) * 0.25;
}

function motionStart(samples: PoseMotionSample[], releaseFrame: number, baselineHand: number, baselineKnee: number | null, fps: number, earliestFrame = 0) {
  const throughRelease = samples.filter((sample) => sample.frame.frame < releaseFrame);
  const activities: Array<{ frame: number; value: number }> = [];
  for (let index = 1; index < throughRelease.length; index += 1) {
    const previous = throughRelease[index - 1];
    const current = throughRelease[index];
    if (previous.frame.frame < earliestFrame || (current.frame.frame - previous.frame.frame) / fps > 0.14) continue;
    activities.push({ frame: previous.frame.frame, value: armAndLegMovement(previous, current) });
  }
  const activeThreshold = Math.max(0.045, median(activities.map((item) => item.value)) * 2.2);
  for (let index = 0; index < activities.length; index += 1) {
    const current = activities[index];
    const next = activities[index + 1];
    if (current.value < activeThreshold || !next || next.frame - current.frame > fps * 0.14
      || next.value < activeThreshold * 0.55) continue;
    return current.frame;
  }

  const change = throughRelease.find((sample) => sample.frame.frame >= earliestFrame
    && (sample.handLift >= baselineHand + 0.16
      || (baselineKnee != null && sample.kneeAngle != null && sample.kneeAngle >= baselineKnee + 14)));
  return change?.frame.frame ?? null;
}

/** Estimate the final shooting movement on the player who held the ball. */
export function browserPoseMotionStart(overlay: BrowserPoseOverlay, trackId: string, releaseFrame: number) {
  const samples = trackSamples(overlay, trackId, releaseFrame / overlay.fps);
  const baseline = samples.filter((sample) => sample.frame.frame < releaseFrame - overlay.fps * 0.55);
  if (baseline.length < 2) return null;
  const baselineHand = median(baseline.map((sample) => sample.handLift));
  const knees = baseline.flatMap((sample) => sample.kneeAngle == null ? [] : [sample.kneeAngle]);
  // Preserve a longer baseline, then look for movement close to the launch.
  return motionStart(samples, releaseFrame, baselineHand, knees.length ? median(knees) : null, overlay.fps,
    releaseFrame - overlay.fps * 1.05);
}

function scoreShooterTrack(samples: PoseMotionSample[], eventTime: number, overlay: BrowserPoseOverlay) {
  if (samples.length < 4) return null;
  const before = samples.filter((sample) => sample.time < eventTime - 0.22);
  const baselineSamples = before.length >= 2 ? before : samples.slice(0, Math.max(1, Math.floor(samples.length / 2)));
  const baselineHand = median(baselineSamples.map((sample) => sample.handLift));
  const baselineKnee = median(baselineSamples.flatMap((sample) => sample.kneeAngle == null ? [] : [sample.kneeAngle]));
  const releasePool = samples.filter((sample) => Math.abs(sample.time - eventTime) <= 0.25);
  if (!releasePool.length) return null;
  const releaseScore = (sample: PoseMotionSample) => {
    return sample.handLift * 0.62 + clamp((sample.elbowExtension - 90) / 90, 0, 1) * 0.38;
  };
  const peakReleaseScore = Math.max(...releasePool.map(releaseScore));
  // The pose often stays extended for several frames. When several frames
  // look equally release-like, anchor the estimate to the independent scene
  // motion peak instead of always choosing the first extended frame.
  const release = releasePool.filter((sample) => releaseScore(sample) >= peakReleaseScore - 0.12).reduce((best, sample) => {
    const distanceFromEvent = Math.abs(sample.time - eventTime);
    const bestDistanceFromEvent = Math.abs(best.time - eventTime);
    if (distanceFromEvent !== bestDistanceFromEvent) return distanceFromEvent < bestDistanceFromEvent ? sample : best;
    return releaseScore(sample) > releaseScore(best) ? sample : best;
  });
  const handRise = Math.max(0, release.handLift - baselineHand);
  const kneeDrive = baselineKnee != null && release.kneeAngle != null ? Math.max(0, release.kneeAngle - baselineKnee) : 0;
  const peakMovement = Math.max(0, ...samples.slice(1).map((sample, index) => armAndLegMovement(samples[index], sample)));
  const coverage = clamp(samples.length / Math.max(5, overlay.fps * 0.22), 0, 1);
  const score = clamp(
    clamp((release.handLift - 0.04) / 1.0, 0, 1) * 0.20
      + clamp((handRise - 0.07) / 0.70, 0, 1) * 0.38
      + clamp((release.elbowExtension - 108) / 65, 0, 1) * 0.18
      + clamp(handRise / 0.55, 0, 1) * 0.12
      + clamp(kneeDrive / 38, 0, 1) * 0.07
      + clamp(peakMovement / 0.18, 0, 1) * 0.03
      + coverage * 0.02,
    0,
    1,
  );
  return { score, release, baselineHand, baselineKnee };
}

/** Select the player whose arms and legs move like the shooter around a motion peak. */
export function browserShotMotion(overlay: BrowserPoseOverlay | undefined, eventTime: number) {
  const unavailable = {
    shooterTrackId: undefined as string | undefined,
    shooterAssociationConfidence: 0,
    motionStartFrame: null as number | null,
    releaseFrame: null as number | null,
    motionStartTime: null as number | null,
    releaseTime: null as number | null,
    uncertaintyFrames: null as number | null,
  };
  if (!overlay || !Number.isFinite(overlay.fps) || overlay.fps <= 0) return unavailable;
  const hasTrackedPeople = overlay.frames.some((frame) => typeof frame.track_id === "string");
  const trackIds = hasTrackedPeople
    ? [...new Set(overlay.frames.flatMap((frame) => frame.track_id ? [frame.track_id] : []))]
    : [undefined];
  const ranked = trackIds.flatMap((trackId) => {
    const samples = trackSamples(overlay, trackId, eventTime);
    const score = scoreShooterTrack(samples, eventTime, overlay);
    return score ? [{ trackId, samples, ...score }] : [];
  }).sort((left, right) => right.score - left.score);
  const selected = ranked[0];
  if (!selected || selected.score < 0.24) return unavailable;
  const runnerUp = ranked[1]?.score ?? 0;
  const margin = selected.score - runnerUp;
  if (ranked.length > 1 && runnerUp > 0.24 && margin < 0.035) return unavailable;

  const motionFrame = motionStart(
    selected.samples,
    selected.release.frame.frame,
    selected.baselineHand,
    selected.baselineKnee,
    overlay.fps,
  );
  const uncertaintyFrames = Math.max(
    (overlay.stride && Number.isSafeInteger(overlay.stride) ? overlay.stride : 1) * 2,
    Math.round(overlay.fps * 0.12),
  );
  return {
    shooterTrackId: selected.trackId,
    shooterAssociationConfidence: clamp(0.55 * selected.score + margin * 1.8, 0, 1),
    motionStartFrame: motionFrame,
    releaseFrame: selected.release.frame.frame,
    motionStartTime: motionFrame == null ? null : motionFrame / overlay.fps,
    releaseTime: selected.release.frame.frame / overlay.fps,
    uncertaintyFrames,
  };
}

function formAtPose(pose: BrowserPoseFrame | undefined): ShotAnalysis["form"] {
  if (pose) {
    const sides = [[5, 7, 9, 11, 13, 15], [6, 8, 10, 12, 14, 16]];
    const candidates = sides.map(([shoulder, elbow, wrist, hip, knee, ankle]) => ({
      elbow: angle(point(pose, shoulder), point(pose, elbow), point(pose, wrist)),
      knee: angle(point(pose, hip), point(pose, knee), point(pose, ankle)),
      shoulder: angle(point(pose, elbow), point(pose, shoulder), point(pose, hip)),
      hip: angle(point(pose, shoulder), point(pose, hip), point(pose, knee)),
    })).filter((candidate) => candidate.elbow != null);
    if (candidates.length) return candidates.sort((left, right) => (right.elbow ?? 0) - (left.elbow ?? 0))[0];
  }
  return { elbow: null, knee: null, shoulder: null, hip: null };
}

function rangeQuality(value: number | null, minimum: number, maximum: number) {
  if (value == null) return null;
  if (value >= minimum && value <= maximum) return 1;
  const distance = value < minimum ? minimum - value : value - maximum;
  return Math.max(0, 1 - distance / 70);
}

export function browserReleasePose(overlay: BrowserPoseOverlay | undefined, time: number, trackId?: string) {
  const pose = browserPoseAtTime(overlay, time, trackId);
  const form = formAtPose(pose);
  const values = [
    rangeQuality(form.elbow, 65, 125),
    rangeQuality(form.knee, 125, 195),
    rangeQuality(form.shoulder, 20, 105),
    rangeQuality(form.hip, 125, 205),
  ].filter((value): value is number => value != null);
  const quality = values.length ? values.reduce((total, value) => total + value, 0) / values.length : overlay ? null : 0.62;
  return {
    form,
    evidence: {
      pose_sample_frame: overlay ? pose?.frame ?? null : undefined,
      pose_confidence: pose?.confidence ?? 0,
      shot_quality: quality,
      mechanics_quality: quality,
      metric_availability: {
        elbow: form.elbow != null,
        knee: form.knee != null,
        shoulder: form.shoulder != null,
        hip: form.hip != null,
      },
    },
  };
}

/** Measure the selected shooting arm near release and through the hold. */
export function browserTemporalMechanics(
  overlay: BrowserPoseOverlay,
  releaseTime: number,
  trackId: string,
  arm: 0 | 1,
): NonNullable<ShotAnalysis["evidence"]["temporal_mechanics"]> {
  const samples = overlay.frames.flatMap((pose) => {
    const time = pose.frame / overlay.fps - releaseTime;
    if (pose.track_id !== trackId || time < -0.28 || time > 1.6) return [];
    const [shoulder, elbow, wrist] = [5 + arm, 7 + arm, 9 + arm].map((index) => pose.keypoints[index]);
    if ([shoulder, elbow, wrist].some((joint) => !joint || joint[2] < 0.45)) return [];
    const extension = angle(shoulder, elbow, wrist);
    if (extension == null) return [];
    const upper = Math.hypot(shoulder[0] - elbow[0], shoulder[1] - elbow[1]);
    const lower = Math.hypot(elbow[0] - wrist[0], elbow[1] - wrist[1]);
    if (Math.min(upper, lower) < Math.max(upper, lower) * 0.25) return [];
    const lift = (shoulder[1] - wrist[1]) / (upper + lower);
    return [{ time, extension, lift, hold: Math.min(lift / 0.30, extension / 135) - 1 }];
  }).sort((a, b) => a.time - b.time);
  const cadence = (overlay.stride ?? Math.max(1, Math.round(overlay.fps / 12))) / overlay.fps;
  const maxGap = cadence * 2.1;
  const before = samples.filter((sample) => sample.time <= 0).at(-1);
  const after = samples.find((sample) => sample.time >= 0);
  const bracketed = before && after && after.time - before.time <= maxGap && before.lift >= 0.25 && after.lift >= 0.25;
  const elbowAngle = bracketed
    ? before === after ? before.extension
      : before.extension + (after.extension - before.extension) * (-before.time) / (after.time - before.time)
    : null;
  const nearRelease = samples.filter(({ time }) => time >= -0.18 && time <= 0.22);
  const thresholdCrossing = (left: typeof samples[number], right: typeof samples[number], a: number, b: number) =>
    left.time + (right.time - left.time) * (-a) / (b - a);
  let extensionTime: number | null = null;
  for (let i = 1; i + 1 < nearRelease.length; i++) {
    const [prior, sample, next] = nearRelease.slice(i - 1, i + 2);
    if (sample.time - prior.time > maxGap || next.time - sample.time > maxGap) continue;
    if (sample.lift >= 0.30 && next.lift >= 0.30 && prior.extension < 150 && sample.extension >= 150 && next.extension >= 145) {
      extensionTime = thresholdCrossing(prior, sample, prior.extension - 150, sample.extension - 150);
      break;
    }
  }

  let lastHeld: typeof samples[number] | undefined;
  let loweredTime: number | null = null;
  let heldCount = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    if (sample.time < 0) continue;
    if (lastHeld ? sample.time - lastHeld.time > maxGap : sample.time > cadence * 1.75) break;
    if (sample.hold < 0) {
      if (!lastHeld) continue;
      const next = samples[i + 1];
      if (next && next.time - sample.time <= maxGap && next.hold < 0) {
        loweredTime = thresholdCrossing(lastHeld, sample, lastHeld.hold, sample.hold);
      }
      break;
    }
    heldCount += 1;
    lastHeld = sample;
  }
  const duration = lastHeld && heldCount >= 2 ? Math.round((loweredTime ?? lastHeld.time) * 1000) : null;
  return {
    elbow_extension_angle_deg: elbowAngle,
    elbow_extension_timing_ms: extensionTime != null ? Math.round(extensionTime * 1000) : null,
    follow_through_duration_ms: duration,
    follow_through_truncated: duration != null && loweredTime == null,
  };
}
