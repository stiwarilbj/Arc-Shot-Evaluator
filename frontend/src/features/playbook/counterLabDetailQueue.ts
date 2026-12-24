import type { CounterLabRequest } from "./counterLabTypes.ts";

type DetailRequest = Extract<CounterLabRequest, { type: "details" }>;

/** Keep only the latest selection before preparing dedicated transfer buffers. */
export function createCounterLabDetailQueue(respond: (request: DetailRequest) => void) {
  let pending: DetailRequest | null = null, latestId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    request(request: DetailRequest) {
      pending = request; latestId = request.detailId;
      // Yield to queued worker messages, rather than a microtask that would run
      // before the next selection message can supersede this one.
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        const latest = pending;
        pending = null;
        timer = undefined;
        if (latest) respond(latest);
      }, 0);
    },
    /** Whether another replay was asked for since this one */
    newer: (request: DetailRequest) => latestId !== request.detailId,
    release(id: string) {
      if (pending?.id !== id) return;
      pending = null;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
