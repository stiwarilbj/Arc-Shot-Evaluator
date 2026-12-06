import type { AnalysisSession, ShotAnalysis, ShotMode } from "./analysisTypes";
import { browserFlightMetrics } from "./browserShotMetrics.ts";
import { browserReleasePose, browserTemporalMechanics, BROWSER_MOTION_WINDOW_FLAG, VISIBLE_FORM_REVIEW_FLAG } from "./browserPose.ts";

const EXCLUDED_JUMP_SHOT_TYPES = new Set(["layup", "dunk", "pass", "pump_fake"]);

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

export function browserShotReview(sessionId: string, reviewedShots: ShotAnalysis[], shotMode?: ShotMode) {
  const shooterKey = (shot: ShotAnalysis) => shot.evidence.pose_track_id ?? shot.evidence.shooter_id ?? null;
  const keys = new Set(reviewedShots.map(shooterKey));
  const singleShooter = reviewedShots.length === 1 || (keys.size === 1 && !keys.has(null));
  const confirmed = new Map<string | null, { attempts: number; makes: number }>();
  for (const shot of reviewedShots) {
    const key = shooterKey(shot);
    if (shotMode === "jump_shot" || (!singleShooter && key == null) || shot.outcome === "review") continue;
    const tally = confirmed.get(key) ?? { attempts: 0, makes: 0 };
    tally.attempts += 1;
    if (shot.outcome === "make") tally.makes += 1;
    confirmed.set(key, tally);
  }
  const shots = reviewedShots.map((shot) => {
    const tally = confirmed.get(shooterKey(shot));
    if (!tally && shot.evidence.prediction_status !== "confirmed_attempt_estimate") return shot;
    // A uniform Beta prior contributes one make and one miss, so a single
    // reviewed attempt cannot imply certainty about the shooter's next one.
    const estimate = tally ? 100 * (tally.makes + 1) / (tally.attempts + 2) : null;
    return {
      ...shot,
      evidence: {
        ...shot.evidence,
        predicted_ft_pct: estimate,
        prediction_sample_size: tally?.attempts,
        prediction_status: tally ? "confirmed_attempt_estimate" : undefined,
      },
    };
  });
  const summaryEstimate = singleShooter ? shots[0]?.evidence : undefined;
  const isJumpShot = shotMode === "jump_shot";
  const counted = isJumpShot ? shots.filter((shot) => shot.evidence.statistics_eligibility?.status !== "excluded") : shots;
  const attempts = counted.length;
  const chronological = [...counted].sort((left, right) => left.release_frame - right.release_frame || left.id - right.id);
  let makes = 0;
  let misses = 0;
  let threePointMakes = 0;
  let threePointAttempts = 0;
  let streak = 0;
  let bestStreak = 0;
  let confidence = 0;
  for (const shot of chronological) {
    if (isJumpShot && shot.evidence.shot_type === "three_pointer"
        && (shot.outcome === "make" || shot.outcome === "miss")) {
      threePointAttempts += 1;
      if (shot.outcome === "make") threePointMakes += 1;
    }
    if (shot.outcome === "make") {
      makes += 1;
      streak += 1;
      bestStreak = Math.max(bestStreak, streak);
    } else if (shot.outcome === "miss") {
      misses += 1;
      streak = 0;
    }
    confidence += shot.observation_confidence ?? shot.confidence;
  }
  const decided = makes + misses;
  const observed = decided ? Number((makes / decided * 100).toFixed(1)) : null;
  const summary: AnalysisSession["summary"] = {
    attempts,
    makes,
    misses,
    review: attempts - decided,
    fg_pct: observed,
    observed_fg_pct: observed,
    observed_ft_pct: observed,
    predicted_ft_pct: summaryEstimate?.predicted_ft_pct ?? null,
    prediction_sample_size: summaryEstimate?.prediction_sample_size,
    prediction_status: summaryEstimate?.prediction_status,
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
    if (shot.evidence.browser_flight_fit) {
      const metrics = browserFlightMetrics(shot.evidence.browser_flight_fit, shot.release_frame, session.session.fps);
      updated = {
        ...updated,
        ...metrics,
        evidence: {
          ...updated.evidence,
          metric_availability: { ...updated.evidence.metric_availability, ...metrics.metric_availability },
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
  const review = browserShotReview(session.session.id, shots, session.shot_mode ?? shots[0]?.shot_mode);
  return { ...session, shots: review.shots, summary: review.summary, artifacts: { ...session.artifacts, ...review.shotArtifacts } };
}
