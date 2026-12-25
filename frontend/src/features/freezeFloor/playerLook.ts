// Tells players from referees, coaches, and the crowd, and one uniform from another
// Two small networks look at each person · See scripts/freeze-floor-player-model
import type { Pixels } from "./courtFit.ts";
import { resample, type Window } from "./courtSearch.ts";
import type { Look } from "./teams.ts";

export const LOOK_WIDTH = 96,
  LOOK_HEIGHT = 160,
  // How much someone looks like a player, then sixteen numbers about the uniform
  LOOK_CHANNELS = 17;
export type LookInput = {
  data: Float32Array; // One picture after another, each as red, green, blue
  count: number;
  width: number;
  height: number;
};
export type LookRun = (input: LookInput) => Promise<Float32Array>;
type Box = readonly [number, number, number, number]; // Photo fractions

/** The whole person with a little of what surrounds them, never stretched */
export function lookWindow(
  box: Box,
  photo: { width: number; height: number },
): Window {
  const width = (box[2] - box[0]) * photo.width,
    height = (box[3] - box[1]) * photo.height,
    scale = Math.max(
      (width * 1.2) / LOOK_WIDTH,
      (height * 1.12) / LOOK_HEIGHT,
      1e-3,
    );
  return {
    left: ((box[0] + box[2]) / 2) * photo.width - (scale * LOOK_WIDTH) / 2,
    top: ((box[1] + box[3]) / 2) * photo.height - (scale * LOOK_HEIGHT) / 2,
    width: scale * LOOK_WIDTH,
    height: scale * LOOK_HEIGHT,
  };
}
/** What each person looks like, in the order of the boxes */
export async function playerLooks(
  pixels: Pixels,
  boxes: Box[],
  run: LookRun,
): Promise<Look[]> {
  if (!boxes.length) return [];
  const size = LOOK_WIDTH * LOOK_HEIGHT * 3,
    data = new Float32Array(size * boxes.length);
  boxes.forEach((box, i) =>
    data.set(
      resample(pixels, lookWindow(box, pixels), LOOK_WIDTH, LOOK_HEIGHT),
      i * size,
    ),
  );
  const found = await run({
    data,
    count: boxes.length,
    width: LOOK_WIDTH,
    height: LOOK_HEIGHT,
  });
  if (
    found.length !== boxes.length * LOOK_CHANNELS ||
    !found.every(Number.isFinite)
  )
    throw new RangeError("Invalid player look predictions");
  return boxes.map((_, i) => {
    const [player, ...kit] = found.subarray(
      i * LOOK_CHANNELS,
      (i + 1) * LOOK_CHANNELS,
    );
    return { player: 1 / (1 + Math.exp(-player)), kit };
  });
}
