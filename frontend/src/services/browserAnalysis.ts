import type {
  AnalysisSession,
  BrowserBallFrame,
  BrowserFlightFit,
  BrowserPoseFrame,
  BrowserPoseOverlay,
  BrowserRimFrame,
  EntryAngleEstimate,
  ProcessingMode,
  PoseKeypoint,
  ShotAnalysis,
  ShotMode,
} from "../domain/analysisTypes";
import { browserReleasePose, browserTemporalMechanics, BROWSER_MOTION_WINDOW_FLAG, VISIBLE_FORM_REVIEW_FLAG } from "../domain/browserPose";
import { browserRimReference, measureRimPixels } from "../domain/browserRim";
import { assessRimWatch, NO_PREDICTION, NOT_OBSERVED, type RimWatchCrop, type RimWatchResult } from "../domain/browserRimWatch";
import { browserFlightMetrics, estimateEntryAngle, fitBrowserBallFlight } from "../domain/browserShotMetrics";
import { ballFramesFromRim, findBrowserShots, type BrowserShot } from "../domain/browserShots";
import { browserShotEndFrame, browserShotReview } from "../domain/shotReview";
import { previousDrills, rememberDrills } from "./coachingHistory";
import { refineShooterPoses, scanVideo, type ScanTarget } from "./shotScan";
import { loadVideo, openVideoFrames, type VideoFrameReader } from "./videoFrames";

export type BrowserAnalysisProgress = (progress: number, stage: string) => void;

type BrowserSource = File | string;

export const BROWSER_ANALYSIS_VERSION = "browser-motion-8";

function makeId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `browser-${crypto.randomUUID()}`;
  return `browser-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

async function loadPoseOverlay(filename: string, signal: AbortSignal): Promise<BrowserPoseOverlay | undefined> {
  try {
    const url = new URL(`examples/pose-data/${encodeURIComponent(filename)}.json?v=5`, document.baseURI);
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
    const numbers = (value: unknown, length: number) =>
      Array.isArray(value) && value.length === length && value.every(Number.isFinite);
    const rimFrames = Array.isArray(raw.rim_frames) ? raw.rim_frames
      .filter((row) => row && Number.isSafeInteger(row.frame) && row.frame >= 0 && Array.isArray(row.balls))
      .map((row): BrowserRimFrame => ({
        frame: row.frame, balls: row.balls.filter((ball) => numbers(ball, 4)), rim: numbers(row.rim, 5) ? row.rim : null,
      }))
      .sort((a, b) => a.frame - b.frame) : undefined;
    return {
      width: Number.isFinite(raw.width) ? Number(raw.width) : 1280,
      height: Number.isFinite(raw.height) ? Number(raw.height) : 720,
      fps: Number.isFinite(raw.fps) && Number(raw.fps) > 0 ? Number(raw.fps) : 30,
      stride: Number.isSafeInteger(raw.stride) && Number(raw.stride) > 0 ? raw.stride : undefined,
      frames,
      ball_frames: ballFrames,
      rim_frames: rimFrames,
      cuts: Array.isArray(raw.cuts) ? raw.cuts.filter((frame) => Number.isSafeInteger(frame) && frame > 0) : [],
    };
  } catch {
    signal.throwIfAborted();
    // Examples without a usable track still support motion review.
    return undefined;
  }
}

const RIM_FRAME_CHECKS = { fast: 5, normal: 8, deep: 12 } as const;

/** Measure the rim itself, whose known width sets the scale for launch speed and height. */
async function measureRim(target: ScanTarget, rows: BrowserBallFrame[], releaseFrame: number, mode: ProcessingMode) {
  const { reader, width, height, fps, signal } = target;
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const candidates = rows.filter(({ frame, rim, rim_width_px: basketWidth }) => rim && rim[2] >= 0.6
    && basketWidth != null && basketWidth >= 16 && frame >= releaseFrame - 0.16 * fps
    && frame <= releaseFrame + 1.02 * fps);
  const count = Math.min(candidates.length, RIM_FRAME_CHECKS[mode]);
  if (!context || count < 3) return undefined;
  const checks = new Map(Array.from({ length: count }, (_, index) => {
    const row = candidates[Math.round(index / (count - 1) * (candidates.length - 1))];
    return [row.frame, row];
  }));
  const samples: Parameters<typeof browserRimReference>[0] = [];
  await reader.read([...checks.keys()].map((frame) => (frame + 0.5) / fps), (decoded) => {
    signal.throwIfAborted();
    const row = checks.get(Math.floor(decoded.requested * fps));
    if (!row) return;
    const [rimX, rimY] = row.rim!;
    const basketWidth = row.rim_width_px!;
    const x = Math.floor(rimX - basketWidth * 0.54);
    const y = Math.floor(rimY - basketWidth * 0.55);
    const cropWidth = Math.ceil(basketWidth * 1.08);
    const cropHeight = Math.ceil(basketWidth * 0.51);
    if (x < 0 || y < 0 || x + cropWidth > width || y + cropHeight > height) return;
    context.canvas.width = cropWidth;
    context.canvas.height = cropHeight;
    decoded.draw(context, { x, y, width: cropWidth, height: cropHeight }, cropWidth, cropHeight);
    const rim = measureRimPixels(context.getImageData(0, 0, cropWidth, cropHeight), basketWidth);
    if (rim) samples.push({
      xOffset: (rim.centerX + x - rimX) / basketWidth,
      yOffset: (rim.centerY + y - rimY) / basketWidth,
      widthRatio: rim.width / basketWidth,
    });
  });
  return browserRimReference(samples, count);
}

const CROP_PIXELS_PER_HOOP = 40;

/** Look at the net itself, before and after the ball gets there, and read the result again. */
async function readNet({ reader, width, height, fps, signal }: ScanTarget, { rim }: BrowserShot) {
  if (!rim) return undefined;
  const { crossingTime } = rim.result.approach;
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const wanted = rim.frames.filter(({ time }) => time >= crossingTime - 0.6 && time <= crossingTime + 1.2);
  const hoops = rim.frames.flatMap(({ time, rim: hoop }) => hoop ? [{ time, hoop }] : []);
  if (!context || !wanted.length || !hoops.length) return rim.result;
  const crops = new Map<number, RimWatchCrop>();
  await reader.read(wanted.map(({ time }) => time + 0.5 / fps), (decoded) => {
    signal.throwIfAborted();
    const { hoop } = hoops.reduce((a, b) => Math.abs(b.time - decoded.time) < Math.abs(a.time - decoded.time) ? b : a);
    const [centerX, centerY, , hoopWidth, hoopHeight] = hoop;
    const left = Math.max(0, Math.round(centerX - hoopWidth * 1.3));
    const top = Math.max(0, Math.round(centerY - hoopHeight / 2 - hoopWidth));
    const region = {
      x: left, y: top,
      width: Math.min(width, Math.round(centerX + hoopWidth * 1.3)) - left,
      height: Math.min(height, Math.round(centerY - hoopHeight / 2 + hoopWidth * 1.2)) - top,
    };
    if (region.width < 8 || region.height < 8) return;
    const scale = Math.max(0.5, hoopWidth / CROP_PIXELS_PER_HOOP);
    const columns = Math.round(region.width / scale);
    const rows = Math.round(region.height / scale);
    context.canvas.width = columns;
    context.canvas.height = rows;
    context.imageSmoothingQuality = "high";
    decoded.draw(context, region, columns, rows);
    const { data } = context.getImageData(0, 0, columns, rows);
    const gray = new Uint8Array(columns * rows);
    for (let i = 0; i < gray.length; i++) gray[i] = Math.round(data[4 * i] * 0.299 + data[4 * i + 1] * 0.587 + data[4 * i + 2] * 0.114);
    crops.set(Math.floor(decoded.requested * fps), { x: region.x, y: region.y, scale: region.width / columns, width: columns, height: rows, data: gray });
  });
  return assessRimWatch(rim.frames.map((frame) => ({ ...frame, crop: crops.get(Math.floor((frame.time + 0.5 / fps) * fps)) })), fps) ?? rim.result;
}

interface MeasuredShot extends BrowserShot {
  result?: RimWatchResult;
  fit?: BrowserFlightFit;
  entryAngle?: EntryAngleEstimate;
}

async function measureShot(target: ScanTarget, overlay: BrowserPoseOverlay, shot: BrowserShot, mode: ProcessingMode): Promise<MeasuredShot> {
  const { fps } = overlay;
  const { release, flight } = shot;
  const rimRows = ballFramesFromRim(overlay.rim_frames ?? [], fps);
  const nearRelease = ({ frame, rim }: BrowserBallFrame) => rim && frame >= release.frame && frame <= release.frame + fps * 1.1;
  const rows = overlay.ball_frames?.some(nearRelease) ? overlay.ball_frames : rimRows;
  const reference = await measureRim(target, rows, release.frame, mode);
  const result = await readNet(target, shot);
  const fit = reference && flight && fitBrowserBallFlight(rows, flight.trace, release.frame, fps, reference, release.uncertaintyFrames);
  const approach = result?.approach;
  const entryAngle = fit?.entry_angle_deg != null ? undefined
    : estimateEntryAngle(rows, release.frame, fps, flight?.trace, reference)
      ?? estimateEntryAngle(rimRows, release.frame, fps)
      ?? (approach && {
        degrees: approach.entryAngle, spread_deg: 8, method: "projected_rim_height" as const, ball_samples: approach.points.length,
        release_frame: release.frame, observed_from_frame: Math.round(approach.points[0].t * fps),
      });
  return { ...shot, result, fit: fit || undefined, entryAngle };
}

function buildShot(
  id: number,
  { release, flight, result, fit, entryAngle }: MeasuredShot,
  overlay: BrowserPoseOverlay,
  frameCount: number,
  shotMode: ShotMode,
): ShotAnalysis {
  const { fps } = overlay;
  const { shooterTrackId, motionStartFrame, arm } = release;
  const releaseFrame = Math.min(frameCount - 1, release.frame);
  const releaseTime = releaseFrame / fps;
  const pose = browserReleasePose(overlay, releaseTime, shooterTrackId);
  const outcome = result?.actual ?? NOT_OBSERVED;
  const metrics = browserFlightMetrics(fit, releaseFrame, fps, false, entryAngle);
  const visibleQuality = pose.evidence.shot_quality ?? 0.62;
  // Motion alone should not make a difficult or poorly seen attempt look certain.
  const confidence = clamp(
    (0.42 + release.confidence * 0.55)
      * (0.7 + 0.3 * clamp(pose.evidence.pose_confidence, 0, 1))
      * (0.62 + 0.38 * visibleQuality),
    0.22,
    0.86,
  );
  const flags = [BROWSER_MOTION_WINDOW_FLAG];
  if (visibleQuality < 0.45) flags.push(VISIBLE_FORM_REVIEW_FLAG);
  if (!shooterTrackId) flags.push("Shooter needs review · no clear match between the ball and a player");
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
      observed_ball_frames: flight?.ballChecks ?? result?.approach.points.length ?? 0,
      tracked_frames: flight?.ballSampleFrames ?? Math.max(1, Math.round(fps * 0.8)),
      rim_track_confidence: fit?.rim_confidence ?? 0,
      ...pose.evidence,
      metric_availability: { ...pose.evidence.metric_availability, ...metrics.metric_availability },
      metric_uncertainty: metrics.metric_uncertainty,
      browser_flight_fit: fit,
      entry_angle_estimate: entryAngle,
      browser_release_arm: arm,
      temporal_mechanics: shooterTrackId && arm != null
        ? browserTemporalMechanics(overlay, releaseTime, shooterTrackId, arm) : undefined,
      shooter_id: shooterTrackId ?? null,
      pose_track_id: shooterTrackId,
      shooter_association_confidence: shooterTrackId ? release.confidence : 0,
      motion_events: {
        timing_available: true,
        motion_start_frame: motionStartFrame,
        motion_start_time: motionStartFrame == null ? null : motionStartFrame / fps,
        motion_start_source: motionStartFrame == null ? undefined : "tracked_shooter_pose",
        release_frame: releaseFrame,
        release_time: releaseTime,
        timing_source: release.source,
        uncertainty_frames: release.uncertaintyFrames,
      },
      crossing_frame: outcome.crossing_frame != null && outcome.crossing_frame < frameCount ? outcome.crossing_frame : null,
      outcome_basis: outcome.basis,
      outcome_assessment: outcome,
      shot_prediction: result?.prediction ?? NO_PREDICTION,
      shot_type: shotMode === "jump_shot" ? "unknown" : "free_throw",
      statistics_eligibility: {
        status: outcome.source === "observed" && shotMode === "free_throw" ? "eligible" : "review",
        reason: shotMode === "jump_shot" ? "Shot subtype remains undetermined" : outcome.basis,
      },
    },
  };
}

async function readThumbnails(target: ScanTarget, shots: BrowserShot[]) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(320, target.width);
  canvas.height = Math.max(1, Math.round(canvas.width * target.height / target.width));
  const context = canvas.getContext("2d");
  const pictures = new Map<number, string>();
  if (context) await target.reader.read(shots.map(({ release }) => (release.frame + 0.5) / target.fps), (decoded) => {
    decoded.draw(context, { x: 0, y: 0, width: target.width, height: target.height }, canvas.width, canvas.height);
    pictures.set(Math.floor(decoded.requested * target.fps), canvas.toDataURL("image/jpeg", 0.72));
  });
  return shots.map(({ release }) => pictures.get(release.frame) ?? "");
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
  let reader: VideoFrameReader | undefined;
  let completed = false;
  try {
    onProgress(4, "Loading video");
    await loadVideo(video, sourceUrl, signal);
    const { duration, videoWidth: width, videoHeight: height } = video;
    reader = await openVideoFrames(source, video, signal);

    let overlay = typeof source === "string" ? await loadPoseOverlay(filename, signal) : undefined;
    const prepared = Boolean(overlay?.rim_frames?.length) && overlay!.width === width && overlay!.height === height;
    const fps = prepared ? overlay!.fps : reader.frameRate ?? 30;
    const target: ScanTarget = { reader, width, height, duration, fps, signal };
    const progressBetween = (from: number, to: number) => (share: number, stage: string) =>
      onProgress(Math.round(from + (to - from) * clamp(share, 0, 1)), stage);
    const deep = processingMode === "deep";
    if (!overlay || !prepared) overlay = await scanVideo(target, processingMode, progressBetween(8, deep ? 66 : 86));

    onProgress(prepared ? 20 : deep ? 66 : 87, "Matching the ball to the shooter");
    let found = findBrowserShots(overlay, processingMode);
    if (deep && found.length) {
      try {
        overlay = await refineShooterPoses(target, overlay, found, progressBetween(prepared ? 22 : 67, 87));
        found = findBrowserShots(overlay, processingMode);
      } catch {
        // The poses are complete without the extra pass.
        signal.throwIfAborted();
      }
    }
    const frameCount = Math.max(1, Math.round(duration * fps));
    const shotList: ShotAnalysis[] = [];
    const measuring = progressBetween(prepared && !deep ? 30 : 88, 96);
    for (const [index, shot] of found.entries()) {
      measuring(index / found.length, "Checking the ball and net at the rim");
      shotList.push(buildShot(index + 1, await measureShot(target, overlay, shot, processingMode), overlay, frameCount, shotMode));
    }
    onProgress(96, "Summarizing shot measurements");
    const thumbnails = await readThumbnails(target, found);
    signal.throwIfAborted();

    const shooterIds = new Set(shotList.map((shot) => shot.evidence.pose_track_id).filter(Boolean));
    const { ball_frames: ballFrames, rim_frames: rimFrames, cuts, ...poseData } = overlay;
    const savedOverlay = { ...poseData, frames: overlay.frames.filter((frame) => frame.track_id && shooterIds.has(frame.track_id)) };
    const hoops = rimFrames?.flatMap(({ rim }) => rim ? [rim[0] / width] : []) ?? [];
    const sampled = rimFrames?.length || 1;
    const sessionId = makeId();
    const coachingHistory = previousDrills();
    const review = browserShotReview(sessionId, shotList, shotMode, coachingHistory);
    rememberDrills(review.shots, coachingHistory);
    const session: AnalysisSession = {
      coaching_history: coachingHistory.slice(0, shotList.length),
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
        pose: prepared ? "ARCade Hoops prepared pose track" : "YOLO11n-pose ONNX",
        ball_rim_detector: "E-BARD YOLOv8n ONNX",
      },
      processing_mode: processingMode,
      shot_mode: shotMode,
      context: { shot_mode: shotMode },
      quality: {
        tier: "limited",
        score: 0.62,
        orientation: height > width * 1.08 ? "portrait" : width > height * 1.08 ? "landscape" : "square",
        normalized: false,
        rim_coverage: hoops.length / sampled,
        pose_coverage: clamp(new Set(overlay.frames.map((frame) => frame.frame)).size / frameCount, 0, 1),
        model_ball_coverage: (rimFrames?.filter(({ balls }) => balls.length).length ?? 0) / sampled,
        ball_candidate_coverage: 0,
        camera_motion: hoops.length ? clamp(Math.max(...hoops) - Math.min(...hoops), 0, 1) : 0,
        messages: [],
      },
      shots: review.shots,
      warnings: [],
      pose_overlay: savedOverlay.frames.length ? savedOverlay : undefined,
      artifacts: {
        original: sourceUrl,
        source_original: sourceUrl,
        annotated: sourceUrl,
        pose: sourceUrl,
        ...review.shotArtifacts,
        thumbnails,
      },
    };
    onProgress(100, "Analysis complete");
    signal.throwIfAborted();
    completed = true;
    return session;
  } finally {
    reader?.close();
    video.removeAttribute("src");
    video.load();
    if (!completed && typeof source !== "string") URL.revokeObjectURL(sourceUrl);
  }
}
