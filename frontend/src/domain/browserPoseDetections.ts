import type { BrowserPoseFrame, PoseKeypoint } from "./analysisTypes";

type Box = NonNullable<BrowserPoseFrame["box"]>;

/** A clear detection can start following someone. A faint one, from blur or compression, can only continue. */
const CLEAR_PERSON = 0.38;
const FAINT_PERSON = 0.2;

function overlap(first: Box, second: Box) {
  const width = Math.max(0, Math.min(first[2], second[2]) - Math.max(first[0], second[0]));
  const height = Math.max(0, Math.min(first[3], second[3]) - Math.max(first[1], second[1]));
  const intersection = width * height;
  const area = (box: Box) => (box[2] - box[0]) * (box[3] - box[1]);
  return intersection / (area(first) + area(second) - intersection);
}

/** Decode the YOLO11n-pose export into coordinates in the original video. */
export function decodePoseDetections(
  values: Float32Array, count: number, frame: number, scale: number, left: number, top: number,
) {
  const candidates: Array<BrowserPoseFrame & { box: Box }> = [];
  for (let index = 0; index < count; index++) {
    const read = (channel: number) => values[channel * count + index];
    const confidence = read(4);
    if (confidence < FAINT_PERSON) continue;
    const x = (read(0) - left) / scale;
    const y = (read(1) - top) / scale;
    const halfWidth = read(2) / (2 * scale);
    const halfHeight = read(3) / (2 * scale);
    if (halfWidth <= 0 || halfHeight < 12) continue;
    const box: Box = [x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight];
    const keypoints = Array.from({ length: 17 }, (_, joint): PoseKeypoint => [
      (read(5 + joint * 3) - left) / scale,
      (read(6 + joint * 3) - top) / scale,
      read(7 + joint * 3),
    ]);
    candidates.push({ frame, confidence, box, keypoints });
  }
  candidates.sort((first, second) => second.confidence - first.confidence);
  const selected: typeof candidates = [];
  for (const candidate of candidates) {
    if (selected.every((existing) => overlap(existing.box, candidate.box) < 0.5)) selected.push(candidate);
    if (selected.length === 20) break;
  }
  return selected;
}

/** Turn a pose found in a flipped picture back around, swapping left and right joints with it. */
export function mirrorPose(pose: BrowserPoseFrame, center: number): BrowserPoseFrame {
  const flip = (x: number) => 2 * center - x;
  return {
    ...pose,
    box: pose.box && [flip(pose.box[2]), pose.box[1], flip(pose.box[0]), pose.box[3]],
    // The nose comes first, then every joint is a left and right pair.
    keypoints: pose.keypoints.map((_, index): PoseKeypoint => {
      const [x, y, confidence] = pose.keypoints[index === 0 ? 0 : index % 2 ? index + 1 : index - 1];
      return [flip(x), y, confidence];
    }),
  };
}

function anchor(pose: BrowserPoseFrame, box: Box) {
  const hips = pose.keypoints.slice(11, 13).filter((joint) => joint[2] >= 0.4);
  return hips.length
    ? hips.reduce(([x, y], joint) => [x + joint[0] / hips.length, y + joint[1] / hips.length], [0, 0])
    : [(box[0] + box[2]) / 2, box[1] + 0.6 * (box[3] - box[1])];
}

/** Associate neighboring detections one-to-one before looking for the ball leaving a wrist. */
export function trackPoseDetections(samples: BrowserPoseFrame[][], fps: number) {
  type Track = BrowserPoseFrame & { box: Box; track_id: string };
  const tracks = new Map<string, Track>();
  const frames: Track[] = [];
  let sequence = 0;
  for (const sample of samples) {
    if (!sample.length) continue;
    for (const [id, previous] of tracks) {
      if (sample[0].frame - previous.frame > fps * 0.25) tracks.delete(id);
    }
    const detections = sample.filter((pose): pose is BrowserPoseFrame & { box: Box } => Boolean(pose.box));
    const matches = detections.flatMap((pose, index) => {
      const [x, y] = anchor(pose, pose.box);
      const height = pose.box[3] - pose.box[1];
      return [...tracks.values()].flatMap((track) => {
        const previousHeight = track.box[3] - track.box[1];
        const [previousX, previousY] = anchor(track, track.box);
        const scale = Math.max(height, previousHeight);
        const distance = Math.hypot(x - previousX, y - previousY) / scale;
        const heightChange = Math.abs(height - previousHeight) / scale;
        return distance <= 0.22 && heightChange < 0.4
          ? [{ index, id: track.track_id, cost: distance + heightChange * 0.13 + (1 - overlap(pose.box, track.box)) * 0.14
            + (pose.confidence < CLEAR_PERSON ? 0.1 : 0) }]
          : [];
      });
    }).sort((first, second) => first.cost - second.cost);
    const assignments = new Map<number, string>();
    const used = new Set<string>();
    for (const match of matches) {
      if (assignments.has(match.index) || used.has(match.id)) continue;
      assignments.set(match.index, match.id);
      used.add(match.id);
    }
    detections.forEach((pose, index) => {
      if (!assignments.has(index) && pose.confidence < CLEAR_PERSON) return;
      const id = assignments.get(index) ?? `person-${++sequence}`;
      const tracked = { ...pose, track_id: id };
      tracks.set(id, tracked);
      frames.push(tracked);
    });
  }
  return frames;
}
