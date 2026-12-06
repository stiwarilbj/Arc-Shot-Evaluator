import type { ProcessingMode } from "./analysisTypes";

export const PROCESSING_MODE_OPTIONS: ReadonlyArray<{
  value: ProcessingMode;
  label: string;
  description: string;
}> = [
  { value: "fast", label: "Fast", description: "Quicker scan · more motion checks" },
  { value: "normal", label: "Normal", description: "More frames · improved shooter tracking" },
  { value: "deep", label: "Deep", description: "Longest scan · most checks" },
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
    ? { framesPerSecond: 1.75, minimum: 12, maximum: 72, candidateLimit: 4 }
    : mode === "deep"
      ? { framesPerSecond: 6, minimum: 24, maximum: 180, candidateLimit: 10 }
      : { framesPerSecond: 3.25, minimum: 18, maximum: 108, candidateLimit: 7 };
  return {
    sampleCount: Math.min(plan.maximum, Math.max(plan.minimum, Math.round(duration * plan.framesPerSecond))),
    candidateLimit: plan.candidateLimit,
  };
}
