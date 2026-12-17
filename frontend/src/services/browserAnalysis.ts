import type {
  AnalysisSession,
  BrowserBallFrame,
  BrowserPoseFrame,
  BrowserPoseOverlay,
  ProcessingMode,
  PoseKeypoint,
  ShotAnalysis,
  ShotMode,
} from "../domain/analysisTypes";
import { browserSamplingPlan } from "../domain/analysisModes";
import { browserReleasePose, browserShotMotion, browserTemporalMechanics, BROWSER_MOTION_WINDOW_FLAG, VISIBLE_FORM_REVIEW_FLAG } from "../domain/browserPose";
import { browserFlightReleases } from "../domain/browserShotFlight";
import { trackPoseDetections } from "../domain/browserPoseDetections";
import { assessBrowserFlight, browserFlightMetrics, fitBrowserBallFlight, INSUFFICIENT_OUTCOME, type BrowserFlightAssessment } from "../domain/browserShotMetrics";
import { browserRimReference, measureRimPixels } from "../domain/browserRim";
import type { BrowserFlightRelease } from "../domain/browserShotFlight";
import { previousDrills, rememberDrills } from "./coachingHistory";
import { browserShotEndFrame, browserShotReview } from "../domain/shotReview";

export type BrowserAnalysisProgress = (progress: number, stage: string) => void;

type BrowserSource = File | string;

export const BROWSER_ANALYSIS_VERSION = "browser-motion-7";

const VIDEO_READ_ERROR = "This browser couldn’t read the video · Try an H.264 MP4 or use the downloaded app";
const VIDEO_FRAME_ERROR = "This browser couldn’t load a video frame · Try again with an H.264 MP4 or use the downloaded app";

function makeId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `browser-${crypto.randomUUID()}`;
  return `browser-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function waitForVideoEvent(
  video: HTMLVideoElement,
  event: "loadedmetadata" | "loadeddata" | "seeked",
  signal: AbortSignal,
  ready: () => boolean,
  start?: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(event, finish);
      video.removeEventListener("error", fail);
      signal.removeEventListener("abort", abort);
    };
    const finish = () => {
      if (!ready()) return;
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error(event === "loadedmetadata" ? VIDEO_READ_ERROR : VIDEO_FRAME_ERROR));
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    const timeout = window.setTimeout(fail, event === "seeked" ? 5_000 : 12_000);
    video.addEventListener(event, finish);
    video.addEventListener("error", fail, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    if (video.error) {
      fail();
      return;
    }
    try {
      if (start) start();
      else finish();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function hasDecodedFrame(video: HTMLVideoElement) {
  return !video.error && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
}

async function seekVideo(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const target = clamp(time, 0, Math.max(0, video.duration - 0.03));
  const atTarget = () => hasDecodedFrame(video) && Math.abs(video.currentTime - target) < 0.02;
  if (!atTarget()) {
    await waitForVideoEvent(video, "seeked", signal, atTarget, () => { video.currentTime = target; });
  }
  return video.currentTime;
}

function frameDifference(previous: Uint8ClampedArray | null, current: Uint8ClampedArray) {
  if (!previous || previous.length !== current.length) return 0;
  let total = 0;
  const stride = 4 * 4;
  for (let index = 0; index < current.length; index += stride) {
    total += Math.abs(current[index] - previous[index]);
    total += Math.abs(current[index + 1] - previous[index + 1]);
    total += Math.abs(current[index + 2] - previous[index + 2]);
  }
  return total / ((current.length / stride) * 3 * 255);
}

async function loadPoseOverlay(filename: string, signal: AbortSignal): Promise<BrowserPoseOverlay | undefined> {
  try {
    const url = new URL(`examples/pose-data/${encodeURIComponent(filename)}.json?v=4`, document.baseURI);
    const response = await fetch(url, { signal });
    if (!response.ok) return undefined;
    const raw = (await response.json()) as Partial<BrowserPoseOverlay>;
    signal.throwIfAborted();
    if (!Array.isArray(raw.frames) || !raw.frames.length) return undefined;
    const frames: BrowserPoseFrame[] = raw.frames
      .filter((item): item is BrowserPoseFrame => {
        if (!item || typeof item !== "object") return false;
        const candidate = item as BrowserPoseFrame;
        return Number.isFinite(candidate.frame) && Array.isArray(candidate.keypoints) && candidate.keypoints.length >= 17;
      })
      .map((item) => {
        const candidate = item as BrowserPoseFrame;
        const box = Array.isArray(candidate.box) && candidate.box.length === 4
          && candidate.box.every(Number.isFinite)
          ? candidate.box.map(Number) as [number, number, number, number]
          : undefined;
        return {
          frame: Math.max(0, Math.round(item.frame)),
          confidence: Number.isFinite(item.confidence) ? item.confidence : 0,
          keypoints: item.keypoints.map((point) => [Number(point[0]), Number(point[1]), Number(point[2])] as PoseKeypoint),
          ...(typeof candidate.track_id === "string" ? { track_id: candidate.track_id } : {}),
          ...(box ? { box } : {}),
        };
      })
      .filter((item) => item.keypoints.every((point) => point.every(Number.isFinite)));
    if (!frames.length) return undefined;
    const observation = (value: unknown): value is [number, number, number] =>
      Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
    const ballFrames: BrowserBallFrame[] | undefined = Array.isArray(raw.ball_frames) ? raw.ball_frames
      .filter((row) => row && Number.isSafeInteger(row.frame) && row.frame >= 0 && Array.isArray(row.balls))
      .map((row) => ({
        frame: row.frame,
        balls: row.balls.filter(observation),
        rim: observation(row.rim) ? row.rim : null,
        rim_width_px: typeof row.rim_width_px === "number" && Number.isFinite(row.rim_width_px) && row.rim_width_px > 0
          ? row.rim_width_px : undefined,
      }))
      .sort((a, b) => a.frame - b.frame) : undefined;
    return {
      width: Number.isFinite(raw.width) ? Number(raw.width) : 1280,
      height: Number.isFinite(raw.height) ? Number(raw.height) : 720,
      fps: Number.isFinite(raw.fps) && Number(raw.fps) > 0 ? Number(raw.fps) : 30,
      stride: Number.isSafeInteger(raw.stride) && Number(raw.stride) > 0 ? raw.stride : undefined,
      frames,
      ball_frames: ballFrames,
    };
  } catch {
    signal.throwIfAborted();
    // Examples without a usable track still support motion review.
    return undefined;
  }
}

const RIM_FRAME_CHECKS = { fast: 5, normal: 8, deep: 12 } as const;

async function measureExampleFlights(
  video: HTMLVideoElement,
  overlay: BrowserPoseOverlay,
  releases: BrowserFlightRelease[],
  mode: ProcessingMode,
  signal: AbortSignal,
) {
  const rows = overlay.ball_frames;
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!rows?.length) return releases;
  const { fps, width, height } = overlay;
  const sx = video.videoWidth / width;
  const sy = video.videoHeight / height;
  const canCheckRim = context && Number.isFinite(sx) && Number.isFinite(sy) && Math.abs(sx / sy - 1) <= 0.02;
  const measured = [];
  for (const release of releases) {
    const candidates = rows.filter(({ frame, rim, rim_width_px: basketWidth }) => rim && rim[2] >= 0.6
      && basketWidth != null && basketWidth >= 16 && frame >= release.releaseFrame - 0.16 * fps
      && frame <= release.releaseFrame + 1.02 * fps);
    const count = Math.min(candidates.length, RIM_FRAME_CHECKS[mode]);
    const samples = [];
    for (let index = 0; canCheckRim && index < count && count >= 3; index++) {
      const row = candidates[Math.round(index / (count - 1) * (candidates.length - 1))];
      const [rimX, rimY] = row.rim!;
      const basketWidth = row.rim_width_px!;
      const x = Math.floor(rimX - basketWidth * 0.54);
      const y = Math.floor(rimY - basketWidth * 0.55);
      const cropWidth = Math.ceil(basketWidth * 1.08);
      const cropHeight = Math.ceil(basketWidth * 0.51);
      if (x < 0 || y < 0 || x + cropWidth > width || y + cropHeight > height) continue;
      try {
        await seekVideo(video, row.frame / fps, signal);
      } catch {
        signal.throwIfAborted();
        continue;
      }
      context.canvas.width = cropWidth;
      context.canvas.height = cropHeight;
      context.drawImage(video, x * sx, y * sy, cropWidth * sx, cropHeight * sy, 0, 0, cropWidth, cropHeight);
      const rim = measureRimPixels(context.getImageData(0, 0, cropWidth, cropHeight), basketWidth);
      if (rim) samples.push({
        xOffset: (rim.centerX + x - rimX) / basketWidth,
        yOffset: (rim.centerY + y - rimY) / basketWidth,
        widthRatio: rim.width / basketWidth,
      });
    }
    const rim = browserRimReference(samples, count);
    const fit = rim && fitBrowserBallFlight(rows, release.trace, release.releaseFrame, fps, rim, release.uncertaintyFrames);
    const assessment = assessBrowserFlight(rows, release.releaseFrame, fps, release.trace, rim);
    const entryAngle = fit?.entry_angle_deg == null ? assessment?.entryAngle : undefined;
    measured.push({ ...release, fit, entryAngle, outcome: assessment?.outcome });
  }
  return measured;
}

async function scanBallFlights(
  video: HTMLVideoElement,
  attempts: Array<{ frame: number; score: number }>,
  fps: number,
  mode: ProcessingMode,
  signal: AbortSignal,
  onProgress: BrowserAnalysisProgress,
  discoverShots = false,
  detectPose = false,
) {
  const estimates = new Map<number, BrowserFlightAssessment>();
  const samples: BrowserPoseFrame[][] = [];
  // Wrist contact can disappear between sparse samples, especially after a broadcast cut.
  const budget = (detectPose ? { fast: 72, normal: 120, deep: 240 } : { fast: 44, normal: 64, deep: 84 })[mode];
  const targetRate = (detectPose ? { fast: 12, normal: 15, deep: 30 } : { fast: 10, normal: 12, deep: 15 })[mode];
  const stride = Math.max(1, Math.round(fps / targetRate));
  const maxFrame = Math.floor((video.duration - 0.03) * fps);
  const rows = new Map<number, BrowserBallFrame>();
  const ordered = [...new Set([...attempts].sort((a, b) => b.score - a.score).map(({ frame }) => frame))];
  const windows = new Map<number, number[]>();
  const scheduled = new Set<number>();
  // Camera motion can peak a few seconds away from the shot. Short clips
  // fit a full pass within the budget, so do not depend on that peak.
  const scanWholeClip = discoverShots && video.duration <= { fast: 6, normal: 9, deep: 12 }[mode];
  const sampleStride = scanWholeClip ? Math.max(stride, Math.ceil((maxFrame + 1) / budget)) : stride;
  if (scanWholeClip && maxFrame > 0) {
    for (let frame = 0; frame <= maxFrame; frame += sampleStride) scheduled.add(frame);
  }
  for (const [index, frame] of ordered.entries()) {
    if (scanWholeClip) break;
    const start = Math.max(0, frame - Math.ceil(fps * (detectPose ? 1.15 : 0.55)));
    const end = Math.min(maxFrame, frame + Math.ceil(fps * 1.90));
    let frames = [];
    for (let sample = Math.ceil(start / stride) * stride; sample <= end; sample += stride) frames.push(sample);
    const allowance = Math.floor((budget - scheduled.size) / (ordered.length - index));
    if (frames.length > allowance && allowance > 1) {
      const available = frames;
      frames = Array.from({ length: allowance }, (_, slot) => available[Math.round(slot * (available.length - 1) / (allowance - 1))]);
    }
    windows.set(frame, frames);
    for (const sample of frames) scheduled.add(sample);
  }
  if (!scheduled.size || typeof createImageBitmap !== "function") return { estimates };
  let worker: Worker;
  try {
    worker = new Worker(new URL("./ballRim.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return { estimates };
  }
  function request(frame: number, bitmap?: ImageBitmap, crop?: { x: number; y: number }) {
    return new Promise<{ row?: BrowserBallFrame; poses?: BrowserPoseFrame[] }>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        clearTimeout(timeout);
        worker.onmessage = null;
        worker.onerror = null;
      };
      const abort = () => { cleanup(); reject(signal.reason); };
      const fail = (error: unknown) => { cleanup(); reject(error); };
      const timeout = setTimeout(() => fail(new Error("Vision scan timed out")), bitmap ? 15000 : 45000);
      worker.onmessage = ({ data }: MessageEvent<{ row?: BrowserBallFrame; poses?: BrowserPoseFrame[]; error?: string }>) => {
        cleanup();
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = (event) => fail(event.message);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        bitmap?.close();
        abort();
        return;
      }
      worker.postMessage({ frame, bitmap, detectPose, crop }, bitmap ? [bitmap] : []);
    });
  }
  try {
    try {
      onProgress(85, detectPose ? "Loading ball and pose models" : "Loading ball and rim detector");
      await request(0);
      for (const frame of [...scheduled].sort((a, b) => a - b)) {
        await seekVideo(video, frame / fps, signal);
        const bitmap = await createImageBitmap(video);
        const { row, poses } = await request(frame, bitmap);
        if (row) rows.set(frame, row);
        if (poses?.length) samples.push(poses);
        onProgress(86 + Math.round(rows.size / scheduled.size * 8),
          detectPose ? "Tracking the ball and player poses" : "Tracking the ball around the rim");
      }
    } catch {
      signal.throwIfAborted();
      // Retain any detections already collected if the browser loses the worker.
    }
    findFlightEstimates();
    let overlay = poseOverlay(samples);
    // A full frame can shrink a distant or partly occluded player below the
    // pose model's usable resolution. Retry around corroborated ball flights.
    if (detectPose && estimates.size && (!overlay || !browserFlightReleases(overlay, mode).length)) {
      try {
        const cropped = await refinePoses();
        if (cropped && browserFlightReleases(cropped, mode).length) overlay = cropped;
      } catch {
        signal.throwIfAborted();
      }
    }
    return { estimates, overlay };
  } finally {
    worker.terminate();
  }

  function poseOverlay(detections: BrowserPoseFrame[][]): BrowserPoseOverlay | undefined {
    const frames = trackPoseDetections(detections, fps);
    if (frames.length) return {
      width: video.videoWidth, height: video.videoHeight, fps, stride: sampleStride,
      frames, ball_frames: [...rows.values()],
    };
  }

  async function refinePoses() {
    const cropped = new Map<number, BrowserPoseFrame[]>();
    const { videoWidth, videoHeight } = video;
    const width = Math.round(Math.min(videoWidth * 0.8, videoHeight * 0.71));
    const height = Math.round(videoHeight * 0.75);
    const proposals = [...estimates.values()].sort((a, b) => b.entryAngle.ball_samples - a.entryAngle.ball_samples);
    for (const { entryAngle } of proposals.slice(0, mode === "deep" ? 3 : 2)) {
      const start = entryAngle.observed_from_frame;
      const initial = start == null ? undefined : rows.get(start);
      const ball = initial?.balls[0];
      if (start == null || !ball || !initial?.rim) continue;
      const away = Math.sign(ball[0] - initial.rim[0]);
      const x = Math.round(clamp(ball[0] + away * width * 0.16 - width / 2, 0, videoWidth - width));
      const y = Math.round(clamp(ball[1] - height * 0.18, 0, videoHeight - height));
      const from = Math.max(0, Math.floor((start - fps * 1.05) / sampleStride) * sampleStride);
      const to = Math.min(maxFrame, start + fps * 0.55);
      onProgress(94, "Checking shooter pose near release");
      for (let frame = from; frame <= to; frame += sampleStride) {
        await seekVideo(video, frame / fps, signal);
        const { poses } = await request(frame, await createImageBitmap(video, x, y, width, height), { x, y });
        if (poses?.length) cropped.set(frame, poses);
      }
    }
    return poseOverlay([...cropped.entries()].sort(([a], [b]) => a - b).map(([, poses]) => poses));
  }

  function findFlightEstimates() {
    if (scanWholeClip) {
      const observations = [...rows.values()];
      const candidates: BrowserFlightAssessment[] = [];
      for (let frame = 0; frame <= maxFrame; frame += Math.max(1, Math.round(fps * 0.38))) {
        const estimate = assessBrowserFlight(observations, frame, fps);
        if (estimate?.entryAngle.observed_from_frame != null) candidates.push(estimate);
      }
      candidates.sort((a, b) => b.entryAngle.ball_samples - a.entryAngle.ball_samples
        || a.entryAngle.spread_deg - b.entryAngle.spread_deg);
      for (const estimate of candidates) {
        const frame = estimate.entryAngle.observed_from_frame!;
        if ([...estimates.keys()].some((other) => Math.abs(other - frame) < 0.7 * fps)) continue;
        estimates.set(frame, { ...estimate, entryAngle: { ...estimate.entryAngle, release_frame: frame } });
      }
    }
    for (const [release, frames] of windows) {
      const observations = frames.flatMap((frame) => {
        const row = rows.get(frame);
        return row ? [row] : [];
      });
      const estimate = assessBrowserFlight(observations, release, fps);
      if (estimate) estimates.set(release, estimate);
    }
  }
}

function needsBallFlightScan(flight: BrowserFlightRelease) {
  return !flight.outcome || flight.outcome.outcome === "review"
    || (flight.fit?.entry_angle_deg == null && !flight.entryAngle);
}

function mergeBallFlight(flight: BrowserFlightRelease, assessment?: BrowserFlightAssessment) {
  if (!assessment) return flight;
  return {
    ...flight,
    entryAngle: flight.entryAngle ?? assessment.entryAngle,
    outcome: flight.outcome && flight.outcome.outcome !== "review" ? flight.outcome : assessment.outcome,
  };
}

export async function loadExampleFlightReleases(filename: string, source: string, mode: ProcessingMode, signal: AbortSignal) {
  const overlay = await loadPoseOverlay(filename, signal);
  if (!overlay) return undefined;
  const releases = browserFlightReleases(overlay, mode);
  if (!releases.length) return releases;
  const video = document.createElement("video");
  video.preload = "auto";
  try {
    await waitForVideoEvent(video, "loadedmetadata", signal,
      () => video.readyState >= HTMLMediaElement.HAVE_METADATA, () => { video.src = source; });
    await waitForVideoEvent(video, "loadeddata", signal, () => hasDecodedFrame(video));
    const measured = await measureExampleFlights(video, overlay, releases, mode, signal);
    const missing = measured.filter(needsBallFlightScan);
    if (!missing.length) return measured;
    const { estimates } = await scanBallFlights(video, missing.map((flight) => ({
      frame: flight.releaseFrame, score: flight.shooterAssociationConfidence,
    })), overlay.fps, mode, signal, () => undefined);
    return measured.map((flight) => mergeBallFlight(flight, estimates.get(flight.releaseFrame)));
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

function buildShot(
  id: number,
  time: number,
  fps: number,
  score: number,
  frameCount: number,
  shotMode: ShotMode,
  poseOverlay?: BrowserPoseOverlay,
  sceneMotion?: Array<{ time: number; score: number }>,
  flight?: BrowserFlightRelease,
  assessment?: BrowserFlightAssessment,
): ShotAnalysis {
  const sceneEvent = estimateSceneMotionEvents(sceneMotion ?? [], time, fps, frameCount);
  const shooterMotion = flight ?? browserShotMotion(poseOverlay?.ball_frames ? undefined : poseOverlay, time);
  const releaseFrame = Math.min(frameCount - 1, shooterMotion.releaseFrame ?? sceneEvent.release_frame ?? Math.round(time * fps));
  const releaseTime = shooterMotion.releaseTime ?? releaseFrame / fps;
  const hasTrackedPeople = Boolean(poseOverlay?.frames.some((frame) => typeof frame.track_id === "string"));
  const pose = browserReleasePose(poseOverlay, releaseTime, shooterMotion.shooterTrackId);
  const estimate = flight?.entryAngle ?? assessment?.entryAngle;
  const outcome = flight?.outcome ?? assessment?.outcome ?? INSUFFICIENT_OUTCOME;
  const metrics = browserFlightMetrics(flight?.fit, releaseFrame, fps, false, estimate);
  const temporalMechanics = flight && poseOverlay
    ? browserTemporalMechanics(poseOverlay, releaseTime, flight.shooterTrackId, flight.releaseArm)
    : undefined;
  const visibleQuality = pose.evidence.shot_quality ?? 0.62;
  // The hosted pass is intentionally conservative. Motion alone should not
  // make a difficult or poorly formed attempt look certain; static pose data
  // gives the Pages build the same quality signal the local review exposes.
  const confidence = clamp(
    (0.42 + score * 0.55)
      * (0.7 + 0.3 * clamp(pose.evidence.pose_confidence, 0, 1))
      * (0.62 + 0.38 * visibleQuality),
    0.22,
    0.86,
  );
  const flags = [BROWSER_MOTION_WINDOW_FLAG];
  if (visibleQuality < 0.45) flags.push(VISIBLE_FORM_REVIEW_FLAG);
  if (hasTrackedPeople && !shooterMotion.shooterTrackId) flags.push("Shooter needs review · no clear match between the ball and a player");
  if (!poseOverlay) flags.push("Shooter and body motion need pose tracking · scene timing is an estimate");
  const motionEvents = {
    ...sceneEvent,
    motion_start_frame: flight ? flight.motionStartFrame : shooterMotion.motionStartFrame ?? sceneEvent.motion_start_frame,
    motion_start_time: flight ? flight.motionStartTime : shooterMotion.motionStartTime ?? sceneEvent.motion_start_time,
    motion_start_source: shooterMotion.motionStartFrame != null ? "tracked_shooter_pose" as const
      : flight ? undefined : "scene_motion" as const,
    release_frame: releaseFrame,
    release_time: releaseTime,
    timing_source: flight ? "ball_departure" as const
      : shooterMotion.releaseFrame != null ? "tracked_shooter_pose" as const : "scene_motion" as const,
    uncertainty_frames: shooterMotion.uncertaintyFrames ?? sceneEvent.uncertainty_frames,
  };
  return {
    id,
    outcome: outcome.outcome,
    confidence,
    observation_confidence: confidence,
    confidence_label: outcome.outcome === "review" ? "review" : confidence >= 0.84 ? "high" : "medium",
    shot_mode: shotMode,
    release_frame: releaseFrame,
    release_time: releaseTime,
    end_frame: browserShotEndFrame(releaseFrame, fps, frameCount),
    ...metrics,
    form: pose.form,
    flags,
    evidence: {
      observed_ball_frames: flight?.ballChecks ?? 0,
      tracked_frames: flight?.ballSampleFrames ?? Math.max(1, Math.round(fps * 0.8)),
      rim_track_confidence: flight?.fit?.rim_confidence ?? 0,
      ...pose.evidence,
      metric_availability: { ...pose.evidence.metric_availability, ...metrics.metric_availability },
      metric_uncertainty: metrics.metric_uncertainty,
      browser_flight_fit: flight?.fit,
      entry_angle_estimate: estimate,
      browser_release_arm: flight?.releaseArm,
      temporal_mechanics: temporalMechanics,
      shooter_id: shooterMotion.shooterTrackId ?? null,
      pose_track_id: shooterMotion.shooterTrackId,
      shooter_association_confidence: shooterMotion.shooterAssociationConfidence,
      motion_events: motionEvents,
      crossing_frame: outcome.crossing_frame != null && outcome.crossing_frame < frameCount ? outcome.crossing_frame : null,
      outcome_basis: outcome.basis,
      outcome_assessment: outcome,
      shot_type: shotMode === "jump_shot" ? "unknown" : "free_throw",
      statistics_eligibility: {
        status: outcome.source === "observed" && shotMode === "free_throw" ? "eligible" : "review",
        reason: shotMode === "jump_shot" ? "Shot subtype remains undetermined" : outcome.basis,
      },
    },
  };
}

function estimateSceneMotionEvents(
  motion: Array<{ time: number; score: number }>,
  peakTime: number,
  fps: number,
  frameCount: number,
) {
  const peakIndex = motion.reduce((best, item, index) =>
    Math.abs(item.time - peakTime) < Math.abs(motion[best]?.time - peakTime) ? index : best, 0);
  const peak = motion[peakIndex];
  const neighborhood = motion.slice(Math.max(0, peakIndex - 5), peakIndex + 1);
  const baseline = neighborhood.length > 1
    ? Math.min(...neighborhood.slice(0, -1).map((item) => item.score))
    : 0;
  const threshold = baseline + Math.max(0.006, ((peak?.score ?? baseline) - baseline) * 0.34);
  const onset = neighborhood.find((item, index) => item.time < peakTime
    && item.score >= threshold
    && (neighborhood[index + 1]?.score ?? 0) >= threshold * 0.75);
  const releaseFrame = Math.min(frameCount - 1, Math.max(0, Math.round(peakTime * fps)));
  const startTime = onset?.time ?? null;
  return {
    timing_available: true,
    motion_start_frame: startTime == null ? null : Math.min(frameCount - 1, Math.max(0, Math.round(startTime * fps))),
    motion_start_time: startTime,
    release_frame: releaseFrame,
    release_time: peakTime,
    uncertainty_frames: Math.max(1, Math.round(fps * 0.25)),
  };
}

export async function analyzeVideoInBrowser(
  source: BrowserSource,
  filename: string,
  processingMode: ProcessingMode,
  shotMode: ShotMode,
  signal: AbortSignal,
  onProgress: BrowserAnalysisProgress,
): Promise<AnalysisSession> {
  signal.throwIfAborted();
  const sourceUrl = typeof source === "string" ? source : URL.createObjectURL(source);
  const video = document.createElement("video");
  const canvas = document.createElement("canvas");
  let completed = false;
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    onProgress(4, "Loading video");
    await waitForVideoEvent(
      video, "loadedmetadata", signal,
      () => video.readyState >= HTMLMediaElement.HAVE_METADATA,
      () => { video.src = sourceUrl; },
    );
    signal.throwIfAborted();

    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!width || !height) throw new Error("This file doesn’t contain a readable video track · Choose a basketball video");
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(VIDEO_READ_ERROR);
    await waitForVideoEvent(video, "loadeddata", signal, () => hasDecodedFrame(video));
    signal.throwIfAborted();

    let poseOverlay = typeof source === "string" ? await loadPoseOverlay(filename, signal) : undefined;
    const hasPreparedPose = Boolean(poseOverlay);
    const fps = poseOverlay?.fps ?? 30;
    const poseFrameCount = poseOverlay?.frames.reduce((maximum, frame) => Math.max(maximum, frame.frame + 1), 0) ?? 0;
    const frameCount = Math.max(1, Math.round(duration * fps), poseFrameCount);
    const { sampleCount, candidateLimit } = browserSamplingPlan(processingMode, duration);
    canvas.width = Math.min(320, width);
    canvas.height = Math.max(1, Math.round(canvas.width * (height / width)));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Couldn’t start browser frame analysis · Reload or use the downloaded app");
    const motion: Array<{ time: number; score: number; thumbnail: string }> = [];
    let previous: Uint8ClampedArray | null = null;

    for (let index = 0; index < sampleCount; index += 1) {
      const target = duration * (index / Math.max(1, sampleCount - 1));
      const time = await seekVideo(video, target, signal);
      signal.throwIfAborted();
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const score = frameDifference(previous, image.data);
      previous = image.data;
      const thumbnail = canvas.toDataURL("image/jpeg", 0.72);
      motion.push({ time, score, thumbnail });
      onProgress(10 + Math.round(((index + 1) / sampleCount) * 66), `Reading frame ${index + 1} of ${sampleCount}`);
    }

    const scores = motion.map((item) => item.score);
    const mean = scores.reduce((total, score) => total + score, 0) / Math.max(1, scores.length);
    const variance = scores.reduce((total, score) => total + (score - mean) ** 2, 0) / Math.max(1, scores.length);
    const threshold = mean + Math.max(0.012, Math.sqrt(variance) * 0.55);
    const candidates = motion
      .filter((item, index) => {
        const before = motion[index - 1]?.score ?? -1;
        const after = motion[index + 1]?.score ?? -1;
        return item.time > 0.35 && item.time < duration - 0.25 && item.score >= threshold && item.score >= before && item.score >= after;
      })
      .sort((left, right) => right.score - left.score);
    const selected: typeof candidates = [];
    for (const candidate of candidates) {
      if (selected.every((item) => Math.abs(item.time - candidate.time) > 0.9)) selected.push(candidate);
      if (selected.length === candidateLimit) break;
    }
    if (!selected.length) {
      const fallback = motion[Math.floor(motion.length / 2)] ?? { time: duration / 2, score: 0, thumbnail: "" };
      selected.push(fallback);
    }
    selected.sort((left, right) => left.time - right.time);
    onProgress(84, poseOverlay?.ball_frames?.length ? "Checking ball departure and shooter motion" : "Building shot review");
    const releases = poseOverlay ? browserFlightReleases(poseOverlay, processingMode) : [];
    let flightReleases = releases;
    if (poseOverlay && releases.length) {
      onProgress(85, "Checking ball flight against the visible rim");
      flightReleases = await measureExampleFlights(video, poseOverlay, releases, processingMode, signal);
    }
    const ballFlightWindows = flightReleases.length
      ? flightReleases.filter(needsBallFlightScan)
        .map((flight) => ({ frame: flight.releaseFrame, score: flight.shooterAssociationConfidence }))
      : selected.map(({ time, score }) => ({
        frame: estimateSceneMotionEvents(motion, time, fps, frameCount).release_frame,
        score,
      }));
    const scan = ballFlightWindows.length
      ? await scanBallFlights(video, ballFlightWindows, fps, processingMode, signal, onProgress, !flightReleases.length, !poseOverlay)
      : undefined;
    const ballFlights = scan?.estimates;
    flightReleases = flightReleases.map((flight) => mergeBallFlight(flight, ballFlights?.get(flight.releaseFrame)));
    if (!poseOverlay && scan?.overlay) {
      poseOverlay = scan.overlay;
      const liveReleases = browserFlightReleases(poseOverlay, processingMode);
      if (liveReleases.length) {
        onProgress(95, "Checking shooter release and rim measurements");
        flightReleases = await measureExampleFlights(video, poseOverlay, liveReleases, processingMode, signal);
        flightReleases = flightReleases.map((flight) => {
          const assessed = [...(ballFlights?.values() ?? [])].find(({ entryAngle }) =>
            entryAngle.observed_from_frame != null
            && Math.abs(entryAngle.observed_from_frame - flight.releaseFrame) <= fps * 0.24);
          return mergeBallFlight(flight, assessed);
        });
      }
    }
    onProgress(96, "Summarizing shot measurements");
    const reviewWindows = flightReleases.length ? flightReleases.map((flight) => {
      const nearest = motion.reduce((best, sample) =>
        Math.abs(sample.time - flight.releaseTime) < Math.abs(best.time - flight.releaseTime) ? sample : best);
      return { ...nearest, time: flight.releaseTime, flight };
    }) : ballFlights?.size ? [...ballFlights.keys()].sort((a, b) => a - b).map((frame) => {
      const time = frame / fps;
      const nearest = motion.reduce((best, sample) =>
        Math.abs(sample.time - time) < Math.abs(best.time - time) ? sample : best);
      return { ...nearest, time, flight: undefined };
    }) : selected.map((sample) => ({ ...sample, flight: undefined }));
    const shots = reviewWindows.map((item, index) =>
      buildShot(index + 1, item.time, fps, item.flight?.shooterAssociationConfidence ?? item.score,
        frameCount, shotMode, poseOverlay, motion, item.flight, ballFlights?.get(Math.round(item.time * fps))));
    const shooterIds = new Set(shots.map((shot) => shot.evidence.pose_track_id).filter(Boolean));
    const savedOverlay = poseOverlay && {
      ...poseOverlay,
      ball_frames: undefined,
      frames: poseOverlay.frames.some((frame) => frame.track_id)
        ? poseOverlay.frames.filter((frame) => frame.track_id && shooterIds.has(frame.track_id))
        : poseOverlay.frames,
    };
    const sessionId = makeId();
    const coachingHistory = previousDrills();
    const review = browserShotReview(sessionId, shots, shotMode, coachingHistory);
    rememberDrills(review.shots, coachingHistory);
    const session: AnalysisSession = {
      coaching_history: coachingHistory.slice(0, shots.length),
      session: {
        id: sessionId,
        filename,
        created_at: new Date().toISOString(),
        width,
        height,
        fps,
        frame_count: frameCount,
        duration,
        local_only: true,
        source_fps: fps,
        source_frame_count: frameCount,
        timing_preserved: true,
      },
      summary: review.summary,
      analysis_version: BROWSER_ANALYSIS_VERSION,
      models: {
        motion: "ARCade Hoops browser motion pass",
        pose: hasPreparedPose ? "ARCade Hoops prepared pose track" : "YOLO11n-pose ONNX",
        ...(ballFlightWindows.length ? { ball_rim_detector: "E-BARD YOLOv8n ONNX" } : {}),
      },
      processing_mode: processingMode,
      shot_mode: shotMode,
      context: { shot_mode: shotMode },
      quality: {
        tier: "limited",
        score: 0.62,
        orientation: height > width * 1.08 ? "portrait" : width > height * 1.08 ? "landscape" : "square",
        normalized: false,
        rim_coverage: 0,
        pose_coverage: poseOverlay ? clamp(new Set(poseOverlay.frames.map((frame) => frame.frame)).size / Math.max(1, frameCount), 0, 1) : 0,
        model_ball_coverage: 0,
        ball_candidate_coverage: 0,
        camera_motion: clamp(mean * 8, 0, 1),
        messages: [],
      },
      shots: review.shots,
      warnings: [],
      pose_overlay: savedOverlay?.frames.length ? savedOverlay : undefined,
      artifacts: {
        original: sourceUrl,
        source_original: sourceUrl,
        annotated: sourceUrl,
        pose: sourceUrl,
        ...review.shotArtifacts,
        thumbnails: reviewWindows.map((item) => item.thumbnail).filter(Boolean),
      },
    };
    onProgress(100, "Analysis complete");
    signal.throwIfAborted();
    completed = true;
    return session;
  } finally {
    video.removeAttribute("src");
    video.load();
    canvas.width = 0;
    canvas.height = 0;
    if (!completed && typeof source !== "string") URL.revokeObjectURL(sourceUrl);
  }
}
