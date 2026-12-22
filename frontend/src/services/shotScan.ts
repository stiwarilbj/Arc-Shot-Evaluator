import type { BrowserPoseFrame, BrowserPoseOverlay, BrowserRimFrame, ProcessingMode } from "../domain/analysisTypes";
import { browserScanPlan } from "../domain/analysisModes";
import { trackPoseDetections } from "../domain/browserPoseDetections";
import { findRimArrivals, RIM_LOOKS, rimWindows, watchRim, type RimWatchFrame } from "../domain/browserRimWatch";
import { blendPoses, findBallLaunches } from "../domain/browserShooter";
import { ballFramesFromRim, findBrowserShots, rimWatchFrames, type BrowserShot } from "../domain/browserShots";
import type { DetectorInput, DetectorReply } from "./detectorProtocol";
import type { DecodedFrame, FrameRegion, VideoFrameReader } from "./videoFrames";
import { detectorInput, VisionPool } from "./visionPool";

export type ScanProgress = (share: number, stage: string) => void;

export interface ScanTarget {
  reader: VideoFrameReader;
  width: number;
  height: number;
  duration: number;
  fps: number;
  signal: AbortSignal;
}

/** Cuts in the reference clips change the picture by 0.24 or more. Arena camera flashes stay below 0.19. */
const CAMERA_CUT_DIFFERENCE = 0.21;
/** Seconds of player movement to follow around the moment a ball reaches the rim. */
const POSE_WINDOW = { before: 2.3, after: 0.5 };
/** Shots leave the hand about this long before they reach the rim. Fine timing needs the ball in every frame here. */
const RELEASE_WINDOW = { before: 1.25, after: -0.45 };

const frameTime = (frame: number, fps: number) => (frame + 0.5) / fps;

/** Keep several frames in flight so the detectors never wait for the decoder. */
async function detectFrames(
  { reader, fps, signal }: ScanTarget,
  pool: VisionPool,
  frames: number[],
  inputs: (decoded: DecodedFrame, frame: number, requested: number) => Array<{ ball?: DetectorInput; pose?: DetectorInput }>,
  receive: (frame: number, reply: DetectorReply, requested: number) => void,
  onFrame?: (done: number) => void,
) {
  const inFlight = new Set<Promise<void>>();
  let failure: { error: unknown } | undefined;
  let done = 0;
  await reader.read(frames.map((frame) => frameTime(frame, fps)), async (decoded) => {
    if (failure) throw failure.error;
    signal.throwIfAborted();
    const frame = Math.round(decoded.time * fps);
    // Uneven frame rates can show a neighbor of the frame that was asked for.
    const requested = Math.floor(decoded.requested * fps);
    for (const wanted of inputs(decoded, frame, requested)) {
      const task = pool.detect(frame, wanted).then((reply) => receive(frame, reply, requested),
        (error: unknown) => { failure ??= { error }; }).finally(() => inFlight.delete(task));
      inFlight.add(task);
      if (inFlight.size >= pool.depth) await Promise.race(inFlight);
    }
    onFrame?.(++done);
  });
  await Promise.all(inFlight);
  signal.throwIfAborted();
  if (failure) throw failure.error;
}

function cutDetector() {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 54;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let previous: Uint8ClampedArray | undefined;
  /** How much the picture changed since the last frame, from 0 to 1. */
  return (decoded: DecodedFrame, { width, height }: ScanTarget) => {
    if (!context) return 0;
    decoded.draw(context, { x: 0, y: 0, width, height }, 96, 54);
    const { data } = context.getImageData(0, 0, 96, 54);
    let total = 0;
    if (previous) for (let i = 0; i < data.length; i += 4) {
      total += Math.abs((data[i] - previous[i]) * 0.299 + (data[i + 1] - previous[i + 1]) * 0.587 + (data[i + 2] - previous[i + 2]) * 0.114);
    }
    previous = data;
    return total / (96 * 54 * 255);
  };
}

/** A pan can change as much as a cut between distant samples, so check the frames in between. */
async function confirmCuts(target: ScanTarget, gaps: Array<[number, number]>) {
  const cuts: number[] = [];
  for (const [from, to] of gaps) {
    const difference = cutDetector();
    let first = true;
    await target.reader.read(Array.from({ length: to - from + 1 }, (_, i) => frameTime(from + i, target.fps)), (decoded) => {
      const change = difference(decoded, target);
      if (!first && change >= CAMERA_CUT_DIFFERENCE) cuts.push(Math.round(decoded.time * target.fps));
      first = false;
    });
  }
  return cuts;
}

/** Frames on a shared grid, so passes can reuse each other's results. */
function gridFrames(start: number, end: number, stride: number) {
  const frames: number[] = [];
  for (let frame = Math.ceil(Math.max(0, start) / stride) * stride; frame <= end; frame += stride) frames.push(frame);
  return frames;
}

function trackPoses(samples: Map<number, BrowserPoseFrame[]>, cuts: number[], fps: number) {
  const ordered = [...samples].sort(([a], [b]) => a - b);
  const edges = [0, ...cuts, Infinity];
  // Nobody can be followed through a camera cut, so number the players again after each one.
  return edges.slice(0, -1).flatMap((start, scene) =>
    trackPoseDetections(ordered.filter(([frame]) => frame >= start && frame < edges[scene + 1]).map(([, poses]) => poses), fps)
      .map((pose) => ({ ...pose, track_id: `${pose.track_id}-${scene + 1}` })));
}

/** Find the ball, hoop, and players in a video that has no prepared data. */
export async function scanVideo(target: ScanTarget, mode: ProcessingMode, onProgress: ScanProgress): Promise<BrowserPoseOverlay> {
  const { width, height, duration, fps, signal } = target;
  const plan = browserScanPlan(mode, fps, duration);
  const lastFrame = Math.max(0, Math.floor(duration * fps) - 1);
  const whole: FrameRegion = { x: 0, y: 0, width, height };
  const rows = new Map<number, BrowserRimFrame>();
  const samples = new Map<number, BrowserPoseFrame[]>();

  onProgress(0, "Loading ball and pose models");
  let pool: VisionPool;
  try {
    pool = await VisionPool.start({ ball: true, pose: true }, signal);
  } catch {
    signal.throwIfAborted();
    throw new Error("The ball and pose models couldn’t load · Check your connection and try again");
  }
  try {
    const readBall = async (frames: number[], from: number, to: number, stage: string) => {
      const missing = frames.filter((frame) => !rows.has(frame));
      await detectFrames(target, pool, missing, (decoded) => [{ ball: detectorInput(decoded, whole) }],
        (frame, { ball }) => { if (ball) rows.set(frame, { frame, ...ball }); },
        (done) => onProgress(from + (to - from) * done / missing.length, stage));
    };
    const ordered = () => [...rows.values()].sort((a, b) => a.frame - b.frame);
    const watched = (frames: BrowserRimFrame[] = ordered()): RimWatchFrame[] => rimWatchFrames(frames, fps);

    // Look through the whole video for a ball near a hoop.
    const difference = cutDetector();
    const changes: Array<[number, number]> = [];
    let previousFrame: number | undefined;
    const search = gridFrames(0, lastFrame, plan.searchStride);
    await detectFrames(target, pool, search, (decoded, frame) => {
      if (difference(decoded, target) >= CAMERA_CUT_DIFFERENCE && previousFrame !== undefined) changes.push([previousFrame, frame]);
      previousFrame = frame;
      return [{ ball: detectorInput(decoded, whole) }];
    }, (frame, { ball }) => { if (ball) rows.set(frame, { frame, ...ball }); },
    (done) => onProgress(0.08 + 0.42 * done / search.length, "Looking for shots"));
    const cuts = await confirmCuts(target, changes);
    const cutTimes = cuts.map((frame) => frame / fps);

    // Look closely each time the ball gets there.
    const searched = watched();
    const arrivals = findRimArrivals(searched);
    const launches = findBallLaunches(searched);
    for (let look = 0; look < RIM_LOOKS; look++) {
      const frames = new Set(rimWindows(look, arrivals, watched(), fps, cutTimes).flatMap(({ start, end }) =>
        gridFrames(start * fps, Math.min(lastFrame, end * fps), plan.rimStride)));
      // Most of the watching happens in the first look.
      const from = look ? 0.6 + 0.02 * (look - 1) : 0.5;
      await readBall([...frames].sort((a, b) => a - b), from, look ? from + 0.02 : 0.6, "Following the ball at the rim");
    }
    const arcs = watchRim(watched(), fps, cutTimes);

    // Follow the players around each release. Knowing the arc shows where to look closely.
    const regions = new Map<number, FrameRegion | "ball">();
    const addWindow = (start: number, end: number, region: FrameRegion) => {
      for (const frame of gridFrames(start * fps, Math.min(lastFrame, end * fps), plan.poseStride)) {
        if (!regions.has(frame)) regions.set(frame, region);
      }
    };
    const addBallWindow = (start: number, end: number) => {
      for (const frame of gridFrames(start * fps, Math.min(lastFrame, end * fps), plan.rimStride)) {
        if (!regions.has(frame) && !rows.has(frame)) regions.set(frame, "ball");
      }
    };
    for (const { result } of arcs) {
      const { crossingTime } = result.approach;
      const cut = Math.max(-Infinity, ...cutTimes.filter((time) => time <= crossingTime));
      const cutInFlight = cut > crossingTime - 1.05;
      const nextCut = Math.min(Infinity, ...cutTimes.filter((time) => time > crossingTime));
      const release = cutInFlight ? null : result.ballAt(crossingTime - 0.95);
      const earliest = cutInFlight ? Math.max(-Infinity, ...cutTimes.filter((time) => time < cut)) : cut;
      addWindow(Math.max(earliest, crossingTime - POSE_WINDOW.before),
        Math.min(nextCut, crossingTime + POSE_WINDOW.after) - 1 / fps, release ? shooterRegion(release, width, height) : whole);
      addBallWindow(crossingTime - RELEASE_WINDOW.before, crossingTime + RELEASE_WINDOW.after);
    }
    if (!arcs.length) {
      // No hoop in view, such as a clip of someone's form. Check each time the ball shot upward.
      const budget = { fast: 90, normal: 150, deep: 300 }[mode];
      for (const { time } of launches.sort((a, b) => b.speed - a.speed)) {
        if (regions.size >= budget) break;
        addWindow(time - 1.3, time + 1, whole);
        addBallWindow(time - 0.4, time + 0.4);
      }
    }
    const readPoses = async (wanted: Map<number, FrameRegion | "ball">, from: number, to: number) => {
      await detectFrames(target, pool, [...wanted.keys()].sort((a, b) => a - b), (decoded, frame, requested) => {
        const region = wanted.get(requested);
        return region ? [{
          ...(region === "ball" ? {} : { pose: detectorInput(decoded, region) }),
          ...(rows.has(frame) ? {} : { ball: detectorInput(decoded, whole) }),
        }] : [];
      }, (frame, { ball, poses }) => {
        if (ball) rows.set(frame, { frame, ...ball });
        if (poses) samples.set(frame, poses);
      }, (done) => onProgress(from + (to - from) * done / wanted.size, "Tracking the shooter’s pose"));
    };
    await readPoses(regions, 0.66, 0.94);

    const build = (): BrowserPoseOverlay => {
      const found = ordered();
      return {
        width, height, fps, stride: plan.rimStride * 2, frames: trackPoses(samples, cuts, fps),
        ball_frames: ballFramesFromRim(found, fps), rim_frames: found, cuts,
      };
    };
    const overlay = build();
    // If the close-up missed the shooter, look again at the whole picture.
    const retry = new Map<number, FrameRegion>();
    for (const { release, rim } of findBrowserShots(overlay, mode)) {
      if (release.shooterTrackId || !rim) continue;
      const { crossingTime } = rim.result.approach;
      for (const [frame, region] of regions) {
        if (region !== whole && region !== "ball" && Math.abs(frame / fps - crossingTime + 1) <= 1.5) retry.set(frame, whole);
      }
    }
    if (!retry.size) return overlay;
    await readPoses(retry, 0.94, 1);
    return build();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.message.includes(" · ")) throw error;
    throw new Error("The video scan stopped early · Close other tabs and try again, or use the downloaded app");
  } finally {
    pool.close();
  }
}

/** A square around the player, sized from the hoop so the pose model sees them large. */
function shooterRegion(ball: { x: number; y: number; hoopWidth: number }, width: number, height: number): FrameRegion {
  const size = ball.hoopWidth * 10;
  const fit = (start: number, limit: number) => {
    const length = Math.min(limit, size);
    return { start: Math.round(Math.min(Math.max(0, start), limit - length)), length: Math.round(length) };
  };
  const horizontal = fit(ball.x - size / 2, width);
  const vertical = fit(ball.y - size * 0.32, height);
  return { x: horizontal.start, y: vertical.start, width: horizontal.length, height: vertical.length };
}

/** Room around the player, as a multiple of their height. The pose model reads arms best at about this size. */
const CLOSE_VIEWS = [{ room: 2, mirrored: false }, { room: 2.5, mirrored: true }];

/**
 * Follow each shooter's body closely through the release: thirty poses a second,
 * each averaged from two views. Only accepts a detection that lines up with the
 * player already being followed.
 */
export async function refineShooterPoses(
  target: ScanTarget, overlay: BrowserPoseOverlay, shots: BrowserShot[], onProgress: ScanProgress,
): Promise<BrowserPoseOverlay> {
  const { width, height, fps, signal } = target;
  const stride = Math.max(1, Math.round(fps / 30));
  const wanted = new Map<number, { trackId: string; expected: BrowserPoseFrame }>();
  for (const { release: { shooterTrackId: trackId, time } } of shots) {
    if (!trackId) continue;
    const track = overlay.frames.filter((pose) => pose.track_id === trackId && pose.box).sort((a, b) => a.frame - b.frame);
    for (const frame of gridFrames((time - 0.7) * fps, (time + 0.8) * fps, stride)) {
      const before = [...track].reverse().find((pose) => pose.frame <= frame);
      const after = track.find((pose) => pose.frame >= frame);
      if (!before || !after || (after.frame - before.frame) / fps > 0.25) continue;
      wanted.set(frame, { trackId, expected: blendPoses(before, after, frame) });
    }
  }
  if (!wanted.size) return overlay;
  onProgress(0, "Loading the pose model");
  const pool = await VisionPool.start({ ball: false, pose: true }, signal);
  const found = new Map<number, { trackId: string; expected: BrowserPoseFrame; views: BrowserPoseFrame[] }>();
  try {
    await detectFrames(target, pool, [...wanted.keys()].sort((a, b) => a - b), (decoded, _, requested) => {
      const box = wanted.get(requested)?.expected.box;
      return box ? CLOSE_VIEWS.map(({ room, mirrored }) =>
        ({ pose: detectorInput(decoded, playerRegion(box, room, width, height), mirrored) })) : [];
    }, (frame, { poses }, requested) => {
      const item = wanted.get(requested);
      const match = item && poses && closestPose(poses, item.expected, 0.09);
      if (!item || !match) return;
      const views = found.get(frame)?.views ?? [];
      found.set(frame, { ...item, views: [...views, match] });
    }, (done) => onProgress(0.1 + 0.9 * done / wanted.size, "Refining the shooter’s pose"));
  } finally {
    pool.close();
  }
  const refined = new Map([...found].map(([frame, { trackId, expected, views }]) => {
    const [first, second] = views;
    const pose = second && closestPose([second], first, 0.06) ? averagePoses(first, second) : closestPose(views, expected, Infinity)!;
    return [`${trackId}/${frame}`, { ...pose, frame, track_id: trackId }];
  }));
  const frames = overlay.frames.filter((pose) => !refined.has(`${pose.track_id}/${pose.frame}`));
  return { ...overlay, frames: [...frames, ...refined.values()].sort((a, b) => a.frame - b.frame) };
}

function playerRegion([left, top, right, bottom]: NonNullable<BrowserPoseFrame["box"]>, room: number, width: number, height: number): FrameRegion {
  const size = Math.max(right - left, bottom - top) * room;
  const fit = (center: number, limit: number) => {
    const length = Math.round(Math.min(limit, size));
    return { start: Math.round(Math.min(Math.max(0, center - length / 2), limit - length)), length };
  };
  const horizontal = fit((left + right) / 2, width);
  const vertical = fit((top + bottom) / 2, height);
  return { x: horizontal.start, y: vertical.start, width: horizontal.length, height: vertical.length };
}

/** The pose whose shoulders, hips, and knees sit closest to where the player should be. */
function closestPose(poses: BrowserPoseFrame[], expected: BrowserPoseFrame, limit: number) {
  const size = expected.box![3] - expected.box![1];
  const distance = (pose: BrowserPoseFrame) => {
    const gaps = [5, 6, 11, 12, 13, 14].flatMap((index) => {
      const [a, b] = [pose.keypoints[index], expected.keypoints[index]];
      return a?.[2] >= 0.3 && b?.[2] >= 0.3 ? [Math.hypot(a[0] - b[0], a[1] - b[1]) / size] : [];
    });
    return gaps.length >= 3 ? gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length : Infinity;
  };
  const best = poses.reduce<BrowserPoseFrame | undefined>((a, b) => !a || distance(b) < distance(a) ? b : a, undefined);
  return best && distance(best) <= limit ? best : undefined;
}

function averagePoses(first: BrowserPoseFrame, second: BrowserPoseFrame): BrowserPoseFrame {
  return {
    ...first,
    confidence: (first.confidence + second.confidence) / 2,
    box: first.box && second.box ? first.box.map((edge, index) => (edge + second.box![index]) / 2) as BrowserPoseFrame["box"] : first.box,
    keypoints: first.keypoints.map(([x, y, confidence], index) => {
      const [otherX, otherY, otherConfidence] = second.keypoints[index];
      // Lean on whichever view saw the joint more clearly.
      const share = otherConfidence / Math.max(1e-6, confidence + otherConfidence);
      return [x + (otherX - x) * share, y + (otherY - y) * share, (confidence + otherConfidence) / 2];
    }),
  };
}
