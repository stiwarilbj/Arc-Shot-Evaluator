import * as ort from "onnxruntime-web/webgpu";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import wasmMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import type { BrowserBallObservation } from "../domain/analysisTypes";
import { decodePoseDetections } from "../domain/browserPoseDetections";

const SIZE = 512;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmMjs };
interface Detector {
  session: ort.InferenceSession;
  weights: ArrayBuffer;
  accelerated: boolean;
}
let ballDetector: Detector;
let poseDetector: Detector | undefined;

const canvas = new OffscreenCanvas(SIZE, SIZE);
const context = canvas.getContext("2d", { willReadFrequently: true })!;

async function loadWeights(filename: string): Promise<ArrayBuffer> {
  const response = await fetch(`${import.meta.env.BASE_URL}analysis/models/${filename}`);
  if (!response.ok) throw new Error(`Could not load ${filename}`);
  return response.arrayBuffer();
}

async function createDetector(weights: ArrayBuffer): Promise<Detector> {
  if ("gpu" in navigator) {
    try {
      const session = await ort.InferenceSession.create(weights, { executionProviders: ["webgpu"] });
      return { session, weights, accelerated: true };
    } catch { /* Use the CPU if this device cannot start WebGPU. */ }
  }
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
  return { session, weights, accelerated: false };
}

async function readDetector<T>(detector: Detector, input: ort.Tensor, read: (values: Float32Array, count: number) => T) {
  let output: ort.InferenceSession.ReturnType | undefined;
  const run = () => detector.session.run({ [detector.session.inputNames[0]]: input });
  try {
    try {
      output = await run();
    } catch (error) {
      if (!detector.accelerated) throw error;
      detector.accelerated = false;
      await detector.session.release();
      detector.session = await ort.InferenceSession.create(detector.weights, { executionProviders: ["wasm"] });
      output = await run();
    }
    const value = output[detector.session.outputNames[0]];
    return read(value.data as Float32Array, value.dims[2]);
  } finally {
    for (const value of Object.values(output ?? {})) value.dispose();
  }
}

async function detect(bitmap: ImageBitmap, frame: number, crop?: { x: number; y: number }) {
  const scale = Math.min(SIZE / bitmap.width, SIZE / bitmap.height);
  const left = (SIZE - bitmap.width * scale) / 2;
  const top = (SIZE - bitmap.height * scale) / 2;
  context.fillStyle = "#727272";
  context.fillRect(0, 0, SIZE, SIZE);
  context.drawImage(bitmap, left, top, bitmap.width * scale, bitmap.height * scale);
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const area = SIZE * SIZE;
  const pixels = new Float32Array(area * 3);
  for (let i = 0; i < area; i++) {
    pixels[i] = data[4 * i] / 255;
    pixels[area + i] = data[4 * i + 1] / 255;
    pixels[2 * area + i] = data[4 * i + 2] / 255;
  }
  const tensor = new ort.Tensor("float32", pixels, [1, 3, SIZE, SIZE]);
  try {
    const row = crop ? undefined : await readDetector(ballDetector, tensor, readBallAndRim);
    const poses = poseDetector
      ? await readDetector(poseDetector, tensor,
        (values, count) => decodePoseDetections(values, count, frame, scale,
          left - (crop?.x ?? 0) * scale, top - (crop?.y ?? 0) * scale))
        .catch(() => {
          poseDetector = undefined;
          return [];
        })
      : [];
    return { row, poses };
  } finally {
    tensor.dispose();
  }

  function readBallAndRim(values: Float32Array, count: number) {
    const candidates: Array<{ point: BrowserBallObservation; width: number }> = [];
    let rim: BrowserBallObservation | null = null;
    let rimWidth: number | undefined;
    for (let i = 0; i < count; i++) {
      const ballScore = values[4 * count + i];
      const rimScore = values[5 * count + i];
      if (ballScore < 0.20 && rimScore < 0.45) continue;
      const x = (values[i] - left) / scale;
      const y = (values[count + i] - top) / scale;
      if (x < 0 || x >= bitmap.width || y < 0 || y >= bitmap.height) continue;
      const width = values[2 * count + i] / scale;
      if (ballScore >= 0.20 && ballScore > rimScore) candidates.push({ point: [x, y, ballScore], width });
      if (rimScore >= 0.45 && rimScore > ballScore && rimScore > (rim?.[2] ?? 0)) {
        rim = [x, y, rimScore];
        rimWidth = width;
      }
    }
    candidates.sort((a, b) => b.point[2] - a.point[2]);
    const balls: BrowserBallObservation[] = [];
    for (const { point, width } of candidates) {
      if (balls.every((other) => Math.hypot(point[0] - other[0], point[1] - other[1]) > width * 0.7)) balls.push(point);
      if (balls.length >= 3) break;
    }
    return { frame, balls, rim, rim_width_px: rimWidth };
  }
}

self.onmessage = async (event: MessageEvent<{
  bitmap?: ImageBitmap; frame: number; detectPose?: boolean; crop?: { x: number; y: number };
}>) => {
  const { bitmap, frame, detectPose, crop } = event.data;
  try {
    if (!bitmap) {
      const [ballWeights, poseWeights] = await Promise.all([
        loadWeights("ball-rim.onnx"),
        detectPose ? loadWeights("yolo11n-pose.onnx").catch(() => undefined) : undefined,
      ]);
      // Both sessions share the ONNX runtime. Start them one at a time so
      // the pose detector does not try to initialize the backend during startup.
      ballDetector = await createDetector(ballWeights);
      poseDetector = poseWeights ? await createDetector(poseWeights).catch(() => undefined) : undefined;
      self.postMessage({});
    } else {
      self.postMessage(await detect(bitmap, frame, crop));
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    bitmap?.close();
  }
};
