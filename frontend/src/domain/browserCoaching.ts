import knowledge from "../../../backend/coaching/knowledge/shooting_coach.json" with { type: "json" };
import type { ShotAnalysis, ShotCoaching } from "./analysisTypes";

type Tip = ShotCoaching["tips"][number];
type Note = typeof knowledge.notes[number];

function tokenize(text: string) {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

const documents = knowledge.notes.map((note) => {
  const tokens = tokenize([note.topic, ...note.tags, note.summary].join(" "));
  const terms = new Map<string, number>();
  for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
  return { note, terms, length: tokens.length };
});
const averageLength = documents.reduce((sum, doc) => sum + doc.length, 0) / documents.length;
const sources = new Map(knowledge.sources.map((source) => [source.id, source]));

// Match the Python coach's BM25 scoring against the same source passages.
function retrieveNotes(query: string, topics: string[]) {
  const terms = tokenize(query).map((term) => {
    const count = documents.filter((doc) => doc.terms.has(term)).length;
    return { term, weight: Math.log(1 + (documents.length - count + 0.5) / (count + 0.5)) };
  });
  return documents.filter(({ note }) => topics.includes(note.topic))
    .map(({ note, terms: frequencies, length }) => ({
      note,
      score: terms.reduce((total, { term, weight }) => {
        const frequency = frequencies.get(term) ?? 0;
        return total + weight * frequency * 2.5 / (frequency + 1.5 * (0.25 + 0.75 * length / averageLength));
      }, 0),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.note.id.localeCompare(b.note.id))
    .map(({ note }) => note);
}

function cue(note: Note, tone: Tip["tone"], text: string, evidence: Tip["evidence"] = null): Tip {
  return {
    id: note.id,
    tone,
    text: text.replace(/[.!]\s+(?=[A-Z])|;\s*/g, " · ").replace(/[.!]+$/, ""),
    evidence,
    source_ids: [note.source_id],
  };
}

export function browserCoaching(shot: ShotAnalysis, attempts: number): ShotCoaching {
  const { evidence, release_frame: release } = shot;
  const fit = evidence.browser_flight_fit;
  const approach = evidence.entry_angle_estimate;
  const angle = shot.entry_angle_deg;
  const validApproach = approach?.release_frame === release && approach.method === "observed_approach"
    && approach.ball_samples >= 5 && approach.spread_deg <= 8;
  const validFit = fit?.verified_measurement != null && fit.rim_confidence >= 0.62;
  const elbow = evidence.temporal_mechanics?.elbow_extension_angle_deg;
  const poseFrame = evidence.pose_sample_frame;
  const validElbow = elbow != null && evidence.pose_confidence >= 0.60 && poseFrame != null
    && evidence.motion_events?.timing_source !== "scene_motion";
  const metrics = new Map<string, NonNullable<Tip["evidence"]>>();
  if (angle != null && (validApproach || validFit)) {
    metrics.set("entry_angle", { metric: "entry_angle_deg", label: "Estimated entry angle", value: `${angle.toFixed(1)}°` });
  }
  if (validElbow) {
    metrics.set("elbow", {
      metric: "elbow_extension_angle_deg", label: "Elbow extension", value: `${elbow.toFixed(1)}°`,
      frame_start: Math.min(release, poseFrame),
      frame_end: Math.max(release, poseFrame),
    });
  }
  if (validFit && shot.release_height_m != null) {
    metrics.set("distance_adjustment", {
      metric: "release_height_m", label: "Estimated release height", value: `${shot.release_height_m.toFixed(2)} m`,
    });
  } else if (validFit && shot.release_speed_ms != null) {
    metrics.set("distance_adjustment", {
      metric: "release_speed_ms", label: "Estimated release speed", value: `${shot.release_speed_ms.toFixed(1)} m/s`,
    });
  }

  const topics = [...metrics.keys()];
  const query = topics.map((topic) => `${topic} ${metrics.get(topic)?.label}`).join(" ");
  const tips = retrieveNotes(query, topics).slice(0, 2).map((note) => {
    const metric = metrics.get(note.topic)!;
    if (note.topic === "elbow" && elbow != null && elbow >= 150) return cue(note, "positive", note.positive[0], metric);
    const value = note.topic === "entry_angle" ? `about ${metric.value}` : metric.value;
    return cue(note, "action", note.action[0].replace("{value}", value), metric);
  });
  const limited = tips.length === 0;
  if (limited) {
    const [footage] = retrieveNotes("footage camera recording confidence", ["footage"]);
    tips.push(cue(footage, "action", "Keep the camera steady and the shooter, ball and rim in frame"));
  }
  const [practice] = attempts < 3
    ? retrieveNotes("sample size attempts consistency repeat", ["sample_size"])
    : retrieveNotes("consistency repeat release variation", ["consistency"]);
  const practiceCue = attempts < 3
    ? "Add a few more shots to see what repeats"
    : "Take five shots from one spot to compare your releases";
  tips.push(cue(practice, "consistency", practiceCue, {
    metric: "session.attempts", label: "Analyzed shots", value: String(attempts),
  }));
  const references = [...new Set(tips.flatMap((tip) => tip.source_ids))].map((id) => sources.get(id)!);
  return {
    intro: limited ? "Limited tracking · Recording and practice tips" : `Here’s what stood out on Shot ${shot.id}`,
    limited,
    matched_source_count: references.length,
    tips,
    sources: references,
  };
}
