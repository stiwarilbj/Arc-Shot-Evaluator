import { DETECTOR_SIZE, type DetectorInput, type DetectorMessage, type DetectorModels, type DetectorReply } from "./detectorProtocol";
import type { DecodedFrame, FrameRegion } from "./videoFrames";

interface Lane {
  worker: Worker;
  queue: Map<number, { resolve(reply: DetectorReply): void; reject(error: unknown): void; timer: number }>;
  ready: Promise<void>;
}

let canvas: OffscreenCanvas | undefined;

/** Draw part of a frame at detector size so large videos are not copied to the worker whole. */
export function detectorInput(frame: DecodedFrame, region: FrameRegion, mirrored = false): DetectorInput {
  const scale = DETECTOR_SIZE / Math.max(region.width, region.height);
  const width = Math.max(1, Math.round(region.width * scale));
  const height = Math.max(1, Math.round(region.height * scale));
  canvas ??= new OffscreenCanvas(width, height);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "medium";
  frame.draw(context, region, width, height);
  return { bitmap: canvas.transferToImageBitmap(), region, mirrored };
}

function startLane(models: DetectorModels): Lane {
  const worker = new Worker(new URL("./ballRim.worker.ts", import.meta.url), { type: "module" });
  const queue: Lane["queue"] = new Map();
  const failAll = (error: unknown) => {
    for (const { reject, timer } of queue.values()) {
      window.clearTimeout(timer);
      reject(error);
    }
    queue.clear();
  };
  worker.onmessage = ({ data }: MessageEvent<DetectorReply & { id: number; error?: string }>) => {
    const waiting = queue.get(data.id);
    if (!waiting) return;
    queue.delete(data.id);
    window.clearTimeout(waiting.timer);
    if (data.error) waiting.reject(new Error(data.error));
    else waiting.resolve(data);
  };
  worker.onerror = (event) => failAll(new Error(event.message || "The vision worker stopped"));
  const ready = new Promise<void>((resolve, reject) => {
    const id = -1;
    const timer = window.setTimeout(() => {
      queue.delete(id);
      reject(new Error("The vision models took too long to load"));
    }, 60_000);
    queue.set(id, { resolve: () => resolve(), reject, timer });
    worker.postMessage({ type: "load", id, models } satisfies DetectorMessage);
  });
  ready.catch(() => undefined);
  return { worker, queue, ready };
}

async function laneLimit() {
  const { gpu, hardwareConcurrency = 2 } = navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } };
  try {
    if (gpu && await gpu.requestAdapter()) return 1;
  } catch { /* Fall through to the processor. */ }
  // Without a graphics processor each frame takes a full core, so share the work.
  const limit = window.matchMedia("(pointer: coarse)").matches ? 2 : 4;
  return Math.max(1, Math.min(limit, hardwareConcurrency - 1));
}

/** Run the ball, hoop, and pose detectors in background workers. */
export class VisionPool {
  private lanes: Lane[] = [];
  private nextId = 0;
  private closed = false;

  static async start(models: DetectorModels, signal: AbortSignal) {
    const pool = new VisionPool();
    const first = startLane(models);
    pool.lanes.push(first);
    const abort = () => pool.close();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await first.ready;
    } catch (error) {
      pool.close();
      signal.throwIfAborted();
      throw error;
    }
    // Later workers reuse the cached downloads, and join while the first one is already busy.
    void laneLimit().then(async (limit) => {
      while (!pool.closed && pool.lanes.length < limit) {
        const lane = startLane(models);
        try {
          await lane.ready;
        } catch {
          lane.worker.terminate();
          return;
        }
        if (pool.closed) lane.worker.terminate();
        else pool.lanes.push(lane);
      }
    });
    return pool;
  }

  /** How many frames to keep in flight so no worker waits for the decoder. */
  get depth() {
    return this.lanes.length + 1;
  }

  detect(frame: number, inputs: { ball?: DetectorInput; pose?: DetectorInput }) {
    if (!this.lanes.length) return Promise.reject<DetectorReply>(new Error("The vision scan stopped"));
    const lane = this.lanes.reduce((best, candidate) => candidate.queue.size < best.queue.size ? candidate : best);
    const id = this.nextId++;
    return new Promise<DetectorReply>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        lane.queue.delete(id);
        reject(new Error("Vision scan timed out"));
      }, 30_000);
      lane.queue.set(id, { resolve, reject, timer });
      lane.worker.postMessage({ type: "detect", id, frame, ...inputs } satisfies DetectorMessage,
        [inputs.ball?.bitmap, inputs.pose?.bitmap].filter((bitmap) => bitmap !== undefined));
    });
  }

  close() {
    this.closed = true;
    for (const { worker, queue } of this.lanes) {
      worker.terminate();
      for (const { reject, timer } of queue.values()) {
        window.clearTimeout(timer);
        reject(new Error("The vision scan stopped"));
      }
      queue.clear();
    }
    this.lanes = [];
  }
}
