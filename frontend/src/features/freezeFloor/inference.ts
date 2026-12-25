import type { CourtType } from "./courts.ts";
import { id, validResponse, type InferenceResponse } from "./types.ts";
type Result = Extract<InferenceResponse, { type: "result" }>;
// The worker keeps its models between pictures so paused video frames answer
// quickly · A cancelled or failed job always gets a fresh worker
const IDLE_MS = 120000;
let resting: Worker | null = null,
  idle: ReturnType<typeof setTimeout> | undefined;
export function releaseAnalysis() {
  clearTimeout(idle);
  resting?.terminate();
  resting = null;
}
function take(): Worker {
  clearTimeout(idle);
  const worker =
    resting ??
    new Worker(new URL("./inference.worker.ts", import.meta.url), {
      type: "module",
    });
  resting = null;
  return worker;
}
function rest(worker: Worker) {
  releaseAnalysis();
  worker.onmessage = worker.onerror = worker.onmessageerror = null;
  resting = worker;
  idle = setTimeout(releaseAnalysis, IDLE_MS);
}
export async function analyzePhoto(
  blob: Blob,
  imageId: string,
  revision: number,
  signal: AbortSignal,
  onProgress: (s: string) => void,
  court?: CourtType,
  likely?: CourtType,
): Promise<Result> {
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(blob);
  if (signal.aborted) {
    bitmap.close();
    signal.throwIfAborted();
  }
  let worker: Worker;
  try {
    worker = take();
  } catch (e) {
    bitmap.close();
    throw e;
  }
  const jobId = id();
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error?: unknown, value?: Result) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      if (value) {
        rest(worker);
        resolve(value);
      } else {
        worker.terminate();
        reject(error);
      }
    };
    const abort = () =>
      finish(new DOMException("Processing cancelled", "AbortError"));
    const timeout = setTimeout(
      () =>
        finish(
          Error(
            "Automatic analysis took too long · Retry or use manual alignment",
          ),
        ),
      180000,
    );
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      bitmap.close();
      abort();
      return;
    }
    worker.onerror = () =>
      finish(Error("Image worker interrupted · Retry or use manual alignment"));
    worker.onmessageerror = () =>
      finish(Error("Image worker returned an unreadable response"));
    worker.onmessage = (e) => {
      if (!validResponse(e.data)) {
        finish(Error("Image worker returned invalid predictions"));
        return;
      }
      const r = e.data;
      if (r.imageId !== imageId || r.jobId !== jobId || r.revision !== revision)
        return;
      if (r.type === "progress") onProgress(r.message);
      else if (r.type === "error") finish(Error(r.message));
      else finish(undefined, r);
    };
    try {
      worker.postMessage(
        {
          type: "analyze",
          imageId,
          jobId,
          revision,
          image: bitmap,
          ...(court ? { court } : {}),
          ...(likely ? { likely } : {}),
        },
        [bitmap],
      );
    } catch (e) {
      bitmap.close();
      finish(e);
    }
  });
}
