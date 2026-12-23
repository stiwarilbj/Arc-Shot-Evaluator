import type { AnalysisJobState, AnalysisSession, ExampleVideo, ProcessingMode, ShotAnalysis, ShotMode } from "../domain/analysisTypes";
import { ADDED_IN_REVIEW_FLAG, browserShotEndFrame, correctedFields, isReleaseFrame, OUTCOME_SET_IN_REVIEW, refreshBrowserShotReview, releaseFrameError, reviewJumpShotClassification, reviewShotMotion } from "../domain/shotReview";
import { IS_GITHUB_PAGES } from "../runtime";

const browserSessions = new Map<string, AnalysisSession>();
const localReviewRequests = new Map<string, Promise<AnalysisSession>>();

// GitHub Pages cannot run the FastAPI vision worker, but it can serve the same
// project-local clips that power the local landing page. Keep the hosted
// manifest in the exact order used by backend/api/app.py so selecting a clip
// has the same id, label, filename, and metadata in either workspace.
const HOSTED_EXAMPLES: Array<Omit<ExampleVideo, "url">> = [
  { id: "example-1", label: "Example 01", filename: "9d07df92-9175-9d5f-0b91-5ded80044c3e_1280x720.mp4", duration: 7.05, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-2", label: "Example 02", filename: "70b413a5-8796-119b-f09d-a60370eff456_1280x720.mp4", duration: 7.05, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-3", label: "Example 03", filename: "195d59e5-bee1-0f97-3f5d-25144f1dba0e_1280x720.mp4", duration: 7.08, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-4", label: "Example 04", filename: "500ed956-1d96-21c6-0901-2444bace171d_1280x720.mp4", duration: 6.58, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-5", label: "Example 05", filename: "5927dc9e-af89-0ed3-ab1f-8a0acdfdf7be_1280x720.mp4", duration: 7.03, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-6", label: "Example 06", filename: "6780e35b-0ddf-cba1-a979-1c2634c51eea_1280x720.mp4", duration: 9.13, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-7", label: "Example 07", filename: "a9dbfe7f-11d3-b580-fefc-dc310cdd9e0d_1280x720.mp4", duration: 9.35, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-8", label: "Example 08", filename: "a090504f-62b8-9820-fb69-58fecfd5fe12_1280x720.mp4", duration: 8.03, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-9", label: "Example 09", filename: "aa7dbd16-c28f-b2a5-9a73-264418c65c4b_1280x720.mp4", duration: 6.05, width: 1280, height: 720, fps: 60, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-10", label: "Example 10", filename: "YTDown.com_Shorts_This-free-throw_Media_Sq5yS3L56Ek_001_1080p.mp4", duration: 13.18, width: 1080, height: 1920, fps: 29.97, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-11", label: "Example 11", filename: "YTDown.com_YouTube_Kevin-Durant-shooting-free-throws_Media_-qySIh0H1Ug_001_720p.mp4", duration: 12.97, width: 1280, height: 720, fps: 30, supported_modes: ["free_throw", "jump_shot"] },
  { id: "example-12", label: "Example 12", filename: "YTDown.com_YouTube_LeBron-Jokes-After-Steph-Misses-Free-Thr_Media_welHDbZ0KBY_001_720p.mp4", duration: 31.70, width: 1280, height: 720, fps: 29.97, supported_modes: ["free_throw", "jump_shot"] },
];

export function registerBrowserAnalysisSession(session: AnalysisSession) {
  browserSessions.set(session.session.id, session);
}

function browserSession(sessionId: string) {
  const session = browserSessions.get(sessionId);
  if (!session) throw new Error("This browser analysis is no longer open");
  return session;
}

export function updateBrowserAnalysisSession(sessionId: string, update: (session: AnalysisSession) => AnalysisSession) {
  const next = update(browserSession(sessionId));
  browserSessions.set(sessionId, next);
  return next;
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => ({ detail: "Request failed" }))) as {
      detail?: string;
    };
    throw new Error(body.detail ?? `Request failed (${response.status})`);
  }
  return (await response.json()) as T;
}

function saveLocalReview(sessionId: string, path: string, method: "PATCH" | "POST", value: object) {
  // Each response contains the whole review. Finish earlier requests before
  // sending later ones so the UI cannot apply an older snapshot last.
  const previous = localReviewRequests.get(sessionId);
  const request = (previous ?? Promise.resolve()).catch(() => undefined).then(async () =>
    parseJsonResponse<AnalysisSession>(await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    })),
  );
  localReviewRequests.set(sessionId, request);
  const release = () => {
    if (localReviewRequests.get(sessionId) === request) localReviewRequests.delete(sessionId);
  };
  void request.then(release, release);
  return request;
}

export async function fetchExampleVideos(signal?: AbortSignal): Promise<ExampleVideo[]> {
  if (IS_GITHUB_PAGES) {
    if (signal?.aborted) throw new DOMException("The example request was aborted", "AbortError");
    return HOSTED_EXAMPLES.map((example) => ({
      ...example,
      url: new URL(`examples/${encodeURIComponent(example.filename)}`, document.baseURI).toString(),
    }));
  }
  return parseJsonResponse<ExampleVideo[]>(await fetch("/api/examples", { signal }));
}

export async function startUploadedVideoAnalysis(
  file: File,
  mode: ProcessingMode = "normal",
  shotMode: ShotMode = "free_throw",
): Promise<string> {
  const body = new FormData();
  body.append("file", file);
  const result = await parseJsonResponse<{ job_id: string }>(
    await fetch(`/api/jobs?mode=${encodeURIComponent(mode)}&shot_mode=${encodeURIComponent(shotMode)}`, { method: "POST", body }),
  );
  return result.job_id;
}

export async function startExampleVideoAnalysis(
  exampleId: string,
  mode: ProcessingMode = "normal",
  shotMode: ShotMode = "free_throw",
): Promise<string> {
  const result = await parseJsonResponse<{ job_id: string }>(
    await fetch(`/api/examples/${encodeURIComponent(exampleId)}/jobs?mode=${encodeURIComponent(mode)}&shot_mode=${encodeURIComponent(shotMode)}`, { method: "POST" }),
  );
  return result.job_id;
}

export async function correctSavedShot(
  sessionId: string,
  shotId: number,
  correction: {
    outcome?: "make" | "miss" | "review";
    release_frame?: number;
    shooter_id?: string | null;
    shooting_hand?: "left" | "right" | "unknown";
    shot_type?: string;
    takeoff_frame?: number | null;
    defender_ids?: string[];
    team_assignments?: Record<string, "shooter" | "teammate" | "opponent" | "official" | "unknown">;
    player_height_m?: number | null;
    comment?: string;
  },
): Promise<AnalysisSession> {
  if (IS_GITHUB_PAGES) {
    return updateBrowserAnalysisSession(sessionId, (session) => {
      const { fps, frame_count: frameCount } = session.session;
      const releaseFrame = correction.release_frame;
      if (releaseFrame !== undefined && !isReleaseFrame(releaseFrame, frameCount)) {
        throw new Error(releaseFrameError(frameCount));
      }
      const shots = session.shots.map((shot) => {
        if (shot.id !== shotId) return shot;
        const takeoff = correction.takeoff_frame;
        if (takeoff != null && (!isReleaseFrame(takeoff, frameCount) || takeoff > (releaseFrame ?? shot.release_frame))) {
          throw new Error("Takeoff must be a whole frame at or before release");
        }
        const updated: ShotAnalysis = {
          ...shot,
          outcome: correction.outcome ?? shot.outcome,
          confidence_label: correction.outcome === "review" ? "review" : shot.confidence_label,
          release_frame: releaseFrame ?? shot.release_frame,
          release_time: releaseFrame === undefined ? shot.release_time : releaseFrame / fps,
          end_frame: releaseFrame === undefined || releaseFrame === shot.release_frame
            ? shot.end_frame
            : browserShotEndFrame(releaseFrame, fps, frameCount),
          evidence: {
            ...shot.evidence,
            ...(correction.outcome === undefined ? {} : {
              outcome_assessment: undefined,
              outcome_basis: OUTCOME_SET_IN_REVIEW,
            }),
            shooter_id: correction.shooter_id === undefined ? shot.evidence.shooter_id : correction.shooter_id,
            shooting_hand: correction.shooting_hand ?? shot.evidence.shooting_hand,
            shot_type: correction.shot_type ?? shot.evidence.shot_type,
            defender_ids: correction.defender_ids ?? shot.evidence.defender_ids,
            team_assignments: correction.team_assignments ?? shot.evidence.team_assignments,
            player_height_m: correction.player_height_m === undefined ? shot.evidence.player_height_m : correction.player_height_m,
            correction: {
              source: "local_user",
              updated_at: new Date().toISOString(),
              fields: [...new Set([...correctedFields(shot), ...Object.keys(correction)])],
              comment: correction.comment ?? shot.evidence.correction?.comment,
            },
          },
        };
        const reviewed = reviewShotMotion(updated, fps, takeoff);
        return (session.shot_mode ?? shot.shot_mode) === "jump_shot" && correction.shot_type !== undefined
          ? reviewJumpShotClassification(reviewed, correction.shot_type)
          : reviewed;
      });
      return refreshBrowserShotReview({ ...session, shots });
    });
  }
  return saveLocalReview(sessionId, `shots/${shotId}`, "PATCH", correction);
}

export async function addManualShot(
  sessionId: string,
  attempt: { outcome: "make" | "miss" | "review"; release_frame: number },
): Promise<AnalysisSession> {
  if (IS_GITHUB_PAGES) {
    return updateBrowserAnalysisSession(sessionId, (session) => {
      const releaseFrame = attempt.release_frame;
      const { fps, frame_count: frameCount } = session.session;
      if (!isReleaseFrame(releaseFrame, frameCount)) throw new Error(releaseFrameError(frameCount));
      if (session.shots.some((shot) => shot.release_frame === releaseFrame)) {
        throw new Error("An attempt already uses this frame · Review that shot or choose another frame");
      }
      const nextId = Math.max(0, ...session.shots.map((shot) => shot.id)) + 1;
      const shot: AnalysisSession["shots"][number] = {
        id: nextId,
        outcome: attempt.outcome,
        confidence: 1,
        observation_confidence: 1,
        confidence_label: attempt.outcome === "review" ? "review" : "high",
        shot_mode: session.shot_mode,
        release_frame: releaseFrame,
        release_time: releaseFrame / fps,
        end_frame: browserShotEndFrame(releaseFrame, fps, frameCount),
        release_speed_ms: null,
        release_height_m: null,
        entry_angle_deg: null,
        arc_peak_m: null,
        form: { elbow: null, knee: null, shoulder: null, hip: null },
        flags: [ADDED_IN_REVIEW_FLAG],
        evidence: {
          observed_ball_frames: 0,
          tracked_frames: 0,
          rim_track_confidence: 0,
          pose_confidence: 0,
          crossing_frame: null,
          outcome_basis: "Added manually in browser review",
          statistics_eligibility: { status: "review" },
        },
      };
      const shots = [...session.shots, shot];
      return refreshBrowserShotReview({ ...session, shots });
    });
  }
  return saveLocalReview(sessionId, "shots", "POST", attempt);
}

export async function updateSessionContext(
  sessionId: string,
  context: { shot_mode?: ShotMode; court_calibration?: import("../domain/analysisTypes").CourtCalibration; player_heights?: Record<string, number> },
): Promise<AnalysisSession> {
  if (IS_GITHUB_PAGES) {
    return updateBrowserAnalysisSession(sessionId, (session) => ({
      ...session,
      context: { ...session.context, ...context, shot_mode: context.shot_mode ?? session.context?.shot_mode },
    }));
  }
  return saveLocalReview(sessionId, "context", "PATCH", context);
}

export async function reanalyzeSession(
  sessionId: string,
  mode: ProcessingMode = "normal",
  shotMode?: ShotMode,
): Promise<string> {
  const query = new URLSearchParams({ mode });
  if (shotMode) query.set("shot_mode", shotMode);
  const result = await parseJsonResponse<{ job_id: string }>(
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/reanalysis?${query.toString()}`, { method: "POST" }),
  );
  return result.job_id;
}

export async function fetchAnalysisJob(jobId: string, signal?: AbortSignal): Promise<AnalysisJobState> {
  const id = encodeURIComponent(jobId);
  const job = await fetch(`/api/jobs/${id}`, { signal });
  if (job.status === 404) {
    // The original worker keeps live jobs in memory and completed sessions on disk.
    const saved = await fetch(`/api/sessions/${id}`, { signal });
    if (saved.ok) {
      const result = await parseJsonResponse<AnalysisSession>(saved);
      return {
        id: jobId, filename: result.session.filename, status: "done",
        frames_done: result.session.frame_count, frames_total: result.session.frame_count,
        stage: "Analysis complete", error: null, result,
        processing_mode: result.processing_mode,
      };
    }
  }
  return parseJsonResponse<AnalysisJobState>(job);
}

export async function fetchAnalysisJobs(signal?: AbortSignal): Promise<AnalysisJobState[]> {
  if (IS_GITHUB_PAGES) return [];
  return parseJsonResponse<AnalysisJobState[]>(await fetch("/api/jobs", { signal }));
}

export async function cancelAnalysisJob(jobId: string): Promise<AnalysisJobState> {
  return parseJsonResponse<AnalysisJobState>(
    await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
  );
}
