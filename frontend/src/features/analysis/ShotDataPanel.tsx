import {
  Activity,
  Angle,
  CheckCircle2,
  CircleDot,
  Code2,
  Download,
  Gauge,
  Ruler,
  ScanLine,
  TriangleAlert,
  Waypoints,
  XCircle,
} from "lucide-react";
import type { AnalysisSession, ShotAnalysis, WorkspaceTab } from "../../domain/analysisTypes";
import { IS_GITHUB_PAGES } from "../../runtime";

interface ShotDataPanelProps {
  session: AnalysisSession;
  shot: ShotAnalysis | null;
  tab: WorkspaceTab;
  onSeekFrame?: (frame: number) => void;
}

function value(value: number | null, suffix = "°", digits = 1) {
  return value === null ? "—" : `${value.toFixed(digits)}${suffix}`;
}

function measured(value: number | null, uncertainty: number | null | undefined, suffix = "°", digits = 1) {
  if (value === null) return "—";
  const formatted = `${value.toFixed(digits)}${suffix}`;
  return uncertainty != null && uncertainty >= 0.3 ? `${formatted} · estimated` : formatted;
}

function releaseTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
}

const OUTCOME = {
  make: { label: "MAKE", Icon: CheckCircle2 },
  miss: { label: "MISS", Icon: XCircle },
  review: { label: "REVIEW", Icon: TriangleAlert },
};

export function ShotDataPanel({ session, shot, tab, onSeekFrame }: ShotDataPanelProps) {
  if (!shot) {
    return (
      <aside className="shot-data-panel empty-evidence">
        <CircleDot size={24} />
        <strong>No complete shot attempt found</strong>
        {session.quality ? (
          <span className={`quality-pill quality-${session.quality.tier}`}>
            {session.quality.tier} footage · {Math.round(session.quality.score * 100)}%
          </span>
        ) : null}
        <p>
          {session.quality?.messages[0]
            ?? "Review the warning below the video, then try a clip with the shooter, rim, and arc visible"}
        </p>
      </aside>
    );
  }

  const outcome = OUTCOME[shot.outcome];
  const OutcomeIcon = outcome.Icon;
  const predictedOutcome = shot.evidence.outcome_assessment?.source === "predicted";
  const trackedOutcome = shot.evidence.outcome_assessment?.source === "observed";
  const isJumpShot = (session.shot_mode ?? shot.shot_mode) === "jump_shot";
  const mechanics = shot.evidence.temporal_mechanics;
  const extensionAngle = mechanics?.elbow_extension_angle_deg;
  const extensionTime = mechanics?.elbow_extension_timing_ms;
  const followThrough = mechanics?.follow_through_duration_ms;
  const browserFlight = shot.evidence.browser_flight_fit?.verified_measurement;
  const flightMetric = (key: "entry_angle_deg" | "release_speed_ms" | "release_height_m" | "arc_peak_m",
    suffix = "°", digits = 1) => {
    const reading = shot[key];
    const spread = shot.evidence.metric_uncertainty?.[key];
    if (!browserFlight || reading == null || spread == null) return measured(reading, spread, suffix, digits);
    const precision = suffix === "°" ? 0 : 1;
    return `${reading.toFixed(precision)} ± ${spread.toFixed(precision)}${suffix}`;
  };
  const recordedEstimate = shot.evidence.entry_angle_estimate;
  const entryEstimate = recordedEstimate?.degrees === shot.entry_angle_deg ? recordedEstimate : undefined;
  const entryAngle = entryEstimate
    ? `≈${entryEstimate.degrees.toFixed(0)}° (±${Math.ceil(entryEstimate.spread_deg)}°)`
    : shot.entry_angle_deg == null ? "Unavailable" : flightMetric("entry_angle_deg");
  const entryNote = entryEstimate
    ? `Camera-view estimate from ${entryEstimate.ball_samples} ball positions ${entryEstimate.method === "projected_rim_height"
      ? "with the descent projected to rim height." : "near the rim before the flight was interrupted."}`
    : shot.entry_angle_deg == null ? "The scan couldn’t track enough of the ball’s approach to the rim to estimate an angle." : null;
  const hasFlightMetrics = [shot.release_speed_ms, shot.release_height_m, shot.arc_peak_m].some((metric) => metric != null)
    || (shot.entry_angle_deg != null && !entryEstimate);
  const events = shot.evidence.motion_events;
  const shooterMatch = shot.evidence.shooter_association_confidence ?? 0;
  const releaseUncertainty = ((events?.uncertainty_frames ?? 0) / Math.max(1, session.session.fps)).toFixed(2);
  const timingBasis = events?.timing_source === "ball_departure"
    ? `Ball departure · estimated release ±${releaseUncertainty} s`
    : events?.timing_source === "manual_review"
      ? "Release frame set in review"
      : events?.motion_start_source === "tracked_shooter_pose"
        ? `Hands, elbows, and knees · timing uncertainty ±${releaseUncertainty} s`
        : "Scene motion estimate · confirm the shooter and release frame in the video";
  return (
    <aside className="shot-data-panel" aria-label={`Shot ${shot.id} evidence`}>
      <h2>Shot {String(shot.id).padStart(2, "0")}</h2>
      <section className={`outcome-panel outcome-${shot.outcome}`}>
        <div className="outcome-title"><OutcomeIcon size={25} /><strong>{predictedOutcome ? "LIKELY " : ""}{outcome.label}</strong></div>
        <div className="confidence">
          {shot.outcome === "review" ? <span>Low outcome confidence</span>
            : predictedOutcome ? <span>Trajectory estimate</span>
            : trackedOutcome ? <span>Tracked outcome</span>
            : <><strong>{Math.round((shot.observation_confidence ?? shot.confidence) * 100)}%</strong><span>Observation confidence</span></>}
        </div>
      </section>

      {tab === "tracking" ? (
        <section className="rail-panel tracking-panel">
          <h3>Tracking evidence</h3>
          {session.quality ? (
            <Metric
              icon={<Gauge size={15} />}
              label="Footage quality"
              result={`${session.quality.tier} · ${Math.round(session.quality.score * 100)}%`}
            />
          ) : null}
          {isJumpShot ? (
            <>
              <Metric label="Shot type" result={shot.evidence.shot_type?.replaceAll("_", " ") ?? "Unknown · review"} />
              <Metric label="Shooting hand" result={shot.evidence.shooting_hand ?? "Unknown"} />
              <Metric
                icon={<Ruler size={15} />}
                label="Takeoff distance"
                result={shot.evidence.distance?.availability && shot.evidence.distance.value != null
                  ? `${shot.evidence.distance.value.toFixed(2)} ${shot.evidence.distance.units}${shot.evidence.distance.uncertainty != null ? ` ± ${shot.evidence.distance.uncertainty.toFixed(2)}` : ""}${shot.evidence.distance.calibration_quality === "projected_basket_assumption_review" ? " · review" : ""}`
                  : "Unavailable · calibrate court"}
              />
              <Metric label="Motion" result={shot.evidence.motion_events?.motion_type?.replaceAll("_", " ") ?? "Unknown"} />
              <Metric label="Release after takeoff" result={shot.evidence.motion_events?.release_after_takeoff_ms == null ? "Unavailable" : `${shot.evidence.motion_events.release_after_takeoff_ms.toFixed(0)} ms`} />
              <Metric label="Defenders tracked" result={String(shot.evidence.defenders?.length ?? 0)} />
              <p className="basis-note">{shot.evidence.statistics_eligibility?.reason ?? "Shot subtype remains subject to review"}</p>
            </>
          ) : null}
          {isJumpShot || (IS_GITHUB_PAGES && events) ? (
            <div className="event-links" aria-label={isJumpShot ? "Jump-shot evidence frames" : "Shot timing frames"}>
              <h4>Evidence frames</h4>
              {([
                ["Shot motion start", events?.motion_start_frame],
                ...(isJumpShot ? [
                  ["Preparation", events?.gather_frame],
                  ["Takeoff", events?.takeoff_frame],
                ] : []),
                ["Release", shot.release_frame],
                ...(isJumpShot ? [
                  ["Contest", shot.evidence.defenders?.[0]?.evidence_frames?.[0]],
                  ["Rim interaction", shot.evidence.crossing_frame],
                  ["Landing", events?.landing_frame],
                ] : []),
              ] as Array<[string, number | null | undefined]>).map(([label, frame]) => (
                <button key={label} type="button" className="evidence-link" disabled={typeof frame !== "number"} onClick={() => {
                  if (typeof frame === "number") onSeekFrame?.(frame);
                }}>
                  {label}<span>{typeof frame === "number" ? `Frame ${frame}` : "Unavailable"}</span>
                </button>
              ))}
            </div>
          ) : null}
          <Metric icon={<ScanLine size={15} />} label={events?.timing_source === "ball_departure" ? "Ball samples at release" : "Ball coverage"} result={`${shot.evidence.observed_ball_frames} / ${shot.evidence.tracked_frames}`} />
          <Metric
            icon={<CircleDot size={15} />}
            label="Rim track"
            result={`${Math.round((session.quality?.rim_coverage ?? shot.evidence.rim_track_confidence) * 100)}%`}
          />
          {session.quality?.blur_score !== undefined ? (
            <Metric
              icon={<ScanLine size={15} />}
              label="Blur resilience"
              result={`${Math.round(session.quality.blur_score * 100)}%`}
            />
          ) : null}
          <Metric icon={<Activity size={15} />} label="Pose confidence" result={shot.evidence.pose_sample_frame === null
            ? "Unavailable"
            : `${Math.round(shot.evidence.pose_confidence * 100)}%`} />
          {events ? (
            <>
              <Metric
                label="Shot motion starts"
                result={events.motion_start_time == null ? "Unavailable · review the clip" : releaseTime(events.motion_start_time)}
              />
              <Metric
                label="Shooter match"
                result={shooterMatch > 0
                  ? `Tracked · ${Math.round(shooterMatch * 100)}%`
                  : events.timing_source === "tracked_shooter_pose" ? "Single prepared track" : "Needs review"}
              />
              <p className="basis-note">{timingBasis}</p>
            </>
          ) : null}
          {session.session.timing_preserved === false ? (
            <Metric label="Source timing" result="Converted · speed unavailable" />
          ) : null}
          {shot.evidence.shooting_hand && !isJumpShot ? (
            <Metric
              label="Shooting hand"
              result={shot.evidence.shooting_hand === "unknown"
                ? "Unknown"
                : `${shot.evidence.shooting_hand} · ${Math.round((shot.evidence.handedness_confidence ?? 0) * 100)}%`}
            />
          ) : null}
          {shot.evidence.calibration_status ? (
            <Metric label="Measurement basis" result={shot.evidence.measurement_space === "rim_relative_2d" ? "Rim-scaled 2D" : "Unavailable"} />
          ) : null}
          {shot.evidence.crossing_frame !== null && !shot.evidence.outcome_assessment ? (
            <Metric
              icon={<Waypoints size={15} />}
              label="Net evidence"
              result={
                shot.evidence.net_drag_confirmed
                  ? "Drag Confirmed"
                  : shot.evidence.reappeared_below_rim
                    ? "Reappeared"
                    : "Review"
              }
            />
          ) : null}
          {shot.evidence.outcome_basis ? <p className="basis-note">{shot.evidence.outcome_basis}</p> : null}
          {isJumpShot && shot.evidence.defenders?.length ? (
            <div className="defender-evidence">
              <h4>Defender context</h4>
              {shot.evidence.defenders.map((defender) => (
                <div className="defender-row" key={defender.id}>
                  <span>{defender.id}</span>
                  <strong>{defender.separation?.value == null ? "—" : `${defender.separation.value.toFixed(0)} px`}</strong>
                  <small>{defender.closing_speed?.value == null ? "closing speed unavailable" : `${defender.closing_speed.value.toFixed(0)} px/s`} · {defender.arm_extension == null ? "arm unknown" : `arm ${defender.arm_extension.toFixed(2)}`} · {defender.body_orientation_deg == null ? "body unknown" : `body ${defender.body_orientation_deg.toFixed(0)}°`}{defender.timing_available === false ? " · timing unknown" : ""}</small>
                </div>
              ))}
              <p className="basis-note">Opponent identity and world-unit separation require court/team review</p>
            </div>
          ) : isJumpShot ? <p className="basis-note">No reliable defender track was found; this does not imply an open shot</p> : null}
          <div className="flag-list">
            {(shot.flags.length ? shot.flags : ["No material tracking warnings"]).map((flag) => <p key={flag}>{flag}</p>)}
          </div>
        </section>
      ) : (
        <>
          <section className="rail-panel metric-panel">
            {isJumpShot ? (
              <>
                <Metric label="Release" result={releaseTime(shot.release_time)} />
                <Metric label="Entry angle" result={entryAngle} />
                {entryNote ? <p className="basis-note">{entryNote}</p> : null}
                <Metric label="Shot distance" result={shot.evidence.distance?.availability && shot.evidence.distance.value != null ? `${shot.evidence.distance.value.toFixed(2)} ${shot.evidence.distance.units}` : "Unavailable"} />
                <Metric label="Takeoff" result={shot.evidence.motion_events?.takeoff_frame == null ? "Unavailable" : `frame ${shot.evidence.motion_events.takeoff_frame}`} />
                <Metric label="Landing" result={shot.evidence.motion_events?.landing_frame == null ? "Unavailable" : `frame ${shot.evidence.motion_events.landing_frame}`} />
                <Metric label="Mechanics quality" result={shot.evidence.mechanics_assessment?.overall == null ? "Unavailable · validation pending" : `${Math.round(shot.evidence.mechanics_assessment.overall * 100)}%`} />
                <Metric label="Chance at release" result={shot.evidence.predictions?.release?.probability == null ? "Unavailable · validation pending" : `${Math.round(shot.evidence.predictions.release.probability * 100)}%`} />
                <Metric label="Chance after 200 ms" result={shot.evidence.predictions?.release_plus_200ms?.probability == null ? "Unavailable · validation pending" : `${Math.round(shot.evidence.predictions.release_plus_200ms.probability * 100)}%`} />
                <p className="basis-note">Probability is withheld until a jump-shot model is trained and calibrated on held-out players and venues</p>
              </>
            ) : null}
            {!isJumpShot ? <>
              <Metric label="Release" result={releaseTime(shot.release_time)} />
              <Metric label="Entry angle" result={entryAngle} />
              {entryNote ? <p className="basis-note">{entryNote}</p> : null}
              <Metric label="Release speed" result={flightMetric("release_speed_ms", " m/s")} />
              <Metric label="Release height" result={flightMetric("release_height_m", " m", 2)} />
              <Metric label="Arc peak" result={flightMetric("arc_peak_m", " m", 2)} />
              {browserFlight && hasFlightMetrics ? (
                <p className="basis-note">Camera-view estimates from {browserFlight.ball_samples} ball positions and {browserFlight.rim_samples} checked rim frames.
                  The ranges show sensitivity to tracking and release timing. Camera perspective adds error.</p>
              ) : null}
              {IS_GITHUB_PAGES && !hasFlightMetrics ? (
                <p className="basis-note">{session.artifacts.original.startsWith("blob:")
                  ? "Release speed, height, arc peak, and form are available for tracked examples and in the downloaded app."
                  : "Release speed, height, and arc peak need a longer ball track and a clear view of the rim."}</p>
              ) : null}
              <Metric label="Elbow extension" result={extensionAngle != null ? value(extensionAngle, "°", 0)
                : IS_GITHUB_PAGES || extensionTime == null ? "—" : `${extensionTime.toFixed(0)} ms`} />
              <Metric label="Follow-through" result={followThrough == null ? "—"
                : `${mechanics?.follow_through_truncated ? "At least " : ""}${followThrough.toFixed(0)} ms`} />
              <Metric label="Future FT%" result={shot.evidence.predicted_ft_pct == null ? "Unavailable"
                : value(shot.evidence.predicted_ft_pct, "%", 0)} />
              {shot.evidence.predicted_ft_pct == null ? (
                <p className="basis-note">A future free-throw percentage requires a model validated on prior attempts. Confirmed makes and misses count toward Observed FT%.</p>
              ) : null}
            </> : null}
          </section>
          <section className="rail-panel form-panel">
            <h3>{isJumpShot ? "Pose at release" : "Form at release"}</h3>
            {shot.evidence.pose_sample_frame === null ? <p className="basis-note">No recorded pose at this release</p> : null}
            {isJumpShot ? <p className="basis-note">Joint angles are descriptive observations; no jump-shot grade is reported before blinded coaching validation</p> : null}
            {shot.evidence.shot_quality != null ? (
              <Metric label="Visible shot quality" result={`${Math.round(shot.evidence.shot_quality * 100)}%`} />
            ) : null}
            <Metric icon={<Angle size={15} />} label="Elbow" result={value(shot.form.elbow, "°", 0)} signal />
            <Metric icon={<Gauge size={15} />} label="Knee" result={value(shot.form.knee, "°", 0)} signal />
            <Metric icon={<Activity size={15} />} label="Shoulder" result={value(shot.form.shoulder, "°", 0)} signal />
            <Metric icon={<Ruler size={15} />} label="Hip" result={value(shot.form.hip, "°", 0)} signal />
            {isJumpShot && shot.evidence.mechanics_assessment?.components ? Object.entries(shot.evidence.mechanics_assessment.components).map(([key, item]) => (
              <Metric key={key} label={key.replaceAll("_", " ")} result={item == null ? "—" : typeof item === "number" ? `${item.toFixed(0)}${key.includes("ms") ? " ms" : ""}` : String(item)} />
            )) : null}
          </section>
        </>
      )}

      <section className="rail-panel export-panel">
        <h3>Export</h3>
        {IS_GITHUB_PAGES ? (
          <a href={session.artifacts.original} download={session.session.filename}><Download size={16} />Source video</a>
        ) : (
          <>
            {session.artifacts.source_original ? <a href={session.artifacts.source_original} download><Download size={16} />Source original</a> : null}
            <a href={session.artifacts.annotated} download><Download size={16} />Annotated MP4</a>
          </>
        )}
        <a href={session.artifacts.shots_jsonl} download={IS_GITHUB_PAGES ? "shot-data.json" : true}>
          <Code2 size={16} />{IS_GITHUB_PAGES ? "Shot data JSON" : "Shot data JSONL"}
        </a>
      </section>
    </aside>
  );
}

function Metric({ label, result, icon, signal = false }: { label: string; result: string; icon?: React.ReactNode; signal?: boolean }) {
  return (
    <div className="metric-row">
      <span>{icon}{label}</span>
      <strong>{result}{signal && result !== "—" ? <i aria-label="available" /> : null}</strong>
    </div>
  );
}
