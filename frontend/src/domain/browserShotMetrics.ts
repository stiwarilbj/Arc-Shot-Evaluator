import type { BrowserBallFrame, BrowserBallObservation, BrowserFlightFit, ShotAnalysis } from "./analysisTypes";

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
}

function mean(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function linearFit(times: number[], values: number[]) {
  const timeMean = mean(times);
  const valueMean = mean(values);
  const variance = times.reduce((sum, time) => sum + (time - timeMean) ** 2, 0);
  const slope = times.reduce((sum, time, index) => sum + (time - timeMean) * (values[index] - valueMean), 0) / variance;
  return { slope, intercept: valueMean - slope * timeMean };
}

function fitPath(points: FlightPoint[]) {
  const times = points.map((point) => point.t);
  const horizontal = linearFit(times, points.map((point) => point.x));
  const vertical = points.map((point) => point.y);
  const squaredTimes = times.map((time) => time ** 2);
  const trend = linearFit(times, squaredTimes);
  // Remove the linear trend from t² so the quadratic coefficient can be fit
  // independently of the intercept and the initial vertical velocity.
  const residuals = squaredTimes.map((timeSquared, index) => timeSquared - trend.intercept - trend.slope * times[index]);
  const curvature = residuals.reduce((sum, residual, index) => sum + residual * vertical[index], 0)
    / residuals.reduce((sum, residual) => sum + residual ** 2, 0);
  const start = linearFit(times, vertical.map((y, index) => y - curvature * squaredTimes[index]));
  const at = (t: number) => ({ x: horizontal.intercept + horizontal.slope * t, y: start.intercept + start.slope * t + curvature * t ** 2 });
  return { horizontal, start, curvature, at };
}

/** Extend the accepted launch track in rim-relative image coordinates. */
export function fitBrowserBallFlight(
  rows: BrowserBallFrame[],
  trace: FlightObservation[],
  releaseFrame: number,
  fps: number,
): BrowserFlightFit | undefined {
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
    const width = row.rim_width_px;
    if (!rim || rim[2] < 0.6 || width == null || width < 8) continue;
    if (last && (width < last.width * 0.75 || width > last.width * 1.30)) break;
    const pointFor = (ball: readonly number[]) => ({ t, x: ball[0] - rim[0], y: ball[1] - rim[1], width, confidence: rim[2] });
    const observed = seed.get(row.frame);
    if (row.frame <= lastSeedFrame) {
      if (observed) points.push(pointFor(observed));
      continue;
    }
    if (points.length < 3) break;
    const path = fitPath(points);
    const expected = path.at(t);
    const error = (point: FlightPoint) => Math.hypot(point.x - expected.x, point.y - expected.y);
    const next = row.balls.map(pointFor).sort((a, b) => error(a) - error(b))[0];
    if (!next || error(next) > width * 0.45) continue;
    points.push(next);
    if (next.y >= 0 && Math.abs(next.x) < width * 1.4 && path.start.slope + 2 * path.curvature * t > 0) break;
  }

  if (points.length < 3 || points[0].t > 0.12 || (firstFrame - releaseFrame) / fps > 0.18) return undefined;
  const last = points[points.length - 1];
  const width = [...points].sort((a, b) => a.width - b.width)[Math.floor(points.length / 2)].width;
  const path = fitPath(points);
  const { horizontal, start, curvature } = path;
  if (!(curvature > 0) || start.slope >= 0 || last.t - points[0].t < 0.14) return undefined;
  const error = mean(points.map((point) => {
    const expected = path.at(point.t);
    return Math.hypot(point.x - expected.x, point.y - expected.y);
  }));
  if (error > width * 0.22) return undefined;

  const apexTime = -start.slope / (2 * curvature);
  const coversApex = points.some((point) => point.t <= apexTime - 0.07)
    && points.some((point) => point.t >= apexTime + 0.07);
  // A descending ball near the hoop can support an angle even if the rim
  // hides the crossing itself. Never extend an ascent into an assumed entry.
  const hoopTime = -horizontal.intercept / horizontal.slope;
  const approach = points.some((point) => point.t >= apexTime + 0.10
    && Math.abs(point.x) <= width * 1.15 && Math.abs(point.y) <= width * 1.35
    && Math.abs(hoopTime - point.t) <= 0.18);
  const entry = approach && hoopTime > apexTime
    ? Math.atan2(start.slope + 2 * curvature * hoopTime, Math.abs(horizontal.slope)) * 180 / Math.PI
    : null;
  return {
    first_frame: firstFrame + Math.round(points[0].t * fps),
    last_frame: firstFrame + Math.round(last.t * fps),
    origin_frame: firstFrame,
    horizontal_px_per_second: horizontal.slope,
    vertical_px_per_second: start.slope,
    vertical_acceleration_px_per_second2: 2 * curvature,
    vertical_origin_px: start.intercept,
    rim_width_px: width,
    rim_confidence: mean(points.map((point) => point.confidence)),
    entry_angle_deg: inRange(entry, 12, 85),
    arc_peak_m: coversApex ? inRange(RIM_HEIGHT_M - path.at(apexTime).y * RIM_DIAMETER_M / width, 2, 9) : null,
  };
}

function inRange(value: number | null, minimum: number, maximum: number) {
  return value !== null && value >= minimum && value <= maximum ? value : null;
}

export function browserFlightMetrics(fit: BrowserFlightFit | undefined, releaseFrame: number, fps: number) {
  const nearRelease = fit && releaseFrame >= fit.first_frame - 0.18 * fps && releaseFrame <= fit.first_frame + 0.09 * fps;
  const metrics: Pick<ShotAnalysis, "release_speed_ms" | "release_height_m" | "entry_angle_deg" | "arc_peak_m"> = {
    release_speed_ms: null, release_height_m: null, entry_angle_deg: null, arc_peak_m: null,
  };
  if (nearRelease) {
    const t = (releaseFrame - fit.origin_frame) / fps;
    const scale = RIM_DIAMETER_M / fit.rim_width_px;
    const vy = fit.vertical_px_per_second + fit.vertical_acceleration_px_per_second2 * t;
    const y = fit.vertical_origin_px + fit.vertical_px_per_second * t + 0.5 * fit.vertical_acceleration_px_per_second2 * t ** 2;
    metrics.release_speed_ms = inRange(Math.hypot(fit.horizontal_px_per_second, vy) * scale, 2, 18);
    metrics.release_height_m = inRange(RIM_HEIGHT_M - y * scale, 1, 4);
    metrics.entry_angle_deg = fit.entry_angle_deg;
    metrics.arc_peak_m = fit.arc_peak_m;
  }
  return {
    ...metrics,
    metric_availability: Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, value !== null])),
  };
}
