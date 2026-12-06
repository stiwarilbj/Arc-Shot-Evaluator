import * as ort from "onnxruntime-web/webgpu";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import wasmMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import type { BrowserBallFrame, BrowserBallObservation } from "../domain/analysisTypes";

const SIZE = 512;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmMjs };
let session: ort.InferenceSession;
let model: ArrayBuffer;
let accelerated = false;

async function detect(bitmap: ImageBitmap, frame: number): Promise<BrowserBallFrame> {
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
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
  let output: ort.InferenceSession.ReturnType | undefined;
  try {
    try {
      output = await session.run({ [session.inputNames[0]]: tensor });
    } catch (error) {
      if (!accelerated) throw error;
      accelerated = false;
      await session.release();
      session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
      output = await session.run({ [session.inputNames[0]]: tensor });
    }
    const value = output[session.outputNames[0]];
    const count = value.dims[2];
    const values = value.data as Float32Array;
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
  } finally {
    tensor.dispose();
    for (const value of Object.values(output ?? {})) value.dispose();
  }
}

self.onmessage = async (event: MessageEvent<{ bitmap?: ImageBitmap; frame: number }>) => {
  const { bitmap, frame } = event.data;
  try {
    if (!bitmap) {
      const response = await fetch(`${import.meta.env.BASE_URL}analysis/models/ball-rim.onnx`);
      if (!response.ok) throw new Error("Ball and rim detector is unavailable");
      model = await response.arrayBuffer();
      if ("gpu" in navigator) {
        try {
          session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu"] });
          accelerated = true;
        } catch { /* Use the CPU if this device cannot start WebGPU. */ }
      }
      if (!session) session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
      self.postMessage({});
    } else {
      self.postMessage({ row: await detect(bitmap, frame) });
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    bitmap?.close();
  }
};
