import type { BrowserPoseFrame, BrowserRimFrame } from "../domain/analysisTypes";
import type { FrameRegion } from "./videoFrames";

/** Messages between the page and the vision workers. */
export const DETECTOR_SIZE = 512;

export interface DetectorInput {
  bitmap: ImageBitmap;
  region: FrameRegion;
  /** Read the picture flipped. Averaging a flipped view evens out the pose model's mistakes. */
  mirrored?: boolean;
}

export interface DetectorRequest {
  id: number;
  frame: number;
  ball?: DetectorInput;
  pose?: DetectorInput;
}

export interface DetectorReply {
  ball?: Pick<BrowserRimFrame, "balls" | "rim">;
  poses?: BrowserPoseFrame[];
}

export interface DetectorModels {
  ball: boolean;
  pose: boolean;
}

export type DetectorMessage = { type: "load"; id: number; models: DetectorModels } | ({ type: "detect" } & DetectorRequest);
