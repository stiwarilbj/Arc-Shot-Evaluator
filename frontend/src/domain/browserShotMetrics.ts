import type { BrowserBallFrame, BrowserBallObservation, BrowserFlightFit, EntryAngleEstimate, ShotAnalysis, ShotOutcomeAssessment } from "./analysisTypes";
import { median, type BrowserRimReference } from "./browserRim.ts";

const RIM_HEIGHT_M = 3.048;
const RIM_DIAMETER_M = 0.4572;

export interface FlightObservation {
  frame: number;
  ball: BrowserBallObservation;
}

interface FlightPoint {
  t: number;
  x: number;
  y: number;
  width: number;
  confidence: number;
  rimConfidence: number;
}

function linearFit(times: number[], values: number[], weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const timeMean = times.reduce((sum, time, i) => sum + time * weights[i], 0) / total;
  const valueMean = values.reduce((sum, value, i) => sum + value * weights[i], 0) / total;
  const variance = times.reduce((sum, time, i) => sum + weights[i] * (time - timeMean) ** 2, 0);
  const slope = times.reduce((sum, time, i) => sum + weights[i] * (time - timeMean) * (values[i] - valueMean), 0) / variance;
  return { slope, intercept: valueMean - slope * timeMean };
}

function fitPath(points: FlightPoint[]) {
  const times = points.map((point) => point.t);
  const weights = points.map((point) => point.confidence);
  const horizontal = linearFit(times, points.map((point) => point.x), weights);
  const vertical = points.map((point) => point.y);
  const squaredTimes = times.map((time) => time ** 2);
  const trend = linearFit(times, squaredTimes, weights);
  // Remove the linear trend from t² before fitting the vertical curvature.
  const residuals = squaredTimes.map((timeSquared, i) => timeSquared - trend.intercept - trend.slope * times[i]);
  const curvature = residuals.reduce((sum, residual, i) => sum + weights[i] * residual * vertical[i], 0)
    / residuals.reduce((sum, residual, i) => sum + weights[i] * residual ** 2, 0);
  const start = linearFit(times, vertical.map((y, i) => y - curvature * squaredTimes[i]), weights);
  const at = (t: number) => ({ x: horizontal.intercept + horizontal.slope * t, y: start.intercept + start.slope * t + curvature * t ** 2 });
  const residual = (point: FlightPoint) => {
    const expected = at(point.t);
    return Math.hypot(point.x - expected.x, point.y - expected.y);
  };
  return { horizontal, start, curvature, at, residual };
}

type FlightPath = ReturnType<typeof fitPath>;

function plausiblePath(path: FlightPath) {
  return path.curvature > 0 && path.start.slope < 0;
}

function descendingAngle(path: FlightPath, rimY: number, width: number, points: FlightPoint[]) {
  const { horizontal, start, curvature } = path;
  const discriminant = start.slope ** 2 - 4 * curvature * (start.intercept - rimY);
  if (discriminant <= 0) return null;
  const crossing = (-start.slope + Math.sqrt(discriminant)) / (2 * curvature);
  const last = points[points.length - 1];
  // Allow at most one sample of extrapolation near the rim, including a ball
  // that hit the rim before its center reached rim height.
  const step = last.t - points[points.length - 2].t;
  if (crossing > last.t + Math.min(0.12, step * 1.1) || Math.abs(path.at(crossing).x) > width * 0.7) return null;
  if (!points.some((point) => Math.abs(point.t - crossing) <= 0.14 && Math.abs(point.x) <= width * 0.8
    && Math.abs(point.y - rimY) <= width * 0.55)) return null;
  return inRange(Math.atan2(Math.sqrt(discriminant), Math.abs(horizontal.slope)) * 180 / Math.PI, 12, 85);
}

/** Follow the associated ball in image coordinates relative to the verified rim. */
export function fitBrowserBallFlight(
  rows: BrowserBallFrame[],
  trace: FlightObservation[],
  releaseFrame: number,
  fps: number,
  rimReference: BrowserRimReference,
  releaseUncertaintyFrames: number,
): BrowserFlightFit | undefined {
  if (!trace.length) return undefined;
  const firstFrame = trace[0].frame;
  const lastSeedFrame = trace[trace.length - 1].frame;
  const seed = new Map(trace.map(({ frame, ball }) => [frame, ball]));
  const points: FlightPoint[] = [];
  for (const row of rows) {
    if (row.frame < firstFrame) continue;
    if (row.frame > releaseFrame + 1.8 * fps) break;
    const t = (row.frame - firstFrame) / fps;
    const last = points.at(-1);
    if (last && t - last.t > 0.25) break;
    const rim = row.rim;
    const boxWidth = row.rim_width_px;
    if (!rim || rim[2] < 0.6 || boxWidth == null || boxWidth < 8) continue;
    const width = boxWidth * rimReference.widthRatio;
    if (last && Math.abs(width / last.width - 1) > 0.23) break;
    const pointFor = (ball: BrowserBallObservation) => ({
      t, width, x: ball[0] - rim[0] - boxWidth * rimReference.xOffset,
      y: ball[1] - rim[1] - boxWidth * rimReference.yOffset,
      confidence: Math.min(1, ball[2] * rim[2]),
      rimConfidence: rim[2],
    });
    const observed = seed.get(row.frame);
    if (row.frame <= lastSeedFrame) {
      if (observed) points.push(pointFor(observed));
      continue;
    }
    if (points.length < 3) break;
    const path = fitPath(points);
    const next = row.balls.reduce<FlightPoint | undefined>((best, ball) => {
      const point = pointFor(ball);
      return !best || path.residual(point) < path.residual(best) ? point : best;
    }, undefined);
    if (!next || path.residual(next) > width * 0.42) continue;
    points.push(next);
    if (next.y >= 0 && Math.abs(next.x) <= width * 1.05 && path.start.slope + 2 * path.curvature * t > 0) break;
  }

  if (points.length < 5 || points[0].t > 0.10 || (firstFrame - releaseFrame) / fps > 0.18) return undefined;
  const width = median(points.map((point) => point.width));
  const initial = fitPath(points);
  const robustLimit = Math.min(width * 0.24, Math.max(width * 0.09, 3 * median(points.map(initial.residual))));
  const inliers = points.filter((point) => initial.residual(point) <= robustLimit);
  if (inliers.length < 5 || inliers.length < points.length * 0.75 || inliers[0].t > 0.10) return undefined;
  const first = inliers[0];
  const last = inliers[inliers.length - 1];
  if (last.t - first.t < 0.28 || inliers.some((point) => Math.abs(point.width / width - 1) > 0.15)) return undefined;

  const path = fitPath(inliers);
  if (!plausiblePath(path)) return undefined;
  const variants = inliers.map((_, i) => fitPath(inliers.filter((_, j) => i !== j)));
  if (!variants.every(plausiblePath)) return undefined;
  const residualPx = Math.max(0.8, Math.sqrt(inliers.reduce((sum, point) => sum + path.residual(point) ** 2, 0) / inliers.length));
  if (residualPx > width * 0.15) return undefined;
  const { horizontal, start, curvature } = path;
  const apexTime = -start.slope / (2 * curvature);
  const coversApex = inliers.some((point) => point.t <= apexTime - 0.07) && inliers.some((point) => point.t >= apexTime + 0.07);
  const scale = RIM_DIAMETER_M / width;
  const scaleFraction = rimReference.widthSpread / rimReference.widthRatio;
  const rimYSpread = rimReference.offsetSpread * width / rimReference.widthRatio;
  const peak = coversApex ? inRange(RIM_HEIGHT_M - path.at(apexTime).y * scale, 2, 9) : null;
  const peakSpread = peak == null ? 0 : Math.max(...variants.map((candidate) => {
    const vertex = -candidate.start.slope / (2 * candidate.curvature);
    return Math.abs(RIM_HEIGHT_M - candidate.at(vertex).y * scale - peak);
  })) + (residualPx + rimYSpread) * scale + Math.abs(peak - RIM_HEIGHT_M) * scaleFraction;
  // A rim touch can deflect the final tracked sample away from the fitted
  // flight. It can still corroborate the approach if it immediately follows
  // the fitted observations and is close to the basket.
  const approach = points.filter((point) => point.t <= last.t + 0.10);
  const entry = coversApex ? descendingAngle(path, 0, width, approach) : null;
  const angleVariants = entry == null ? [] : [
    ...variants.map((candidate) => descendingAngle(candidate, 0, width, approach)),
    descendingAngle(path, rimYSpread, width, approach),
    descendingAngle(path, -rimYSpread, width, approach),
  ].filter((angle) => angle != null);
  const entrySpread = entry != null && angleVariants.length >= variants.length
    ? Math.max(...angleVariants.map((angle) => Math.abs(angle - entry))) : Infinity;
  const spread = (select: (candidate: FlightPath) => number) =>
    Math.max(...variants.map((candidate) => Math.abs(select(candidate) - select(path))));

  return {
    first_frame: firstFrame + Math.round(first.t * fps),
    last_frame: firstFrame + Math.round(last.t * fps),
    origin_frame: firstFrame,
    horizontal_px_per_second: horizontal.slope,
    vertical_px_per_second: start.slope,
    vertical_acceleration_px_per_second2: 2 * curvature,
    vertical_origin_px: start.intercept,
    rim_width_px: width,
    rim_confidence: median(inliers.map((point) => point.rimConfidence)),
    entry_angle_deg: entrySpread <= 10 ? entry : null,
    arc_peak_m: peakSpread <= 0.35 ? peak : null,
    verified_measurement: {
      ball_samples: inliers.length,
      rim_samples: rimReference.sampleCount,
      residual_px: residualPx,
      release_uncertainty_frames: releaseUncertaintyFrames,
      scale_fraction: scaleFraction,
      x_velocity_spread: spread((candidate) => candidate.horizontal.slope),
      y_velocity_spread: spread((candidate) => candidate.start.slope),
      y_acceleration_spread: spread((candidate) => 2 * candidate.curvature),
      y_position_spread: spread((candidate) => candidate.start.intercept) + rimYSpread + residualPx,
      entry_angle_spread: entrySpread <= 10 ? Math.max(1, entrySpread) : null,
      peak_spread: peak != null && peakSpread <= 0.35 ? peakSpread : null,
    },
  };
}

function inRange(value: number | null, minimum: number, maximum: number) {
  return value !== null && value >= minimum && value <= maximum ? value : null;
}

function downwardCrossing(path: FlightPath, rimY: number) {
  const discriminant = path.start.slope ** 2 - 4 * path.curvature * (path.start.intercept - rimY);
  return discriminant > 0 ? (-path.start.slope + Math.sqrt(discriminant)) / (2 * path.curvature) : null;
}

function slopeAngle(path: FlightPath, time: number) {
  return Math.atan2(path.start.slope + 2 * path.curvature * time, Math.abs(path.horizontal.slope)) * 180 / Math.PI;
}

export const INSUFFICIENT_OUTCOME: ShotOutcomeAssessment = {
  outcome: "review",
  source: "insufficient",
  basis: "Too little of the ball’s path near the rim was visible to favor a make or miss.",
  crossing_frame: null,
};

function assessRimOutcome(
  samples: FlightPoint[][],
  points: FlightPoint[],
  path: FlightPath,
  variants: FlightPath[],
  origin: number,
  fps: number,
  rim?: BrowserRimReference,
): ShotOutcomeAssessment {
  // The detector's hoop box includes part of the net. A verified rim
  // reference uses the actual rim center and width.
  const rimY = rim ? 0 : -0.30;
  const crossing = downwardCrossing(path, rimY);
  if (crossing == null) return INSUFFICIENT_OUTCOME;
  const crossingFrame = origin + Math.round(crossing * fps);
  const decision = (
    outcome: "make" | "miss", source: "observed" | "predicted", basis: string,
  ): ShotOutcomeAssessment => ({ outcome, source, basis, crossing_frame: crossingFrame });

  // A sparse scan may end the fit just above the basket. Seed the rim
  // interaction from that observed descent and check the following detections.
  const near = points.find((point) => point.t >= crossing - 0.24
    && Math.abs(point.x) <= 2.0 && point.y >= rimY - 1.45);
  if (!near || near.t > crossing + 0.19) return INSUFFICIENT_OUTCOME;
  const tracked = [near];
  for (const row of samples) {
    const last = tracked.at(-1)!;
    const gap = row[0].t - last.t;
    if (gap <= 0) continue;
    if (gap > 0.26 || row[0].t > crossing + 0.65) break;
    const previous = tracked.at(-2);
    const expected = previous ? {
      x: last.x + (last.x - previous.x) * gap / (last.t - previous.t),
      y: last.y + (last.y - previous.y) * gap / (last.t - previous.t),
    } : path.at(row[0].t);
    const candidates = row.filter((point) => Math.abs(point.x) <= 4
      && Math.abs(point.width / near.width - 1) <= 0.24
      && Math.hypot(point.x - last.x, point.y - last.y) <= 18 * gap + 0.15);
    const cost = (point: FlightPoint) => Math.hypot(point.x - last.x, point.y - last.y) * 0.60
      + Math.hypot(point.x - expected.x, point.y - expected.y) * 0.40 - point.confidence * 0.20;
    if (candidates.length) tracked.push(candidates.reduce((best, point) => cost(point) < cost(best) ? point : best));
  }
  const after = tracked.filter((point) => point.t >= crossing - 0.12);
  const netEntries = after.filter((point) => Math.abs(point.x) <= 0.48
    && point.y >= rimY - 0.46 && point.y <= rimY + 0.48);
  const throughNet = netEntries.some((entry) => after.some((point) => point.t > entry.t && Math.abs(point.x) <= 0.58
    && Math.abs(point.x - entry.x) <= 0.42 && point.y >= rimY + 0.62 && point.y - entry.y >= 0.40));
  if (throughNet) {
    return decision("make", "observed", "The ball tracked down through the hoop and below the net.");
  }
  const wide = after.find((point) => Math.abs(point.x) >= 0.82 && point.y >= rimY - 0.08);
  if (wide && after.some((point) => point.t > wide.t && Math.sign(point.x) === Math.sign(wide.x)
    && Math.abs(point.x) >= 1.22 && Math.abs(point.x) >= Math.abs(wide.x) - 0.10 && point.y >= wide.y + 0.16)) {
    return decision("miss", "observed", "The ball continued downward outside the rim and net.");
  }
  const rebound = netEntries.some((entry) => {
    const rising = after.filter((point) => point.t > entry.t && point.t - entry.t <= 0.38
      && point.y <= rimY - 0.24 && point.y <= entry.y - 0.24);
    return rising.length >= 2 && rising.some((point) => point.y <= entry.y - 0.40);
  });
  if (rebound) {
    return decision("miss", "predicted", "The ball deflected upward at the rim and no through-net path was tracked.");
  }

  // Allow a prediction through partial occlusion when the projected crossing
  // holds up across refits and plausible rim heights.
  const rimBand = rim ? Math.max(0.05, rim.offsetSpread / rim.widthRatio) : 0.14;
  const crossings = [path, ...variants].flatMap((model) => [rimY - rimBand, rimY + rimBand].map((height) => {
    const t = downwardCrossing(model, height);
    return t != null && Math.abs(t - crossing) <= 0.12 ? model.at(t).x : NaN;
  }));
  const last = points.at(-1)!;
  if (crossings.every(Number.isFinite) && Math.abs(last.t - crossing) <= 0.18) {
    const missesSide = [-1, 1].some((side) => crossings.every((x) => x * side >= 0.78));
    if (missesSide && !netEntries.length) {
      return decision("miss", "predicted", "The tracked approach projects consistently outside the rim.");
    }
    const opposingMotion = after.some((point) => point.t >= crossing
      && (Math.abs(point.x) > 0.68 || point.y < rimY - 0.45));
    const belowNet = after.filter((point) => Math.abs(point.x) <= 0.52 && point.y >= rimY + 0.58);
    const resumedDescent = belowNet.length >= 2 && belowNet[0].t <= crossing + 0.26
      && belowNet.some((point) => point.y >= belowNet[0].y + 0.30);
    if (!opposingMotion && resumedDescent && crossings.every((x) => Math.abs(x) <= 0.52)) {
      return decision("make", "predicted", "The ball disappeared near the hoop and resumed descending below the net.");
    }
    if (!opposingMotion && Math.abs(last.x) <= 0.68
      && crossings.every((x) => Math.abs(x) <= 0.34)) {
      return decision("make", "predicted", "The tracked descent projects through the center of the rim.");
    }
  }
  return INSUFFICIENT_OUTCOME;
}

export interface BrowserFlightAssessment {
  entryAngle: EntryAngleEstimate;
  outcome: ShotOutcomeAssessment;
}

/** Fit the incoming flight and follow the ball through any rim interaction. */
export function assessBrowserFlight(
  rows: BrowserBallFrame[],
  releaseFrame: number,
  fps: number,
  trace: FlightObservation[] = [],
  rim?: BrowserRimReference,
): BrowserFlightAssessment | undefined {
  const origin = trace[0]?.frame ?? releaseFrame;
  const seed = new Map(trace.map(({ frame, ball }) => [frame, ball]));
  const lastSeed = trace.at(-1)?.frame ?? -Infinity;
  const samples = rows.flatMap((row) => {
    const t = (row.frame - origin) / fps;
    const box = row.rim;
    const rawWidth = row.rim_width_px;
    if (t < (trace.length ? 0 : -0.55) || t > 1.90 || !box || box[2] < 0.45 || !rawWidth || rawWidth < 8) return [];
    const width = rawWidth * (rim?.widthRatio ?? 1);
    const anchored = seed.get(row.frame);
    if (row.frame <= lastSeed && !anchored) return [];
    const balls = anchored ? [anchored] : [...row.balls].sort((a, b) => b[2] - a[2]).slice(0, 3);
    return [balls.flatMap((ball): FlightPoint[] => {
      const x = (ball[0] - box[0] - rawWidth * (rim?.xOffset ?? 0)) / width;
      const y = (ball[1] - box[1] - rawWidth * (rim?.yOffset ?? 0)) / width;
      return Math.abs(x) < 18 && y > -12 && y < 4 && ball[2] >= (anchored ? 0.12 : 0.2)
        ? [{ t, x, y, width, confidence: ball[2] * box[2], rimConfidence: box[2] }] : [];
    })].filter((points) => points.length);
  });
  if (samples.length < 5) return undefined;
  const anchors = samples.filter((points) => origin + points[0].t * fps <= lastSeed + 0.01).flat();
  if (trace.length && anchors.length < 2) return undefined;
  const strongest: Array<{ result: EntryAngleEstimate; score: number; time: number; points: FlightPoint[]; path: FlightPath; variants: FlightPath[] }> = [];

  function consider(start: FlightPoint, middle: FlightPoint, end: FlightPoint) {
    if (middle.t - start.t < 0.15 || end.t - middle.t < 0.12 || end.t - start.t > 1.35
      || middle.y > start.y - 0.22 || end.y < middle.y + 0.15
      || Math.abs(start.x) < Math.abs(end.x) + 0.45
      || Math.abs(end.x) > 1.65 || end.y < -1.45 || end.y > 0.65) return;
    const initial = fitPath([start, middle, end]);
    if (initial.curvature < 0.8 || initial.curvature > 35 || initial.start.slope + 2 * initial.curvature * start.t >= -0.4) return;
    if (anchors.some((point) => initial.residual(point) > 0.60)) return;

    const points: FlightPoint[] = [];
    for (const row of samples) {
      const t = row[0].t;
      if (t < start.t - 0.02 || t > end.t + 0.01) continue;
      if (points.length && t - points[points.length - 1].t > 0.30) break;
      const closest = row.reduce((best, point) => initial.residual(point) < initial.residual(best) ? point : best);
      if (initial.residual(closest) <= 0.30 && Math.abs(closest.width / middle.width - 1) <= 0.20) points.push(closest);
    }
    if (points.length < 5 || points.at(-1)!.t !== end.t || points[0].t !== start.t) return;
    const path = fitPath(points);
    const apex = -path.start.slope / (2 * path.curvature);
    const descending = points.filter((point) => point.t >= apex + 0.04);
    const near = descending.at(-1);
    if (path.curvature < 0.8 || path.curvature > 35 || start.t >= apex - 0.12
      || !near || descending.length < 2 || near.y - descending[0].y < 0.16) return;
    const error = Math.sqrt(points.reduce((sum, point) => sum + path.residual(point) ** 2, 0) / points.length);
    if (error > 0.17) return;

    const crossing = downwardCrossing(path, 0);
    const projected = crossing != null && crossing >= near.t - 0.22 && crossing <= near.t + 0.24
      && Math.abs(path.at(crossing).x) <= 2.1;
    if (!projected && Math.hypot(near.x, near.y) > 1.55) return;
    const angle = slopeAngle(path, projected ? crossing : near.t);
    if (inRange(angle, 8, 89) == null) return;
    const rimBand = rim ? Math.max(0.04, rim.offsetSpread / rim.widthRatio) : 0.16;
    const variants = points.map((_, index) => fitPath(points.filter((_, keep) => index !== keep)));
    const alternatives = variants.flatMap((model) => {
      if (!(model.curvature > 0)) return [];
      const times = projected ? [-rimBand, 0, rimBand].map((y) => downwardCrossing(model, y)) : [near.t - 0.04, near.t];
      return times.flatMap((time) => time == null ? [] : [slopeAngle(model, time)]);
    });
    if (alternatives.length < points.length) return;
    const spread = Math.max(3, (rim ? 1 : 3) + error * 20,
      ...alternatives.map((value) => Math.abs(value - angle)));
    if (!Number.isFinite(spread) || spread > 22) return;
    const score = Math.min(12, points.length) * 0.26
      + points.reduce((sum, point) => sum + point.confidence, 0) / points.length
      - error * 5 - Math.hypot(near.x, near.y) * 0.18 - Math.abs(start.t) * 0.48;
    strongest.push({
      result: {
        degrees: angle, spread_deg: spread, method: projected ? "projected_rim_height" : "observed_approach",
        ball_samples: points.length, release_frame: releaseFrame,
        observed_from_frame: origin + Math.round(start.t * fps),
      },
      score,
      time: near.t,
      points,
      path,
      variants,
    });
  }

  const starts = anchors.length >= 2 ? [anchors[0]] : samples.filter((points) => points[0].t <= 0.38).flat();
  for (const start of starts) for (const middle of samples) for (const end of samples) {
    if (middle[0].t < start.t + 0.15 || end[0].t < middle[0].t + 0.12) continue;
    for (const mid of middle) for (const last of end) consider(start, mid, last);
  }
  strongest.sort((a, b) => b.score - a.score);
  const best = strongest[0];
  if (!best || strongest.some((other) => other.score > best.score - 0.14 && Math.abs(other.time - best.time) > 0.18
    && Math.abs(other.result.degrees - best.result.degrees) > 12)) return undefined;
  return {
    entryAngle: best.result,
    outcome: assessRimOutcome(samples, best.points, best.path, best.variants, origin, fps, rim),
  };
}

export function browserFlightMetrics(
  fit: BrowserFlightFit | undefined,
  releaseFrame: number,
  fps: number,
  manualRelease = false,
  estimate?: EntryAngleEstimate,
) {
  const stats = fit?.verified_measurement;
  const nearRelease = fit && releaseFrame >= fit.first_frame - 0.18 * fps && releaseFrame <= fit.first_frame + 0.09 * fps;
  const metrics: Pick<ShotAnalysis, "release_speed_ms" | "release_height_m" | "entry_angle_deg" | "arc_peak_m"> = {
    release_speed_ms: null, release_height_m: null, entry_angle_deg: null, arc_peak_m: null,
  };
  const uncertainty: Record<string, number | null> = {};
  if (stats && nearRelease) {
    const t = (releaseFrame - fit.origin_frame) / fps;
    const dt = (manualRelease ? 0.5 : stats.release_uncertainty_frames) / fps;
    const scale = RIM_DIAMETER_M / fit.rim_width_px;
    const acceleration = fit.vertical_acceleration_px_per_second2;
    const vy = fit.vertical_px_per_second + acceleration * t;
    const y = fit.vertical_origin_px + fit.vertical_px_per_second * t + 0.5 * acceleration * t ** 2;
    const speed = Math.hypot(fit.horizontal_px_per_second, vy) * scale;
    const speedSpread = Math.hypot(stats.x_velocity_spread,
      stats.y_velocity_spread + stats.y_acceleration_spread * Math.abs(t) + acceleration * dt) * scale + speed * stats.scale_fraction;
    const heightSpread = (stats.y_position_spread + stats.y_velocity_spread * Math.abs(t)
      + 0.5 * stats.y_acceleration_spread * t ** 2 + Math.abs(vy) * dt + 0.5 * acceleration * dt ** 2) * scale
      + Math.abs(y) * scale * stats.scale_fraction;
    metrics.release_speed_ms = speedSpread <= 1.6 ? inRange(speed, 2, 18) : null;
    metrics.release_height_m = heightSpread <= 0.55 ? inRange(RIM_HEIGHT_M - y * scale, 0.8, 4.5) : null;
    metrics.entry_angle_deg = fit.entry_angle_deg;
    metrics.arc_peak_m = fit.arc_peak_m;
    uncertainty.release_speed_ms = metrics.release_speed_ms == null ? null : speedSpread;
    uncertainty.release_height_m = metrics.release_height_m == null ? null : heightSpread;
    uncertainty.entry_angle_deg = stats.entry_angle_spread;
    uncertainty.arc_peak_m = stats.peak_spread;
  }
  if (metrics.entry_angle_deg == null && estimate && estimate.release_frame === releaseFrame) {
    metrics.entry_angle_deg = estimate.degrees;
    uncertainty.entry_angle_deg = estimate.spread_deg;
  }
  return {
    ...metrics,
    metric_uncertainty: uncertainty,
    metric_availability: Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, value !== null])),
  };
}
