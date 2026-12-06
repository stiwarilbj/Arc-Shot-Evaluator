import type { BrowserBallFrame, BrowserBallObservation, BrowserFlightFit, BrowserPoseFrame, BrowserPoseOverlay, EntryAngleEstimate, ProcessingMode, ShotOutcomeAssessment } from "./analysisTypes";
import type { FlightObservation } from "./browserShotMetrics.ts";
import { browserPoseMotionStart } from "./browserPose.ts";

export interface BrowserFlightRelease {
  shooterTrackId: string;
  shooterAssociationConfidence: number;
  releaseFrame: number;
  releaseTime: number;
  motionStartFrame: number | null;
  motionStartTime: number | null;
  uncertaintyFrames: number;
  ballChecks: number;
  ballSampleFrames: number;
  releaseArm: 0 | 1;
  trace: FlightObservation[];
  fit?: BrowserFlightFit;
  entryAngle?: EntryAngleEstimate;
  outcome?: ShotOutcomeAssessment;
}

interface LaunchCandidate {
  trackId: string;
  frame: number;
  firstFlightFrame: number;
  ballChecks: number;
  lastFlightFrame: number;
  observedContact: boolean;
  arm: 0 | 1;
  trace: FlightObservation[];
  score: number;
}

const FLIGHT_CHECKS = { fast: 2, normal: 3, deep: 4 } as const;

function distance(a: readonly number[], b: readonly number[]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function launchPose(pose: BrowserPoseFrame, ball: BrowserBallObservation, maxDistance = 0.17) {
  if (!pose.box || !pose.track_id || pose.confidence < 0.45) return null;
  // Raising the arms expands the box. Use torso length when it is visible.
  const boxHeight = pose.box[3] - pose.box[1];
  let closest: { trackId: string; scale: number; contact: number; wrist: number[]; arm: 0 | 1 } | null = null;
  for (const arm of [0, 1] as const) {
    const shoulder = pose.keypoints[5 + arm];
    const wrist = pose.keypoints[9 + arm];
    if (!shoulder || !wrist || shoulder[2] < 0.35 || wrist[2] < 0.35) continue;
    if (wrist[1] > shoulder[1] + boxHeight * 0.035 || ball[1] > shoulder[1] + boxHeight * 0.035) continue;
    const hip = pose.keypoints[11 + arm];
    const scale = hip?.[2] >= 0.35 ? Math.max(boxHeight * 0.75, distance(shoulder, hip) * 2.6) : boxHeight;
    const contact = distance(ball, wrist) / scale;
    if (contact <= maxDistance && (!closest || contact < closest.contact)) closest = { trackId: pose.track_id, scale, contact, wrist, arm };
  }
  return closest;
}

function rimDirection(rim: BrowserBallObservation | null, ball: BrowserBallObservation, end: BrowserBallObservation, scale: number) {
  const rimDx = rim ? (rim[0] - ball[0]) / scale : 0;
  return Math.abs(rimDx) > 0.25 ? Math.sign(rimDx) * (end[0] - ball[0]) / scale : 0;
}

function ballClearOfHands(ball: BrowserBallObservation, pose: BrowserPoseFrame | undefined, distanceThreshold: number) {
  return pose?.keypoints.slice(9, 11).every((wrist) => wrist[2] < 0.35 || distance(ball, wrist) >= distanceThreshold);
}

function traceFlight(
  start: FlightObservation,
  flight: BrowserBallFrame[],
  first: FlightObservation,
  scale: number,
  fps: number,
) {
  const dt = (first.frame - start.frame) / fps;
  const vx = (first.ball[0] - start.ball[0]) / dt;
  const vy = (first.ball[1] - start.ball[1]) / dt;
  const trace = [first];
  let previous = first;
  for (const row of flight) {
    if (row.frame <= first.frame) continue;
    const elapsed = (row.frame - start.frame) / fps;
    const step = (row.frame - previous.frame) / fps;
    if (step > 0.26) break;
    const expected = [start.ball[0] + vx * elapsed, start.ball[1] + vy * elapsed];
    const tolerance = scale * (0.115 + 1.15 * elapsed);
    const next = row.balls
      .filter((ball) => ball[1] < previous.ball[1] + scale * 0.025 && distance(ball, expected) <= tolerance)
      .sort((a, b) => distance(a, expected) - distance(b, expected))[0];
    if (!next) continue;
    previous = { frame: row.frame, ball: next };
    trace.push(previous);
  }
  return trace;
}

function findLaunches(
  posesByFrame: Map<number, BrowserPoseFrame[]>,
  rows: BrowserBallFrame[],
  index: number,
  fps: number,
  stride: number,
  minimumChecks: number,
) {
  const row = rows[index];
  const flight: BrowserBallFrame[] = [];
  for (let next = index + 1; next < rows.length && rows[next].frame <= row.frame + fps * 0.45; next += 1) {
    flight.push(rows[next]);
  }
  if (flight.length < minimumChecks - 1) return [];
  const launches: LaunchCandidate[] = [];
  for (const ball of row.balls) for (const pose of posesByFrame.get(row.frame) ?? []) {
    const launch = launchPose(pose, ball);
    if (!launch) continue;
    const { scale, trackId, contact, wrist } = launch;
    for (const next of flight) {
      if (next.frame - row.frame > fps * 0.21) break;
      for (const airborne of next.balls) {
        if (ball[1] - airborne[1] < scale * 0.09 || distance(airborne, wrist) < scale * 0.20) continue;
        const nextPose = posesByFrame.get(next.frame)?.find((sample) => sample.track_id === trackId);
        if (ballClearOfHands(airborne, nextPose, scale * 0.145) === false) continue;
        const trace = traceFlight({ frame: row.frame, ball }, flight, { frame: next.frame, ball: airborne }, scale, fps);
        if (trace.length < minimumChecks) continue;
        const end = trace[trace.length - 1].ball;
        const rise = (ball[1] - end[1]) / scale;
        if (rise < 0.26 || distance(ball, end) < scale * 0.35) continue;
        const rim = row.rim ?? next.rim;
        const direction = rimDirection(rim, ball, end, scale);
        if (direction < -0.08 || rimDirection(rim, ball, airborne, scale) < -0.025) continue;
        const flightConfidence = trace.reduce((sum, hit) => sum + hit.ball[2], ball[2]) / (trace.length + 1);
        const score = 0.30 * (1 - contact / 0.17) + 0.23 * flightConfidence
          + 0.17 * Math.min(1, rise / 0.65) + 0.14 * Math.min(1, trace.length / 4)
          + 0.10 * Math.min(1, Math.max(0, direction)) + 0.06 * pose.confidence;
        launches.push({
          trackId, frame: row.frame, firstFlightFrame: next.frame, ballChecks: trace.length + 1,
          lastFlightFrame: trace[trace.length - 1].frame, observedContact: true, score, arm: launch.arm, trace,
        });
      }
    }
  }

  // The hands often hide the ball at release. When several rising detections
  // agree, project their initial path back over at most 0.25 seconds and look
  // for a raised wrist still on that path.
  for (const ball of row.balls) for (const next of flight) {
    const dt = next.frame - row.frame;
    if (dt > stride * 2) break;
    for (const airborne of next.balls) {
      const dx = (airborne[0] - ball[0]) / dt;
      const dy = (airborne[1] - ball[1]) / dt;
      if (dy >= 0) continue;
      const rim = row.rim ?? next.rim;
      for (let gap = stride; gap <= fps * 0.25; gap += stride) {
        const frame = row.frame - gap;
        const projected: BrowserBallObservation = [ball[0] - dx * gap, ball[1] - dy * gap, ball[2]];
        for (const pose of posesByFrame.get(frame) ?? []) {
          const launch = launchPose(pose, projected, 0.23);
          if (!launch || distance(ball, launch.wrist) < launch.scale * 0.16) continue;
          const firstPose = posesByFrame.get(row.frame)?.find((sample) => sample.track_id === launch.trackId);
          if (ballClearOfHands(ball, firstPose, launch.scale * 0.145) === false) continue;
          const { trackId, scale, contact } = launch;
          const trace = traceFlight({ frame: row.frame, ball }, flight, { frame: next.frame, ball: airborne }, scale, fps);
          if (trace.length + 1 < Math.max(3, minimumChecks)) continue;
          const end = trace[trace.length - 1].ball;
          const rise = (projected[1] - end[1]) / scale;
          if (rise < 0.40 || (ball[1] - airborne[1]) / scale < 0.055) continue;
          const direction = rimDirection(rim, projected, end, scale);
          if (direction < -0.08 || rimDirection(rim, ball, airborne, scale) < -0.025) continue;
          const flowConfidence = trace.reduce((sum, hit) => sum + hit.ball[2], ball[2]) / (trace.length + 1);
          const score = 0.22 * (1 - contact / 0.23) + 0.21 * flowConfidence + 0.12 * Math.min(1, rise / 0.65)
            + 0.15 * Math.min(1, (trace.length + 1) / 4) + 0.09 * Math.min(1, Math.max(0, direction)) + 0.06 * pose.confidence;
          launches.push({
            trackId, frame, firstFlightFrame: row.frame, ballChecks: trace.length + 1,
            lastFlightFrame: trace[trace.length - 1].frame, observedContact: false, score, arm: launch.arm, trace: [{ frame: row.frame, ball }, ...trace],
          });
        }
      }
    }
  }
  return launches;
}

/** Find launches across the clip without relying on how much the scene moves. */
export function browserFlightReleases(overlay: BrowserPoseOverlay, mode: ProcessingMode): BrowserFlightRelease[] {
  const rows = overlay.ball_frames;
  if (!rows?.length) return [];
  const posesByFrame = new Map<number, BrowserPoseFrame[]>();
  for (const pose of overlay.frames) {
    const poses = posesByFrame.get(pose.frame);
    if (poses) poses.push(pose);
    else posesByFrame.set(pose.frame, [pose]);
  }
  const { fps, stride = Math.max(1, Math.round(overlay.fps / 12)) } = overlay;
  const launches = rows.flatMap((row, index) =>
    findLaunches(posesByFrame, rows, index, fps, stride, FLIGHT_CHECKS[mode]))
    .filter(({ score }) => score >= 0.53)
    .sort((a, b) => b.score - a.score || a.frame - b.frame);
  const releases: BrowserFlightRelease[] = [];
  for (const best of launches) {
    if (releases.some(({ releaseFrame }) => Math.abs(releaseFrame - best.frame) < fps * 0.9)) continue;
    const rival = launches.find((candidate) =>
      candidate.trackId !== best.trackId && Math.abs(candidate.frame - best.frame) <= fps * 0.25);
    if (rival && best.score - rival.score < 0.055) continue;
    const observed = launches.filter((candidate) => candidate.observedContact && candidate.trackId === best.trackId
      && Math.abs(candidate.firstFlightFrame - best.firstFlightFrame) <= stride
      && Math.abs(candidate.frame - best.frame) <= stride * 2)
      .sort((a, b) => a.firstFlightFrame - b.firstFlightFrame || b.frame - a.frame)[0];
    const projected = observed ? undefined : launches.find((candidate) => candidate.trackId === best.trackId
      && candidate.firstFlightFrame === best.firstFlightFrame && candidate.frame === best.firstFlightFrame - stride
      && candidate.score >= best.score - 0.04);
    const launch = observed ?? projected ?? best;
    const releaseFrame = Math.round((launch.frame + launch.firstFlightFrame) / 2);
    const motionStartFrame = browserPoseMotionStart(overlay, launch.trackId, releaseFrame);
    releases.push({
      shooterTrackId: best.trackId,
      shooterAssociationConfidence: Math.min(0.95, best.score),
      releaseFrame,
      releaseTime: releaseFrame / fps,
      motionStartFrame,
      motionStartTime: motionStartFrame == null ? null : motionStartFrame / fps,
      uncertaintyFrames: Math.max(stride, launch.firstFlightFrame - releaseFrame),
      ballChecks: launch.ballChecks,
      releaseArm: launch.arm,
      trace: launch.trace,
      ballSampleFrames: Math.round((launch.lastFlightFrame - launch.frame) / stride) + 1,
    });
  }
  return releases.sort((a, b) => a.releaseFrame - b.releaseFrame);
}
