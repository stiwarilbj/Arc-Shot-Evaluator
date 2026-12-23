import type { ProcessingMode } from "./analysisTypes";

export const PROCESSING_MODE_OPTIONS: ReadonlyArray<{
  value: ProcessingMode;
  label: string;
  description: string;
}> = [
  { value: "fast", label: "Fast", description: "Quicker scan · basic release checks" },
  { value: "normal", label: "Normal", description: "More frames · more release checks" },
  { value: "deep", label: "Deep", description: "Longest scan · most release checks" },
];

export function isProcessingMode(value: unknown): value is ProcessingMode {
  return value === "fast" || value === "normal" || value === "deep";
}

export function processingModeLabel(value: unknown) {
  return PROCESSING_MODE_OPTIONS.find((option) => option.value === value)?.label ?? "Normal";
}

export interface BrowserScanPlan {
  /** Frames between looks for the ball and hoop across the whole video. */
  searchStride: number;
  /** Frames between looks while the ball is near the hoop. The rim needs these in every mode. */
  rimStride: number;
  /** Frames between player pose samples around a release. */
  poseStride: number;
}

/** Choose which frames to read. Strides share a grid so each frame is read at most once. */
export function browserScanPlan(mode: ProcessingMode, fps: number, durationSeconds: number): BrowserScanPlan {
  const rimStride = Math.max(1, Math.round(fps / 30));
  const grid = fps / rimStride;
  const rate = { fast: 6, normal: 7.5, deep: 10 }[mode];
  // Shots are still found at four looks a second, which keeps long practice videos manageable.
  const searchRate = Math.max(4, Math.min(rate, 900 / Math.max(1, durationSeconds)));
  return {
    rimStride,
    searchStride: rimStride * Math.max(1, Math.round(grid / searchRate)),
    poseStride: rimStride * 2,
  };
}
