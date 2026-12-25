import { isCourtType, type CourtType } from "./courts.ts";
import { isTeam, isTeamColor, type Team, type TeamColors } from "./teams.ts";
export type Point = { x: number; y: number };
export const FLOOR_POINT = "floor-point";
export type PhotoEdge = "top" | "bottom" | "left" | "right";
export type Anchor = {
  id: string;
  landmark: string;
  image: Point;
  enabled: boolean;
  origin: "model" | "manual" | "sample";
  confidence: number;
  // Court feet of an unnamed point on a painted line
  floor?: Point;
  // How far the fitted view sat from the paint, as a fraction of the photo
  error?: number;
};
export type Contact = {
  id: string;
  label: string;
  image: Point;
  status: "uncertain" | "grounded" | "hidden" | "airborne";
  box?: [number, number, number, number];
  proposalAnkleKeypointCount?: 1 | 2;
  proposalAnkles?: Point[];
  proposalAnkleOutsideBoxWithinMargin?: boolean;
  boxImageEdges?: PhotoEdge[];
  // Which side their uniform matched, or the side a person picked
  team?: Team;
  // Kept for older saved projects that recorded only whether any edge was touched
  boxTouchesImageEdge?: boolean;
};
export type MeasurePoint = { image: Point; contactId?: string };
export type Measurement = { id: string; a: MeasurePoint; b: MeasurePoint };
export type Attribution = {
  title: string;
  creator: string;
  license: string;
  url: string;
};
// What the automatic court search reported for the current anchors
export type Recognition = {
  level: "strong" | "fair" | "weak";
  score: number;
};
export type VideoFrameSource = { seconds: number; duration: number };
export type FloorProject = {
  version: 1;
  id: string;
  name: string;
  imageId: string;
  width: number;
  height: number;
  anchors: Anchor[];
  contacts: Contact[];
  measurements: Measurement[];
  reviewed: boolean;
  units: "ft" | "m";
  regions: { paint: boolean; corners: boolean; restricted: boolean };
  // Projects saved before court types existed used the NBA half court
  court?: CourtType;
  recognition?: Recognition;
  // The uniform colors the teams were sorted by
  teamColors?: TeamColors;
  attribution?: Attribution;
  videoFrame?: VideoFrameSource;
  updatedAt: string;
};
export type StoredProject = {
  project: FloorProject;
  image: Blob;
  // Older saved projects acquire a revision on their next successful save
  revision?: string;
};
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_PIXELS = 24_000_000;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 600;
export const MAX_PROJECTS = 20;
export const MAX_LIBRARY_BYTES = 200 * 1024 * 1024;
export const id = () => crypto.randomUUID();
export function nextContactLabel(contacts: readonly Pick<Contact, "label">[]) {
  const used = new Set(contacts.map((contact) => contact.label));
  for (let label = 1; ; label++)
    if (!used.has(String(label))) return String(label);
}
export const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
export function point(v: unknown): v is Point {
  const p = v as Point;
  return !!p && finite(p.x) && finite(p.y);
}
export function imagePoint(v: unknown): v is Point {
  return point(v) && v.x >= 0 && v.x <= 1 && v.y >= 0 && v.y <= 1;
}
const text = (v: unknown, max: number) =>
  typeof v === "string" && v.length > 0 && v.length <= max;
const LANDMARK_IDS = new Set([
  "baseline-left",
  "corner-left",
  "lane-left-base",
  "lane-right-base",
  "corner-right",
  "baseline-right",
  "free-left",
  "free-center",
  "free-right",
  "three-left",
  "three-right",
  "half-left",
  "half-right",
  "three-top",
  "wing-left",
  "wing-right",
  "circle-top",
  "center-top",
  "half-center",
  "restricted-top",
  FLOOR_POINT,
]);
const unique = (v: { id: string }[]) =>
  new Set(v.map((x) => x.id)).size === v.length;
export function validateProject(v: unknown): v is FloorProject {
  if (!v || typeof v !== "object") return false;
  const p = v as FloorProject;
  if (
    p.version !== 1 ||
    !text(p.id, 100) ||
    !text(p.imageId, 100) ||
    !text(p.name, 80) ||
    !Number.isInteger(p.width) ||
    !Number.isInteger(p.height) ||
    p.width < 1 ||
    p.height < 1 ||
    Math.max(p.width, p.height) > 2048 ||
    !["ft", "m"].includes(p.units) ||
    typeof p.reviewed !== "boolean" ||
    !p.regions ||
    ![p.regions.paint, p.regions.corners, p.regions.restricted].every(
      (v) => typeof v === "boolean",
    ) ||
    typeof p.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(p.updatedAt))
  )
    return false;
  if (
    !Array.isArray(p.anchors) ||
    p.anchors.length > 64 ||
    !p.anchors.every(
      (a) =>
        a &&
        text(a.id, 100) &&
        LANDMARK_IDS.has(a.landmark) &&
        imagePoint(a.image) &&
        typeof a.enabled === "boolean" &&
        ["manual", "model", "sample"].includes(a.origin) &&
        finite(a.confidence) &&
        a.confidence >= 0 &&
        a.confidence <= 1 &&
        (a.landmark === FLOOR_POINT
          ? point(a.floor) &&
            a.floor.x >= -5 &&
            a.floor.x <= 55 &&
            a.floor.y >= -5 &&
            a.floor.y <= 50
          : a.floor === undefined) &&
        (a.error === undefined ||
          (finite(a.error) && a.error >= 0 && a.error <= 0.1)),
    ) ||
    !unique(p.anchors)
  )
    return false;
  if (
    !Array.isArray(p.contacts) ||
    p.contacts.length > 40 ||
    !p.contacts.every(
      (c) =>
        c &&
        text(c.id, 100) &&
        text(c.label, 40) &&
        imagePoint(c.image) &&
        ["uncertain", "grounded", "hidden", "airborne"].includes(c.status) &&
        (c.team === undefined || isTeam(c.team)) &&
        (c.proposalAnkleKeypointCount === undefined ||
          c.proposalAnkleKeypointCount === 1 ||
          c.proposalAnkleKeypointCount === 2) &&
        (c.proposalAnkleOutsideBoxWithinMargin === undefined ||
          typeof c.proposalAnkleOutsideBoxWithinMargin === "boolean") &&
        (c.proposalAnkles === undefined ||
          (Array.isArray(c.proposalAnkles) &&
            c.proposalAnkles.length >= 1 &&
            c.proposalAnkles.length <= 2 &&
            c.proposalAnkles.every(imagePoint) &&
            (c.proposalAnkleKeypointCount === undefined ||
              c.proposalAnkleKeypointCount === c.proposalAnkles.length))) &&
        (c.boxImageEdges === undefined ||
          (Array.isArray(c.boxImageEdges) &&
            c.boxImageEdges.length <= 4 &&
            c.boxImageEdges.every((edge) =>
              ["top", "bottom", "left", "right"].includes(edge),
            ) &&
            new Set(c.boxImageEdges).size === c.boxImageEdges.length &&
            (c.boxTouchesImageEdge === undefined ||
              c.boxTouchesImageEdge === (c.boxImageEdges.length > 0)))) &&
        (c.boxTouchesImageEdge === undefined ||
          typeof c.boxTouchesImageEdge === "boolean") &&
        (!c.box ||
          (Array.isArray(c.box) &&
            c.box.length === 4 &&
            c.box.every((n) => finite(n) && n >= 0 && n <= 1) &&
            c.box[0] < c.box[2] &&
            c.box[1] < c.box[3])),
    ) ||
    !unique([...p.anchors, ...p.contacts])
  )
    return false;
  const mp = (m: MeasurePoint) =>
    m &&
    imagePoint(m.image) &&
    (m.contactId === undefined || p.contacts.some((c) => c.id === m.contactId));
  if (
    !Array.isArray(p.measurements) ||
    p.measurements.length > 20 ||
    !p.measurements.every((m) => m && text(m.id, 100) && mp(m.a) && mp(m.b)) ||
    !unique(p.measurements)
  )
    return false;
  if (p.videoFrame !== undefined && !validVideoFrameSource(p.videoFrame))
    return false;
  if (p.court !== undefined && !isCourtType(p.court)) return false;
  if (
    p.teamColors !== undefined &&
    (!p.teamColors ||
      typeof p.teamColors !== "object" ||
      ![p.teamColors.home, p.teamColors.away].every(
        (c) => c === undefined || isTeamColor(c),
      ))
  )
    return false;
  if (
    p.recognition !== undefined &&
    (!p.recognition ||
      !["strong", "fair", "weak"].includes(p.recognition.level) ||
      !finite(p.recognition.score) ||
      p.recognition.score < 0 ||
      p.recognition.score > 1)
  )
    return false;
  if (
    p.attribution &&
    (!text(p.attribution.title, 250) ||
      !text(p.attribution.creator, 250) ||
      !text(p.attribution.license, 100) ||
      !/^https:\/\//.test(p.attribution.url) ||
      p.attribution.url.length > 1000)
  )
    return false;
  return true;
}
export function validVideoFrameSource(v: unknown): v is VideoFrameSource {
  const f = v as VideoFrameSource;
  return (
    !!f &&
    finite(f.seconds) &&
    finite(f.duration) &&
    f.duration > 0 &&
    f.duration <= MAX_VIDEO_SECONDS &&
    f.seconds >= 0 &&
    f.seconds <= f.duration
  );
}
export function newProject(
  width: number,
  height: number,
  name: string,
): FloorProject {
  return {
    version: 1,
    id: id(),
    imageId: id(),
    name: name.slice(0, 80) || "Untitled photo",
    width,
    height,
    anchors: [],
    contacts: [],
    measurements: [],
    reviewed: false,
    units: "ft",
    regions: { paint: false, corners: false, restricted: false },
    updatedAt: new Date().toISOString(),
  };
}
export type InferenceRequest = {
  type: "analyze";
  imageId: string;
  jobId: string;
  revision: number;
  image: ImageBitmap;
  // Restricts the search to a court type the person picked
  court?: CourtType;
  // Breaks near ties · Other frames of the same clip already showed this court
  likely?: CourtType;
};
export type InferenceResponse = {
  imageId: string;
  jobId: string;
  revision: number;
} & (
  | { type: "progress"; message: string }
  | { type: "error"; message: string }
  | {
      type: "result";
      anchors: Anchor[];
      // Landmarks for the other basket, when a full court is in view
      otherHalf?: Anchor[];
      contacts: Contact[];
      provider: "webgpu" | "wasm";
      warnings: string[];
      court?: CourtType;
      recognition?: Recognition;
      teamColors?: TeamColors;
    }
);
export function validResponse(v: unknown): v is InferenceResponse {
  if (!v || typeof v !== "object") return false;
  const r = v as InferenceResponse;
  if (
    !text(r.imageId, 100) ||
    !text(r.jobId, 100) ||
    !Number.isSafeInteger(r.revision) ||
    r.revision < 0
  )
    return false;
  if (r.type === "progress" || r.type === "error") return text(r.message, 1000);
  if (
    r.type !== "result" ||
    !["webgpu", "wasm"].includes(r.provider) ||
    !Array.isArray(r.warnings) ||
    r.warnings.length > 10 ||
    !r.warnings.every((s) => text(s, 1000))
  )
    return false;
  return [r.anchors, ...(r.otherHalf === undefined ? [] : [r.otherHalf])].every(
    (anchors) =>
      validateProject({
        ...newProject(1, 1, "response"),
        anchors,
        contacts: r.contacts,
        ...(r.court === undefined ? {} : { court: r.court }),
        ...(r.teamColors === undefined ? {} : { teamColors: r.teamColors }),
        ...(r.recognition === undefined ? {} : { recognition: r.recognition }),
      }),
  );
}
