import { recordCounterLabTrial } from "./counterLabEngine.ts";
import { playPossession, possessionDraft, possessionSeed } from "./counterLabSampling.ts";
import type { PackedCounterLabTrial } from "./counterLabTrialCache.ts";
import type { CounterLabAI, CounterLabMode, CounterLabPossession, CounterLabProfile } from "./counterLabTypes.ts";
import type { PlaybookDraft } from "./types.ts";

export type PossessionJob = { draft: PlaybookDraft; profile: CounterLabProfile; mode: CounterLabMode; ai?: CounterLabAI; indexes: number[] };
/** Plays possessions somewhere. Every runner gives the same answers. */
export type PossessionRunner = {
  /** How many jobs are worth handing over at once */
  size: number;
  play: (job: PossessionJob) => Promise<CounterLabPossession[]>;
  /** The first possession of the job again, with its full replay */
  record: (job: PossessionJob) => Promise<PackedCounterLabTrial>;
};
type Work = "play" | "record";
export type RunnerRequest = { jobId: number; work: Work; job: PossessionJob };
export type RunnerResponse = { jobId: number; result: CounterLabPossession[] | PackedCounterLabTrial } | { jobId: number; error: string };

const aborted = () => new DOMException("Analysis cancelled", "AbortError");
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const localRunner: PossessionRunner = {
  size: 1,
  async play({ draft, profile, mode, ai, indexes }) {
    const possessions: CounterLabPossession[] = [];
    for (const index of indexes) {
      possessions.push(playPossession(draft, profile, mode, ai, index));
      // A macrotask lets a waiting cancel or replay request through.
      await breathe();
    }
    return possessions;
  },
  record: (job) => recordPossession(job, job.indexes[0], () => false),
};

type Helper = Pick<Worker, "postMessage" | "terminate"> & { onmessage: ((event: MessageEvent<RunnerResponse>) => void) | null; onerror: ((event: ErrorEvent) => void) | null };
/** Spread jobs over helper workers. A browser that can't start them, or one that
 * stops partway, still finishes: its jobs are played here instead. */
export function createHelperRunner(size: number, start: () => Helper, fallback: PossessionRunner = localRunner): PossessionRunner {
  type Seat = { helper: Helper; busy: Map<number, { work: Work; job: PossessionJob; settle: (result: Promise<never>) => void }> };
  const seats: Seat[] = [];
  let nextId = 1, broken = false;
  function giveUp() {
    broken = true;
    for (const seat of seats.splice(0)) {
      seat.helper.terminate();
      for (const { work, job, settle } of seat.busy.values()) settle(fallback[work](job) as Promise<never>);
    }
  }
  function seatFor(): Seat | null {
    if (broken) return null;
    const free = seats.slice().sort((a, b) => a.busy.size - b.busy.size)[0];
    if (free && (free.busy.size === 0 || seats.length >= size)) return free;
    try {
      const seat: Seat = { helper: start(), busy: new Map() };
      seat.helper.onmessage = ({ data }) => {
        const waiting = seat.busy.get(data.jobId);
        if (!waiting) return;
        seat.busy.delete(data.jobId);
        waiting.settle("error" in data ? Promise.reject(new Error(data.error)) : Promise.resolve(data.result as never));
      };
      seat.helper.onerror = (event) => { event.preventDefault?.(); giveUp(); };
      seats.push(seat);
      return seat;
    } catch { giveUp(); return null; }
  }
  function hand<T>(work: Work, job: PossessionJob): Promise<T> {
    const seat = seatFor();
    if (!seat) return fallback[work](job) as Promise<T>;
    return new Promise<T>((resolve) => {
      const jobId = nextId++;
      seat.busy.set(jobId, { work, job, settle: resolve });
      seat.helper.postMessage({ jobId, work, job } satisfies RunnerRequest);
    });
  }
  return { get size() { return broken ? fallback.size : size; }, play: (job) => hand("play", job), record: (job) => hand("record", job) };
}

/** Run every task, a few at a time, and stop starting new ones once cancelled. */
export async function runTogether<T>(limit: () => number, tasks: ReadonlyArray<() => Promise<T>>, shouldCancel: () => boolean): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0, failed = false;
  const lane = async () => {
    while (next < tasks.length && !failed) {
      if (shouldCancel()) throw aborted();
      const index = next++;
      try { results[index] = await tasks[index](); } catch (error) { failed = true; throw error; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit(), tasks.length)) }, lane));
  if (shouldCancel()) throw aborted();
  return results;
}

/** A possession with its full replay, the same one the runner scored. */
export async function recordPossession({ draft, profile, mode, ai }: Omit<PossessionJob, "indexes">, index: number, shouldCancel: () => boolean, isRepair = false): Promise<PackedCounterLabTrial> {
  const trial = await recordCounterLabTrial(possessionDraft(draft, index), profile, mode, ai, possessionSeed(index), shouldCancel, isRepair);
  return { ...trial, summary: { ...trial.summary, ending: { ...trial.summary.ending, index } } };
}
