// Turns a fitted court view into landmarks a person can check and move
import {
  arcJoin,
  CENTER_X,
  COURTS,
  courtMarks,
  type CourtMark,
  type CourtType,
} from "./courts.ts";
import { sharpen, type CourtFit, type Pixels } from "./courtFit.ts";
import { anchorCourt, hull, landmarksFor } from "./geometry.ts";
import {
  FLOOR_POINT,
  id,
  type Anchor,
  type FloorProject,
  type Point,
  type Recognition,
} from "./types.ts";

const MAX_LINE_POINTS = 8;
function area(p: Point[]) {
  return (
    Math.abs(
      p.reduce((s, q, i) => {
        const r = p[(i + 1) % p.length];
        return s + q.x * r.y - q.y * r.x;
      }, 0),
    ) / 2
  );
}
function toPhoto(h: number[], p: Point, width: number, height: number) {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  if (!(w > 1e-9)) return null;
  const q = {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / w / width,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / w / height,
  };
  return q.x >= 0 && q.x <= 1 && q.y >= 0 && q.y <= 1 ? q : null;
}
function onMark(p: Point, mark: CourtMark, tolerance = 0.6) {
  if (mark.center) {
    const dx = p.x - mark.center.x,
      dy = p.y - mark.center.y;
    if (Math.abs(Math.hypot(dx, dy) - mark.radius!) > tolerance) return false;
    const full = mark.end! - mark.start!;
    if (full > 6) return true;
    const a = (Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2),
      slack = tolerance / mark.radius!;
    return a >= mark.start! - slack && a <= mark.end! + slack;
  }
  const { from, to, length } = mark,
    t =
      ((p.x - from!.x) * (to!.x - from!.x) +
        (p.y - from!.y) * (to!.y - from!.y)) /
      length,
    along = Math.max(0, Math.min(length, t)),
    q = mark.at(along).point;
  return Math.hypot(q.x - p.x, q.y - p.y) <= tolerance;
}
// Only floor points lying on a marking the photo actually shows are offered
export function anchorsFromFit(
  fit: CourtFit,
  width: number,
  height: number,
): Anchor[] {
  const marks = courtMarks(fit.court),
    seen = fit.supported.map((i) => marks[i]).filter(Boolean),
    error = Math.min(0.1, fit.residual / Math.hypot(width, height)),
    make = (landmark: string, image: Point, floor?: Point): Anchor => ({
      id: id(),
      landmark,
      image,
      enabled: true,
      origin: "model",
      confidence: Math.max(0, Math.min(1, fit.score)),
      ...(floor ? { floor } : {}),
      error,
    });
  const anchors: Anchor[] = [],
    points: Point[] = [];
  for (const l of landmarksFor(fit.court)) {
    const image = toPhoto(fit.h, l.court, width, height);
    if (!image || !seen.some((m) => onMark(l.court, m))) continue;
    anchors.push(make(l.id, image));
    points.push(l.court);
  }
  // Unnamed line points extend the checked floor to the paint that is visible
  const extra: { floor: Point; image: Point }[] = [];
  for (const mark of seen)
    for (let d = 0; d <= mark.length + 1e-6; d += 1) {
      const floor = mark.at(Math.min(d, mark.length)).point,
        image = toPhoto(fit.h, floor, width, height);
      if (image) extra.push({ floor, image });
    }
  const whole = area(hull([...points, ...extra.map((e) => e.floor)]));
  for (let n = 0; n < MAX_LINE_POINTS && extra.length; n++) {
    const covered = points.length > 2 ? area(hull(points)) : 0;
    if (points.length >= 5 && covered > whole * 0.96) break;
    let best = -1,
      gain = -1;
    extra.forEach((e, i) => {
      const lonely = points.length
        ? Math.min(
            ...points.map((p) => Math.hypot(p.x - e.floor.x, p.y - e.floor.y)),
          )
        : 1;
      if (lonely < 1.5) return;
      // Until an area exists, the point farthest from the others wins
      const next =
          points.length > 1 ? area(hull([...points, e.floor])) - covered : 0,
        value = next * 100 + lonely;
      if (value > gain) {
        gain = value;
        best = i;
      }
    });
    if (best < 0) break;
    const { floor, image } = extra[best];
    anchors.push(
      make(FLOOR_POINT, image, {
        x: Math.round(floor.x * 1000) / 1000,
        y: Math.round(floor.y * 1000) / 1000,
      }),
    );
    points.push(floor);
  }
  return anchors.length >= 4 ? anchors : [];
}
// Pull an alignment that is already close onto the paint in the picture
export async function snapAnchors(
  project: FloorProject,
  h: number[],
  blob: Blob,
): Promise<{ anchors: Anchor[]; residual: number } | null> {
  const bitmap = await createImageBitmap(blob);
  let pixels: Pixels;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("This browser could not read the picture");
    context.drawImage(bitmap, 0, 0);
    pixels = {
      data: context.getImageData(0, 0, canvas.width, canvas.height).data,
      width: canvas.width,
      height: canvas.height,
      channels: 4,
    };
  } finally {
    bitmap.close();
  }
  return snapToPaint(project, h, pixels);
}
export function snapToPaint(
  project: Pick<FloorProject, "anchors" | "court">,
  h: number[],
  pixels: Pixels,
): { anchors: Anchor[]; residual: number } | null {
  const court: CourtType = project.court ?? "nba",
    { width, height } = pixels,
    c = COURTS[court];
  // Alignments use photo fractions · The paint search works in pixels, with the
  // visible floor in front of the camera
  const center = { x: CENTER_X, y: Math.min(arcJoin(c) + 6, c.length / 2) },
    placed = project.anchors.find((a) => a.enabled && anchorCourt(a, court)),
    front = (placed && anchorCourt(placed, court)) || center,
    sign = h[6] * front.x + h[7] * front.y + h[8] < 0 ? -1 : 1,
    view = h.map((v, i) => sign * v * (i < 3 ? width : i < 6 ? height : 1));
  // A hand-placed view can start farther away than an automatic one
  let best: ReturnType<typeof sharpen> = null;
  for (const reach of [0.022, 0.012, 0.006]) {
    const from: number[] = best?.h ?? view,
      next = sharpen(from, court, pixels, {
        reach: Math.max(5, width * reach),
      });
    if (next && (!best || next.matched >= best.matched * 0.9)) best = next;
  }
  if (!best || best.share < 0.25) return null;
  const error = Math.min(0.1, best.residual / Math.hypot(width, height));
  const anchors = project.anchors.map((a) => {
    const floor = a.enabled ? anchorCourt(a, court) : null,
      image = floor && toPhoto(best.h, floor, width, height);
    return image
      ? { ...a, image, error }
      : a.enabled
        ? { ...a, enabled: false }
        : a;
  });
  return anchors.filter((a) => a.enabled).length >= 4
    ? { anchors, residual: best.residual }
    : null;
}
export function recognitionOf(fit: CourtFit): Recognition | null {
  const level = fitLevel(fit);
  return level ? { level, score: Math.max(0, Math.min(1, fit.score)) } : null;
}
// How much independent court evidence a fit needs before it is shown · Checked by
// eye on photographs that never took part in training or in the final comparison
export function fitLevel(fit: CourtFit): Recognition["level"] | null {
  if (fit.directions < 2 || fit.marks < 5 || fit.agreement < 0.3) return null;
  if (
    fit.score >= 0.8 &&
    fit.marks >= 8 &&
    fit.agreement >= 0.6 &&
    fit.sharpened
  )
    return "strong";
  if (fit.score >= 0.7 && fit.agreement >= 0.45) return "fair";
  return fit.score >= 0.64 ? "weak" : null;
}
