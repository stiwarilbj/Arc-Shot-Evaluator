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

export function browserSamplingPlan(mode: ProcessingMode, durationSeconds: number) {
  const duration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 1;
  const plan = mode === "fast"
    ? { framesPerSecond: 2, minimum: 14, maximum: 80, candidateLimit: 4 }
    : mode === "deep"
      ? { framesPerSecond: 7.5, minimum: 30, maximum: 220, candidateLimit: 10 }
      : { framesPerSecond: 3.75, minimum: 22, maximum: 120, candidateLimit: 7 };
  return {
    sampleCount: Math.min(plan.maximum, Math.max(plan.minimum, Math.round(duration * plan.framesPerSecond))),
    candidateLimit: plan.candidateLimit,
  };
}
