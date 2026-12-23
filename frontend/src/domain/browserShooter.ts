import type { BrowserPoseFrame, BrowserRimFrame, PoseKeypoint } from "./analysisTypes";
import { median } from "./browserRim.ts";

export interface TimedBalls extends Pick<BrowserRimFrame, "balls"> {
  time: number;
}

export interface ArcRelease {
  trackId: string;
  arm: 0 | 1;
  /** Last pose sample with the ball in the shooter's hands, and the first with it clear of them if the player was still followed. */
  heldFrame: number;
  clearFrame?: number;
  confidence: number;
}

interface HandSample {
  frame: number;
  time: number;
  /** Ball to wrist distance as a share of the player's size. */
  reach: number;
  arm: 0 | 1;
  /** Distance from a wrist to the nearest detected ball, on the arc or not. */
  holding: number;
}

/** Ball to wrist distance, as a share of the player's size, while the ball is still in the hand. */
const IN_HAND = 0.17;

function playerSize(pose: BrowserPoseFrame) {
  const [, top, , bottom] = pose.box!;
  // Raised arms stretch the box, so prefer the torso when it is visible.
  const torsos = [0, 1].flatMap((side) => {
    const shoulder = pose.keypoints[5 + side];
    const hip = pose.keypoints[11 + side];
    return shoulder?.[2] >= 0.35 && hip?.[2] >= 0.35 ? [Math.hypot(shoulder[0] - hip[0], shoulder[1] - hip[1]) * 2.6] : [];
  });
  return Math.max((bottom - top) * 0.6, ...torsos);
}

/**
 * Trace a measured shot back to the hands it left. The arc into the hoop fixes
 * where the ball had to be, so this works for shots from any height and does
 * not depend on seeing every frame of the release.
 */
export function releaseFromArc(
  poses: BrowserPoseFrame[],
  rows: TimedBalls[],
  fps: number,
  crossingTime: number,
  ballAt: (time: number) => { x: number; y: number; hoopWidth: number } | null,
): ArcRelease | undefined {
  const tracks = new Map<string, HandSample[]>();
  for (const pose of poses) {
    const time = pose.frame / fps;
    if (!pose.track_id || !pose.box || pose.confidence < 0.2 || time < crossingTime - 2 || time > crossingTime - 0.3) continue;
    const arc = ballAt(time);
    if (!arc) continue;
    const size = playerSize(pose);
    const seen = rows.reduce<TimedBalls | undefined>((best, row) =>
      Math.abs(row.time - time) <= 0.02 && (!best || Math.abs(row.time - time) < Math.abs(best.time - time)) ? row : best, undefined)?.balls ?? [];
    // Use the detected ball when it is on the arc. Behind the hands, only the arc knows where it is.
    const offArc = (ball: readonly number[]) => Math.hypot(ball[0] - arc.x, ball[1] - arc.y);
    const onArc = seen.filter((ball) => offArc(ball) <= arc.hoopWidth * 0.8)
      .reduce<readonly number[] | undefined>((best, ball) => !best || offArc(ball) < offArc(best) ? ball : best, undefined);
    let closest: HandSample | undefined;
    let holding = Infinity;
    for (const arm of [0, 1] as const) {
      const wrist = pose.keypoints[9 + arm];
      if (!wrist || wrist[2] < 0.3) continue;
      const to = (x: number, y: number) => Math.hypot(x - wrist[0], y - wrist[1]) / size;
      for (const ball of seen) holding = Math.min(holding, to(ball[0], ball[1]));
      const reach = onArc ? to(onArc[0], onArc[1]) : to(arc.x, arc.y);
      if (!closest || reach < closest.reach) closest = { frame: pose.frame, time, reach, arm, holding };
    }
    if (closest) closest.holding = holding;
    if (!closest) continue;
    const samples = tracks.get(pose.track_id);
    if (samples) samples.push(closest);
    else tracks.set(pose.track_id, [closest]);
  }
  const candidates = [...tracks].flatMap(([trackId, samples]) => {
    samples.sort((a, b) => a.frame - b.frame);
    const nearest = samples.reduce((a, b) => b.reach < a.reach ? b : a);
    if (nearest.reach > IN_HAND * 1.6) return [];
    let last = samples.indexOf(nearest);
    while (samples[last + 1] && samples[last + 1].reach <= IN_HAND && samples[last + 1].time - samples[last].time <= 0.2) last++;
    const held = samples[last];
    // Another player's hand can cross the arc in the picture. The shooter also had the ball before it.
    const before = samples.filter((sample) => sample.time <= held.time + 0.01 && sample.time >= held.time - 0.5);
    const carried = before.filter((sample) => sample.holding <= 0.24).length / before.length;
    return [{ trackId, held, clear: samples[last + 1], reach: nearest.reach, carried, cost: nearest.reach - carried * 0.12 }];
  }).sort((a, b) => a.cost - b.cost);
  const [best, rival] = candidates;
  // Leave the skeleton off rather than guess between two equally likely players.
  if (!best || (rival && rival.cost - best.cost < 0.02)) return undefined;
  return {
    trackId: best.trackId,
    arm: best.held.arm,
    heldFrame: best.held.frame,
    clearFrame: best.clear && best.clear.time - best.held.time <= 0.25 ? best.clear.frame : undefined,
    confidence: Math.min(0.9, Math.max(0.4, 0.95 - best.cost * 1.6 - (rival && rival.cost - best.cost < 0.05 ? 0.2 : 0))),
  };
}

/** Blend the pose samples on either side of a moment, so a skeleton follows fast arms between samples. */
export function blendPoses(before: BrowserPoseFrame, after: BrowserPoseFrame, frame: number): BrowserPoseFrame {
  const share = after.frame === before.frame ? 0 : (frame - before.frame) / (after.frame - before.frame);
  const mix = (a: number, b: number) => a + (b - a) * share;
  const nearest = share < 0.5 ? before : after;
  return {
    ...nearest,
    frame,
    box: before.box && after.box
      ? before.box.map((edge, index) => mix(edge, after.box![index])) as BrowserPoseFrame["box"] : nearest.box,
    keypoints: nearest.keypoints.map((joint, index): PoseKeypoint => {
      const [a, b] = [before.keypoints[index], after.keypoints[index]];
      return a?.[2] >= 0.16 && b?.[2] >= 0.16 ? [mix(a[0], b[0]), mix(a[1], b[1]), Math.min(a[2], b[2])] : joint;
    }),
  };
}

/** Ball to wrist distance at the moment the fingertips let go: a hand's length plus half a ball. */
const LETTING_GO = 0.155;

/**
 * Narrow a release down with closely spaced ball samples. A released ball pulls
 * away from the hand at a steady speed, so trace that back to the fingertips.
 * Judging by distance alone would depend on where the wrist was drawn.
 */
export function refineRelease(poses: BrowserPoseFrame[], rows: TimedBalls[], fps: number, trackId: string, releaseTime: number) {
  const track = poses.filter((pose) => pose.track_id === trackId && pose.box
    && Math.abs(pose.frame / fps - releaseTime) <= 0.7).sort((a, b) => a.frame - b.frame);
  if (track.length < 3) return undefined;
  const size = median(track.map(playerSize));
  const reaches = rows.flatMap(({ time, balls }) => {
    if (Math.abs(time - releaseTime) > 0.45 || !balls.length) return [];
    const frame = time * fps;
    const before = [...track].reverse().find((pose) => pose.frame <= frame + 0.01);
    const after = track.find((pose) => pose.frame >= frame - 0.01);
    if (!before || !after || (after.frame - before.frame) / fps > 0.2) return [];
    const wrists = blendPoses(before, after, frame).keypoints.slice(9, 11).filter((wrist) => wrist[2] >= 0.3);
    if (!wrists.length) return [];
    return [{ time, reach: Math.min(...balls.flatMap((ball) => wrists.map((wrist) => Math.hypot(ball[0] - wrist[0], ball[1] - wrist[1])))) / size }];
  }).sort((a, b) => a.time - b.time);
  for (let index = 0; index + 2 < reaches.length; index++) {
    const leaving = reaches.slice(index, index + 3);
    const speeds = [0, 1].map((i) => (leaving[i + 1].reach - leaving[i].reach) / (leaving[i + 1].time - leaving[i].time));
    if (leaving[2].time - leaving[0].time > 0.18 || Math.min(...speeds) < 1.4 || leaving[0].reach < LETTING_GO || leaving[0].reach > 0.75) continue;
    const speed = (leaving[2].reach - leaving[0].reach) / (leaving[2].time - leaving[0].time);
    const time = leaving[0].time - (leaving[0].reach - LETTING_GO) / speed;
    if (Math.abs(time - releaseTime) > 0.3) return undefined;
    return { frame: Math.round(time * fps), uncertaintyFrames: Math.max(1, Math.round(fps / 40)) };
  }
  return undefined;
}

/**
 * Times when a ball shot upward. Used when no hoop is in view, so a clip of
 * someone's form still finds its releases.
 */
export function findBallLaunches(rows: TimedBalls[]) {
  const launches: Array<{ time: number; speed: number }> = [];
  rows.forEach((row, index) => {
    let speed = 0;
    for (const next of rows.slice(index + 1, index + 4)) {
      const gap = next.time - row.time;
      if (gap <= 0 || gap > 0.36) break;
      for (const [x, y, confidence, width] of row.balls) for (const [nextX, nextY, nextConfidence, nextWidth] of next.balls) {
        if (Math.min(confidence, nextConfidence) < 0.2 || Math.abs(nextWidth / width - 1) > 0.4) continue;
        const rise = (y - nextY) / width;
        if (rise >= 1 && Math.abs(nextX - x) / width <= rise * 2.5) speed = Math.max(speed, rise / gap);
      }
    }
    if (speed >= 8) launches.push({ time: row.time, speed });
  });
  const groups: Array<{ time: number; speed: number }> = [];
  for (const launch of launches) {
    const last = groups[groups.length - 1];
    if (!last || launch.time - last.time > 0.9) groups.push(launch);
    else last.speed = Math.max(last.speed, launch.speed);
  }
  return groups;
}
