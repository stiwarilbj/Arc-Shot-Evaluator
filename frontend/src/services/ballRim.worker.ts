import * as cpuRuntime from "onnxruntime-web/wasm";
import cpuWasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import cpuModule from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import * as gpuRuntime from "onnxruntime-web/webgpu";
import gpuWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import gpuModule from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import type { BrowserRimFrame } from "../domain/analysisTypes";
import { decodePoseDetections, mirrorPose } from "../domain/browserPoseDetections";
import { DETECTOR_SIZE as SIZE, type DetectorInput, type DetectorMessage, type DetectorModels, type DetectorReply } from "./detectorProtocol";

// The processor build is half the download and runs each frame faster than the
// WebGPU build does without a graphics processor. Only the one in use downloads.
cpuRuntime.env.wasm.numThreads = 1;
cpuRuntime.env.wasm.wasmPaths = { wasm: cpuWasm, mjs: cpuModule };
gpuRuntime.env.wasm.numThreads = 1;
gpuRuntime.env.wasm.wasmPaths = { wasm: gpuWasm, mjs: gpuModule };

interface Detector {
  session: cpuRuntime.InferenceSession;
  weights: ArrayBuffer;
  accelerated: boolean;
}
let ballDetector: Detector | undefined;
let poseDetector: Detector | undefined;

const canvas = new OffscreenCanvas(SIZE, SIZE);
const context = canvas.getContext("2d", { willReadFrequently: true })!;

async function loadWeights(filename: string): Promise<ArrayBuffer> {
  const response = await fetch(`${import.meta.env.BASE_URL}analysis/models/${filename}`);
  if (!response.ok) throw new Error(`Could not load ${filename}`);
  return response.arrayBuffer();
}

const createCpuSession = (weights: ArrayBuffer) =>
  cpuRuntime.InferenceSession.create(weights, { executionProviders: ["wasm"] });

async function createDetector(weights: ArrayBuffer): Promise<Detector> {
  const { gpu } = navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } };
  try {
    if (await gpu?.requestAdapter()) {
      const session = await gpuRuntime.InferenceSession.create(weights, { executionProviders: ["webgpu"] });
      return { session, weights, accelerated: true };
    }
  } catch { /* Use the processor if this device cannot start WebGPU. */ }
  return { session: await createCpuSession(weights), weights, accelerated: false };
}

async function readDetector<T>(detector: Detector, pixels: Float32Array, read: (values: Float32Array, count: number) => T) {
  const run = async () => {
    const { Tensor } = detector.accelerated ? gpuRuntime : cpuRuntime;
    const input = new Tensor("float32", pixels, [1, 3, SIZE, SIZE]);
    try {
      return await detector.session.run({ [detector.session.inputNames[0]]: input });
    } finally {
      input.dispose();
    }
  };
  let output: cpuRuntime.InferenceSession.ReturnType | undefined;
  try {
    try {
      output = await run();
    } catch (error) {
      if (!detector.accelerated) throw error;
      detector.accelerated = false;
      await detector.session.release().catch(() => undefined);
      detector.session = await createCpuSession(detector.weights);
      output = await run();
    }
    const value = output[detector.session.outputNames[0]];
    return read(value.data as Float32Array, value.dims[2]);
  } finally {
    for (const value of Object.values(output ?? {})) value.dispose();
  }
}

/** Letterbox a picture for the detectors. The offsets and scale lead back to source video coordinates. */
function readPixels({ bitmap, region, mirrored }: DetectorInput) {
  const fit = Math.min(SIZE / bitmap.width, SIZE / bitmap.height);
  const left = (SIZE - bitmap.width * fit) / 2;
  const top = (SIZE - bitmap.height * fit) / 2;
  context.fillStyle = "#727272";
  context.fillRect(0, 0, SIZE, SIZE);
  if (mirrored) context.setTransform(-1, 0, 0, 1, SIZE, 0);
  context.drawImage(bitmap, left, top, bitmap.width * fit, bitmap.height * fit);
  context.resetTransform();
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const area = SIZE * SIZE;
  const pixels = new Float32Array(area * 3);
  for (let i = 0; i < area; i++) {
    pixels[i] = data[4 * i] / 255;
    pixels[area + i] = data[4 * i + 1] / 255;
    pixels[2 * area + i] = data[4 * i + 2] / 255;
  }
  const scale = fit * bitmap.width / region.width;
  return { pixels, scale, left: left - region.x * scale, top: top - region.y * scale };
}

function readBallAndRim(values: Float32Array, count: number, scale: number, left: number, top: number) {
  const candidates: BrowserRimFrame["balls"] = [];
  let rim: BrowserRimFrame["rim"] = null;
  for (let i = 0; i < count; i++) {
    const ballScore = values[4 * count + i];
    const rimScore = values[5 * count + i];
    const isBall = ballScore >= 0.12 && ballScore > rimScore;
    const isRim = rimScore >= 0.30 && rimScore > ballScore && rimScore > (rim?.[2] ?? 0);
    if (!isBall && !isRim) continue;
    const x = (values[i] - left) / scale;
    const y = (values[count + i] - top) / scale;
    const width = values[2 * count + i] / scale;
    if (isBall) candidates.push([x, y, ballScore, width]);
    else rim = [x, y, rimScore, width, values[3 * count + i] / scale];
  }
  candidates.sort((a, b) => b[2] - a[2]);
  const balls: BrowserRimFrame["balls"] = [];
  for (const ball of candidates) {
    if (balls.every((other) => Math.hypot(ball[0] - other[0], ball[1] - other[1]) > ball[3] * 0.6)) balls.push(ball);
    if (balls.length === 4) break;
  }
  return { balls, rim };
}

async function load({ ball, pose }: DetectorModels) {
  const [ballWeights, poseWeights] = await Promise.all([
    ball ? loadWeights("ball-rim.onnx") : undefined,
    pose ? loadWeights("yolo11n-pose.onnx").catch((error: unknown) => {
      if (ball) return undefined;
      throw error;
    }) : undefined,
  ]);
  // Both sessions share the ONNX runtime. Start them one at a time so
  // the pose detector does not try to initialize the backend during startup.
  if (ballWeights) ballDetector = await createDetector(ballWeights);
  if (poseWeights) poseDetector = await createDetector(poseWeights).catch(() => undefined);
}

async function handle(message: DetectorMessage): Promise<DetectorReply> {
  if (message.type === "load") {
    await load(message.models);
    return {};
  }
  const reply: DetectorReply = {};
  const { ball, pose, frame } = message;
  try {
    if (ball && ballDetector) {
      const detector = ballDetector;
      const { pixels, scale, left, top } = readPixels(ball);
      reply.ball = await readDetector(detector, pixels, (values, count) => readBallAndRim(values, count, scale, left, top));
    }
    if (pose && poseDetector) {
      const detector = poseDetector;
      const { pixels, scale, left, top } = readPixels(pose);
      reply.poses = await readDetector(detector, pixels, (values, count) => {
        const poses = decodePoseDetections(values, count, frame, scale, left, top);
        return pose.mirrored ? poses.map((found) => mirrorPose(found, pose.region.x + pose.region.width / 2)) : poses;
      }).catch(() => {
        poseDetector = undefined;
        return [];
      });
    }
    return reply;
  } finally {
    ball?.bitmap.close();
    pose?.bitmap.close();
  }
}

// The detectors share one runtime, so finish each frame before starting the next.
let work = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<DetectorMessage>) => {
  work = work.then(async () => {
    try {
      self.postMessage({ id: data.id, ...await handle(data) });
    } catch (error) {
      self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
};
