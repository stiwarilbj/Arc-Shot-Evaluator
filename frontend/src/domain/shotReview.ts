import type { AnalysisSession, ShotAnalysis, ShotMode, ShotOutcome } from "./analysisTypes";
import { browserFlightMetrics } from "./browserShotMetrics.ts";
import { browserReleasePose, browserTemporalMechanics, BROWSER_MOTION_WINDOW_FLAG, VISIBLE_FORM_REVIEW_FLAG } from "./browserPose.ts";
import { browserCoaching, coachingMeasurements } from "./browserCoaching.ts";

const EXCLUDED_JUMP_SHOT_TYPES = new Set(["layup", "dunk", "pass", "pump_fake"]);

export const PREDICTED_LABELS: Record<ShotOutcome, string> = { make: "Will go in", miss: "Will miss", review: "No prediction" };
export const ACTUAL_LABELS: Record<ShotOutcome, string> = { make: "Made it", miss: "Missed", review: "Can’t tell" };

export const OUTCOME_SET_IN_REVIEW = "Outcome set during local review";
export const ADDED_IN_REVIEW_FLAG = "Added in browser review";

/**
 * Everything the reviewer has set on a shot. Earlier saves listed only the
 * latest edit, but each one also left its own mark.
 */
export function correctedFields({ evidence, flags }: ShotAnalysis) {
  const fields = new Set(evidence.correction?.fields);
  if (flags?.includes(ADDED_IN_REVIEW_FLAG)) fields.add("outcome").add("release_frame");
  if (evidence.outcome_basis === OUTCOME_SET_IN_REVIEW) fields.add("outcome");
  if (evidence.correction && evidence.motion_events?.timing_source === "manual_review") fields.add("release_frame");
  if (evidence.correction && evidence.shooter_id && evidence.pose_track_id && evidence.shooter_id !== evidence.pose_track_id) {
    fields.add("shooter_id");
  }
  return fields;
}

interface ShotCall {
  outcome: ShotOutcome;
  basis: string;
}

/** What the flight pointed to, kept apart from what really happened at the rim. */
export function shotCalls(shot: ShotAnalysis): { predicted: ShotCall; actual: ShotCall } {
  const { shot_prediction: prediction, outcome_assessment: assessment, outcome_basis: basis } = shot.evidence;
  const none: ShotCall = { outcome: "review", basis: "This review has no flight prediction." };
  if (correctedFields(shot).has("outcome")) {
    return { predicted: prediction ?? none, actual: { outcome: shot.outcome, basis: "You set this result." } };
  }
  // Earlier versions stored a guess from the flight as the result itself.
  if (!prediction && assessment?.source === "predicted") {
    return { predicted: assessment, actual: { outcome: "review", basis: "The video didn’t clearly show what happened at the rim." } };
  }
  return { predicted: prediction ?? none, actual: { outcome: shot.outcome, basis: basis ?? "" } };
}

export function isReleaseFrame(frame: number, frameCount: number) {
  return Number.isSafeInteger(frame) && frame >= 0 && frame < frameCount;
}

export function releaseFrameError(frameCount: number) {
  return `Enter a whole release frame from 0 to ${frameCount - 1}`;
}

export function browserShotEndFrame(releaseFrame: number, fps: number, frameCount: number) {
  return Math.min(frameCount - 1, releaseFrame + Math.round(fps * 0.8));
}

function jsonDownload(value: unknown) {
  return `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(value))}`;
}

export function reviewJumpShotClassification(shot: ShotAnalysis, shotType: string): ShotAnalysis {
  const statisticsEligibility = EXCLUDED_JUMP_SHOT_TYPES.has(shotType)
    ? { status: "excluded", reason: "Non-jump attempt excluded from jump-shot statistics" }
    : shotType === "unknown" || shotType === "near_three_point_line_review"
      ? { status: "review", reason: "Shot subtype remains subject to review" }
      : { status: "eligible_pending_validation", reason: "Shot type set during review" };
  return {
    ...shot,
    evidence: { ...shot.evidence, shot_type: shotType, statistics_eligibility: statisticsEligibility },
  };
}

export function browserShotReview(sessionId: string, reviewedShots: ShotAnalysis[], shotMode?: ShotMode, previous: string[][] = []) {
  const reviewed = reviewedShots.map((shot) => {
    if (shot.evidence.prediction_status !== "confirmed_attempt_estimate") return shot;
    const { predicted_ft_pct, prediction_sample_size, prediction_status, ...evidence } = shot.evidence;
    return { ...shot, evidence };
  });
  const isJumpShot = shotMode === "jump_shot";
  const counted = isJumpShot ? reviewed.filter((shot) => shot.evidence.statistics_eligibility?.status !== "excluded") : reviewed;
  const attempts = counted.length;
  const history = new Map<string, ReturnType<typeof coachingMeasurements>[]>();
  let recent: string[] = [];
  const coached = new Map<number, ShotAnalysis["coaching"]>();
  const ordered = reviewed.map((shot, index) => ({ shot, index }))
    .sort((a, b) => a.shot.release_frame - b.shot.release_frame || a.shot.id - b.shot.id);
  for (const { shot, index } of ordered) {
    const shooter = shot.evidence.shooter_id ?? shot.evidence.pose_track_id;
    const key = [shooter, shot.shot_mode ?? shotMode, shot.evidence.shot_type].join("/");
    const baseline = history.get(key) ?? [];
    const lastRun = previous[index] ?? [];
    const avoid = [...lastRun.slice(0, 3), ...recent.slice(0, 3), ...lastRun.slice(3), ...recent.slice(3)];
    const coaching = browserCoaching(shot, attempts, avoid, baseline);
    coached.set(index, coaching);
    recent = [...coaching.tips.map((tip) => tip.id), ...recent].slice(0, 9);
    if (shooter && shot.evidence.statistics_eligibility?.status !== "excluded") {
      history.set(key, [...baseline.slice(-9), coachingMeasurements(shot)]);
    }
  }
  const shots = reviewed.map((shot, index) => ({ ...shot, coaching: coached.get(index) }));
  const chronological = [...counted].sort((left, right) => left.release_frame - right.release_frame || left.id - right.id);
  let makes = 0;
  let misses = 0;
  let predictedMakes = 0;
  let predictedMisses = 0;
  let threePointMakes = 0;
  let threePointAttempts = 0;
  let streak = 0;
  let bestStreak = 0;
  let confidence = 0;
  for (const shot of chronological) {
    confidence += shot.observation_confidence ?? shot.confidence;
    const { predicted, actual: { outcome } } = shotCalls(shot);
    if (predicted.outcome === "make") predictedMakes += 1;
    if (predicted.outcome === "miss") predictedMisses += 1;
    if (isJumpShot && shot.evidence.shot_type === "three_pointer"
        && (outcome === "make" || outcome === "miss")) {
      threePointAttempts += 1;
      if (outcome === "make") threePointMakes += 1;
    }
    if (outcome === "make") {
      makes += 1;
      streak += 1;
      bestStreak = Math.max(bestStreak, streak);
    } else if (outcome === "miss") {
      misses += 1;
      streak = 0;
    }
  }
  const decided = makes + misses;
  const observed = decided ? Number((makes / decided * 100).toFixed(1)) : null;
  const summary: AnalysisSession["summary"] = {
    attempts,
    makes,
    misses,
    review: attempts - decided,
    predicted_makes: predictedMakes,
    predicted_misses: predictedMisses,
    fg_pct: observed,
    observed_fg_pct: observed,
    observed_ft_pct: observed,
    predicted_ft_pct: null,
    best_streak: bestStreak,
    average_confidence: attempts ? Number((confidence / attempts * 100).toFixed(1)) : 0,
    ...(isJumpShot ? {
      detected_attempts: shots.length,
      excluded_attempts: shots.length - attempts,
      observed_three_pct: threePointAttempts ? Number((threePointMakes / threePointAttempts * 100).toFixed(1)) : null,
    } : {}),
  };
  return {
    shots,
    summary,
    shotArtifacts: {
      shots_jsonl: jsonDownload(shots),
      analysis_json: jsonDownload({ session: sessionId, shots }),
    },
  };
}

export function reviewShotMotion(shot: ShotAnalysis, fps: number, takeoffFrame?: number | null): ShotAnalysis {
  const events = shot.evidence.motion_events;
  if (takeoffFrame === undefined && (!events || events.release_frame == null
      || (events.release_frame === shot.release_frame && events.release_time === shot.release_time))) return shot;
  const takeoff = takeoffFrame === undefined ? events?.takeoff_frame ?? null : takeoffFrame;
  function interval(start: number | null, end: number | null | undefined) {
    return start != null && end != null && end >= start && events?.timing_available !== false && fps > 0
      ? Number(((end - start) / fps * 1000).toFixed(1))
      : null;
  }
  const invalidateOnset = events?.motion_start_frame != null && events.motion_start_frame >= shot.release_frame;
  const motion = {
    ...events,
    ...(invalidateOnset ? { motion_start_frame: null, motion_start_time: null, motion_start_source: undefined } : {}),
    takeoff_frame: takeoff,
    release_frame: shot.release_frame,
    release_time: shot.release_time,
    ...(events?.release_frame !== shot.release_frame ? { timing_source: "manual_review" as const } : {}),
    release_after_takeoff_ms: interval(takeoff, shot.release_frame),
    follow_through_duration_ms: interval(shot.release_frame, events?.follow_through_end_frame ?? events?.landing_frame),
  };
  const mechanics = shot.evidence.mechanics_assessment;
  return {
    ...shot,
    evidence: {
      ...shot.evidence,
      motion_events: motion,
      ...(mechanics?.components ? { mechanics_assessment: { ...mechanics, components: {
        ...mechanics.components,
        release_after_takeoff_ms: motion.release_after_takeoff_ms,
        follow_through_duration_ms: motion.follow_through_duration_ms,
      } } } : {}),
    },
  };
}

function reviewBrowserDefenders(shot: ShotAnalysis): ShotAnalysis {
  const { defender_ids: savedIds, defenders, detected_defenders: original, team_assignments: assignments } = shot.evidence;
  // Older browser corrections stored the labels as ID-only defender records.
  const legacyIds = savedIds === undefined && original === undefined
    && defenders?.every((defender) => typeof defender?.id === "string" && Object.keys(defender).length === 1)
    ? defenders.map(({ id }) => id) : undefined;
  const reviewedIds = savedIds ?? legacyIds;
  if (reviewedIds === undefined && assignments === undefined) return shot;

  const detected = original ?? (legacyIds ? [] : defenders ?? []);
  const allowedIds = reviewedIds === undefined ? undefined : new Set(reviewedIds);
  const reviewed = detected.flatMap((defender) => {
    if (allowedIds && !allowedIds.has(defender.id)) return [];
    const role = assignments && Object.hasOwn(assignments, defender.id) ? assignments[defender.id] : undefined;
    if (role === "teammate" || role === "official") return [];
    return [role === undefined ? defender : { ...defender, role }];
  });
  return {
    ...shot,
    evidence: { ...shot.evidence, defender_ids: reviewedIds, detected_defenders: detected, defenders: reviewed },
  };
}

export function refreshBrowserShotReview(session: AnalysisSession): AnalysisSession {
  const shots = session.shots.map((shot) => {
    let updated = reviewShotMotion(shot, session.session.fps);
    if (shot.flags.includes(BROWSER_MOTION_WINDOW_FLAG)) {
      const metrics = browserFlightMetrics(shot.evidence.browser_flight_fit, shot.release_frame, session.session.fps,
        updated.evidence.motion_events?.timing_source === "manual_review", shot.evidence.entry_angle_estimate);
      updated = {
        ...updated,
        ...metrics,
        evidence: {
          ...updated.evidence,
          metric_availability: { ...updated.evidence.metric_availability, ...metrics.metric_availability },
          metric_uncertainty: { ...updated.evidence.metric_uncertainty, ...metrics.metric_uncertainty },
        },
      };
    }
    // The persisted motion-window flag also identifies generated shots in older browser reviews.
    if (session.pose_overlay && shot.flags.includes(BROWSER_MOTION_WINDOW_FLAG)) {
      const trackId = shot.evidence.pose_track_id ?? shot.evidence.shooter_id ?? undefined;
      const hand = shot.evidence.shooting_hand;
      const arm = hand === "left" ? 0 : hand === "right" ? 1 : shot.evidence.browser_release_arm;
      const pose = browserReleasePose(session.pose_overlay, shot.release_time, trackId);
      const flags = updated.flags.filter((flag) => flag !== VISIBLE_FORM_REVIEW_FLAG);
      if (pose.evidence.shot_quality != null && pose.evidence.shot_quality < 0.45) flags.push(VISIBLE_FORM_REVIEW_FLAG);
      updated = {
        ...updated,
        form: pose.form,
        flags,
        evidence: {
          ...updated.evidence,
          ...pose.evidence,
          ...(arm != null && trackId ? {
            temporal_mechanics: browserTemporalMechanics(session.pose_overlay, shot.release_time, trackId, arm),
          } : {}),
          metric_availability: { ...updated.evidence.metric_availability, ...pose.evidence.metric_availability },
        },
      };
    }
    if ((session.shot_mode ?? shot.shot_mode) === "jump_shot") updated = reviewBrowserDefenders(updated);
    const type = updated.evidence.shot_type;
    // Older browser saves recorded the exclusion label without its eligibility.
    if (session.shot_mode === "jump_shot" && type && EXCLUDED_JUMP_SHOT_TYPES.has(type)
        && updated.evidence.statistics_eligibility?.status !== "excluded") {
      return reviewJumpShotClassification(updated, type);
    }
    return updated;
  });
  const review = browserShotReview(session.session.id, shots, session.shot_mode ?? shots[0]?.shot_mode, session.coaching_history);
  return { ...session, shots: review.shots, summary: review.summary, artifacts: { ...session.artifacts, ...review.shotArtifacts } };
}

/**
 * Bring a saved example review up to date with a fresh analysis of the same
 * clip, keeping anything the reviewer corrected or added.
 */
export function upgradeBrowserReview(saved: AnalysisSession, fresh: AnalysisSession): AnalysisSession {
  const reviewed = saved.shots.filter((shot) => shot.evidence.correction || !shot.flags.includes(BROWSER_MOTION_WINDOW_FLAG));
  const kept = new Set<ShotAnalysis>();
  let nextId = Math.max(0, ...saved.shots.map((shot) => shot.id)) + 1;
  const ids = new Set<number>();
  const shots = fresh.shots.map((shot) => {
    const nearest = (list: ShotAnalysis[]) => list.filter((item) => !kept.has(item) && !ids.has(item.id)
      && Math.abs(item.release_time - shot.release_time) <= 0.6)
      .sort((a, b) => Math.abs(a.release_time - shot.release_time) - Math.abs(b.release_time - shot.release_time))[0];
    const correction = nearest(reviewed);
    if (correction) {
      kept.add(correction);
      ids.add(correction.id);
      const fields = correctedFields(correction);
      const { evidence } = correction;
      const keep = <K extends keyof ShotAnalysis["evidence"]>(key: K) =>
        fields.has(key) ? { [key]: evidence[key] } : {};
      return {
        ...shot,
        id: correction.id,
        ...(fields.has("outcome") ? { outcome: correction.outcome, confidence_label: correction.confidence_label } : {}),
        ...(fields.has("release_frame") ? {
          release_frame: correction.release_frame, release_time: correction.release_time, end_frame: correction.end_frame,
        } : {}),
        evidence: {
          ...shot.evidence,
          ...(fields.has("outcome") ? { outcome_basis: evidence.outcome_basis, outcome_assessment: undefined } : {}),
          ...keep("shooter_id"), ...keep("shooting_hand"), ...keep("shot_type"), ...keep("defender_ids"),
          ...keep("team_assignments"), ...keep("player_height_m"),
          ...(fields.has("shot_type") ? { statistics_eligibility: evidence.statistics_eligibility } : {}),
          correction: { ...evidence.correction, source: "local_user" as const, fields: [...fields] },
        },
      };
    }
    const id = nearest(saved.shots)?.id ?? nextId++;
    ids.add(id);
    return { ...shot, id };
  });
  return refreshBrowserShotReview({
    ...saved,
    ...fresh,
    session: { ...fresh.session, id: saved.session.id, created_at: saved.session.created_at },
    coaching_history: saved.coaching_history,
    shots: [...shots, ...reviewed.filter((shot) => !kept.has(shot))],
  });
}
