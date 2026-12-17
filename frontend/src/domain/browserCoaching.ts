import knowledge from "../../../backend/coaching/knowledge/shooting_coach.json" with { type: "json" };
import type { ShotAnalysis, ShotCoaching } from "./analysisTypes";
import { topics, type Signal } from "./coachingLibrary.ts";

type Tip = ShotCoaching["tips"][number];
type Measurement = { value: number; reliability: number; evidence: NonNullable<Tip["evidence"]> };
type Readings = Partial<Record<Signal, Measurement>>;
const sources = new Map(knowledge.sources.map((source) => [source.id, source]));
const signals = Object.keys(topics) as Signal[];

export function coachingMeasurements(shot: ShotAnalysis): Readings {
  const { evidence: e, form, release_frame: release } = shot;
  const readings: Readings = {};
  const labels: Record<Signal, string> = {
    elbow: "Elbow", knee: "Knee", hip: "Hip", shoulder: "Shoulder", timing: "Extension vs. release",
    hold: "Arm held up", entry: "Estimated entry", height: "Estimated release height",
    speed: "Estimated speed", peak: "Estimated peak",
  };
  if (e.statistics_eligibility?.status === "excluded") return readings;

  function add(key: Signal, metric: string, value: number | null | undefined, unit: string, digits: number,
    reliability: number, availability = metric, frame?: number) {
    if (value == null || !Number.isFinite(value) || e.metric_availability?.[availability] === false
      || shot.metric_availability?.[availability] === false) return;
    readings[key] = { value, reliability, evidence: {
      metric, label: labels[key],
      value: value.toFixed(digits) + unit,
      ...(frame != null && { frame_start: Math.min(release, frame), frame_end: Math.max(release, frame) }),
    } };
  }

  const frame = e.pose_sample_frame;
  const mechanics = e.temporal_mechanics;
  if (frame != null && e.pose_confidence >= 0.6 && (e.pose_track_id || e.shooter_id)
    && e.motion_events?.timing_source !== "scene_motion") {
    const reliability = 0.8 + 0.2 * Math.min(1, e.pose_confidence);
    const measured = mechanics?.elbow_extension_angle_deg;
    add("elbow", measured == null ? "form.elbow" : "elbow_extension_angle_deg",
      measured ?? form.elbow, "°", 1, reliability, "elbow", frame);
    for (const key of ["knee", "shoulder", "hip"] as const) {
      add(key, "form." + key, form[key], "°", 1, reliability, key, frame);
    }
    if (e.motion_events?.timing_available !== false) {
      add("timing", "elbow_extension_timing_ms", mechanics?.elbow_extension_timing_ms, " ms", 0, reliability);
      // A cut-off track is only a lower bound on how long the hand stayed up.
      if (!mechanics?.follow_through_truncated) {
        add("hold", "follow_through_duration_ms", mechanics?.follow_through_duration_ms, " ms", 0, reliability);
      }
    }
  }
  const fit = e.browser_flight_fit;
  const reliableFit = fit?.verified_measurement != null && fit.rim_confidence >= 0.62;
  const approach = e.entry_angle_estimate;
  const observed = approach && approach.release_frame === release && approach.method === "observed_approach"
    && approach.ball_samples >= 5 && approach.spread_deg <= 8;
  function flight(key: Signal, metric: string, value: number | null, unit: string, digits: number) {
    const spread = e.metric_uncertainty?.[metric] ?? shot.metric_uncertainty?.[metric] ?? 0;
    if (!Number.isFinite(spread) || spread < 0) return;
    add(key, metric, value, unit, digits, 0.97 / (1 + 0.25 * spread / topics[key].scale));
  }
  if (observed || reliableFit) flight("entry", "entry_angle_deg", shot.entry_angle_deg, "°", 1);
  if (reliableFit) {
    flight("speed", "release_speed_ms", shot.release_speed_ms, " m/s", 1);
    flight("height", "release_height_m", shot.release_height_m, " m", 2);
    flight("peak", "arc_peak_m", shot.arc_peak_m, " m", 2);
  }
  return readings;
}

const similarity = (value: number, center: number, scale: number) =>
  Math.exp(-0.5 * ((value - center) / scale) ** 2);

export const drills = signals.flatMap((key) => topics[key].profiles.flatMap(
  ([center, priority, observation, ...choices]) => choices.map(([support, target, instruction], index) => ({
    id: [key, center, index].join("/"), key, center, priority, observation, support, target, instruction,
  })),
));

// The nearest profile supplies the observation. A good secondary match must
// never turn a bent elbow into a straight one, even when the score is close.
export function rankDrills(readings: Readings, history: Readings[] = []) {
  const nearest = new Map<Signal, number>();
  const personal = new Map<Signal, { median: number; count: number; difference: number }>();
  for (const key of signals) {
    const reading = readings[key];
    if (!reading) continue;
    const { profiles, scale } = topics[key];
    nearest.set(key, profiles.reduce((best, [center]) =>
      Math.abs(reading.value - center) < Math.abs(reading.value - best) ? center : best, profiles[0][0]));
    const prior = history.flatMap((row) => row[key] ? [row[key].value] : []).sort((a, b) => a - b);
    if (prior.length >= 3) {
      const mid = Math.floor(prior.length / 2);
      const median = (prior[mid] + prior[prior.length - 1 - mid]) / 2;
      personal.set(key, { median, count: prior.length, difference: Math.min(1, Math.abs(reading.value - median) / scale) });
    }
  }

  return drills.flatMap((drill) => {
    const { key, center, support, target, priority } = drill;
    const main = readings[key];
    if (!main || center !== nearest.get(key)) return [];
    const other = readings[support];
    const primary = similarity(main.value, center, topics[key].scale);
    const secondary = other ? similarity(other.value, target, topics[support].scale) * other.reliability : 0.5;
    const match = main.reliability * (0.86 * primary + 0.14 * secondary);
    const baseline = personal.get(key);
    const score = match * priority * (1 + 0.12 * (baseline?.difference ?? 0));
    return [{ ...drill, main, other, match, score, baseline }];
  }).sort((a, b) => b.score - a.score);
}

const practice = [
  "Mark your spot and record three shots. Compare the frame where the ball first clears your hand.",
  "Try a pair from the same spot. Freeze both videos at release and compare where your elbow finishes.",
  "Shoot three close ones with a single dip. Check whether you finish balanced over the same foot each time.",
  "Film two reps from the side. Compare when your knees start to rise with when the ball starts up.",
];
const recording = [
  "Place the camera side-on. Keep your shoes, shooting hand and the hoop in view until the ball lands.",
  "Start recording before the dip. Leave space above the rim so the top of the arc stays visible.",
  "Keep the camera still and move far enough back to see the full reach without cutting off the feet.",
  "Clear the space between the camera and your shooting arm. Hold the finish until the ball arrives.",
];
const review = [
  "Pause at release. If the marker misses the first frame with daylight between hand and ball, correct it below.",
  "Watch the release in slow motion. Check whether another player blocks the ball as it leaves your hand.",
  "Play the shot at half speed and check where the ball leaves the fingers before saving the release frame.",
  "Compare the frame before and after release. Make sure the ball is visible against the background in both.",
];

export function browserCoaching(shot: ShotAnalysis, attempts: number, recent: string[] = [], history: Readings[] = []): ShotCoaching {
  const readings = coachingMeasurements(shot);
  const ranked = rankDrills(readings, history);
  const selected = new Map<Signal, typeof ranked[number]>();
  const tips: Tip[] = [];
  const shooter = shot.evidence.shooter_id ?? shot.evidence.pose_track_id ?? "";
  const offset = [...shooter].reduce((sum, c) => sum + c.charCodeAt(0), shot.id);
  // Newest first. Prefer unused drills, then the least recently seen.
  const freshness = (id: string) => recent.includes(id) ? recent.indexOf(id) : recent.length;
  const tie = (id: string) => (Number(id.split("/").at(-1)) + offset) % 4;
  const candidates = ranked.filter((item) => item.match > 0.2);
  candidates.sort((a, b) => freshness(b.id) - freshness(a.id) || b.score - a.score || tie(a.id) - tie(b.id));
  for (const item of candidates) {
    if (!selected.has(item.key)) selected.set(item.key, item);
  }
  for (const item of [...selected.values()].sort((a, b) => b.score - a.score)) {
    const { label, sources: refs } = topics[item.key];
    const support = item.other?.evidence;
    const hand = shot.evidence.shooting_hand;
    const observation = item.key === "elbow" && (hand === "right" || hand === "left")
      ? item.observation.replace("Your ", "Your " + hand + " ") : item.observation;
    const unit = item.main.evidence.value.replace(/^-?[0-9.]+/, "");
    tips.push({
      id: item.id, topic: label, similarity: Number(item.match.toFixed(4)),
      tone: item.priority >= 0.9 ? "action" : "consistency",
      text: observation + ". " + item.instruction,
      ...(item.baseline && {
        comparison: "Your median over the previous " + item.baseline.count + " shots was "
          + Number(item.baseline.median.toFixed(2)) + unit,
      }),
      evidence: item.main.evidence,
      ...(support && { supporting_measurement: support.label + " " + support.value }),
      source_ids: refs,
    });
    if (tips.length === 3) break;
  }

  const count = tips.length;
  function supplement(key: string, options: string[], source: string) {
    const choice = options.map((text, index) => ({ text, id: key + "/" + index }))
      .sort((a, b) => freshness(b.id) - freshness(a.id) || tie(a.id) - tie(b.id))[0];
    tips.push({ ...choice, tone: "consistency", source_ids: [source],
      evidence: key === "practice" ? { metric: "session.attempts", label: "Analyzed shots", value: String(attempts) } : null });
  }
  if (!count) supplement("record", recording, "arc-footage");
  if (tips.length < 3) supplement("practice", practice, "variability");
  if (tips.length < 3) supplement("review", review, "arc-footage");
  const references = [...new Set(tips.flatMap((tip) => tip.source_ids))].map((id) => sources.get(id)!);
  const type = shot.shot_mode === "jump_shot" ? "Jump shot" : "Free throw";
  return {
    intro: count ? type + " " + shot.id + " · Try one cue at a time" : "Limited tracking · Practice and recording checks",
    limited: count === 0, matched_source_count: references.length, tips, sources: references,
  };
}
