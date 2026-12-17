import type { ShotAnalysis } from "../domain/analysisTypes";

const key = "arc-coach-drills-v1";
let memory: string[][] = [];

// Keep only public library IDs, grouped by shot position. Never save filenames,
// measurements or shooter labels here. A saved review gets its own snapshot.
export function previousDrills() {
  if (memory.length) return memory;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((row) => Array.isArray(row) && row.every((id) => typeof id === "string"))) {
        return parsed as string[][];
      }
    }
  } catch { /* Storage can be disabled. */ }
  return memory;
}

export function rememberDrills(shots: ShotAnalysis[], previous: string[][]) {
  memory = shots.slice(0, 100).map((shot, i) => [
    ...(shot.coaching?.tips.map((tip) => tip.id) ?? []), ...(previous[i] ?? []),
  ].slice(0, 9));
  try {
    window.localStorage.setItem(key, JSON.stringify(memory));
  } catch { /* Use the in-memory history if writes fail. */ }
}
