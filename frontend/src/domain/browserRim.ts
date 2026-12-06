export interface RimMeasurement {
  centerX: number;
  centerY: number;
  width: number;
}

export interface BrowserRimReference {
  xOffset: number;
  yOffset: number;
  widthRatio: number;
  sampleCount: number;
  offsetSpread: number;
  widthSpread: number;
}

export function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

/** Locate the band of orange rim metal within the upper part of a detected basket. */
export function measureRimPixels(image: ImageData, basketWidth: number): RimMeasurement | undefined {
  const { width, height, data } = image;
  const orange = new Uint8Array(width * height);
  for (let pixel = 0; pixel < orange.length; pixel++) {
    const i = pixel * 4;
    const red = data[i];
    const green = data[i + 1];
    const blue = data[i + 2];
    // Saturated red-orange avoids the painted court, skin and the white net.
    if (red >= 92 && red - green >= 35 && red - blue >= 45 && green >= blue - 8 && green <= red * 0.72) {
      orange[pixel] = 1;
    }
  }
  const columnMask = new Uint8Array(width);
  let best: { score: number; left: number; right: number; row: number } | undefined;
  const band = Math.max(2, Math.round(basketWidth * 0.075));
  for (let y = 0; y + band <= height; y++) {
    columnMask.fill(0);
    for (let row = y; row < y + band; row++) {
      for (let x = 0; x < width; x++) columnMask[x] += orange[row * width + x];
    }
    const maxGap = Math.max(2, Math.round(basketWidth * 0.055));
    let left = -1;
    let right = -1;
    let count = 0;
    let totalPixels = 0;
    for (let x = 0; x <= width; x++) {
      if (left >= 0 && (x - right > maxGap || x === width)) {
        const span = right - left + 1;
        const center = (left + right) / 2;
        if (span >= basketWidth * 0.55 && span <= basketWidth * 1.02 && count / span >= 0.73
          && Math.abs(center - width / 2) <= basketWidth * 0.20) {
          // Prefer a dense run near the basket center over adjacent arena signage.
          const score = count / basketWidth * (count / span) + 0.12 * totalPixels / (span * band);
          if (!best || score > best.score) best = { score, left, right, row: y };
        }
        left = -1;
        count = 0;
        totalPixels = 0;
      }
      if (!columnMask[x]) continue;
      if (left < 0) left = x;
      right = x;
      count++;
      totalPixels += columnMask[x];
    }
  }
  if (!best) return undefined;
  let weight = 0;
  let weightedY = 0;
  for (let y = best.row; y < best.row + band; y++) {
    for (let x = best.left; x <= best.right; x++) {
      const pixel = orange[y * width + x];
      weight += pixel;
      weightedY += pixel * y;
    }
  }
  return { centerX: (best.left + best.right) / 2, centerY: weightedY / weight, width: best.right - best.left + 1 };
}

export function browserRimReference(samples: BrowserRimReferenceSample[], attempted: number): BrowserRimReference | undefined {
  if (samples.length < Math.max(3, Math.floor(attempted / 2) + 1)) return undefined;
  const mid = (key: keyof BrowserRimReferenceSample) => median(samples.map((sample) => sample[key]));
  const xOffset = mid("xOffset");
  const yOffset = mid("yOffset");
  const widthRatio = mid("widthRatio");
  const agreement = samples.filter((sample) => Math.hypot(sample.xOffset - xOffset, sample.yOffset - yOffset) < 0.13
    && Math.abs(sample.widthRatio - widthRatio) < 0.17);
  if (agreement.length < Math.max(3, Math.floor(attempted / 2) + 1)) return undefined;
  return {
    xOffset, yOffset, widthRatio, sampleCount: agreement.length,
    offsetSpread: Math.max(0.025, ...agreement.map((sample) => Math.abs(sample.yOffset - yOffset))),
    widthSpread: Math.max(0.045, ...agreement.map((sample) => Math.abs(sample.widthRatio - widthRatio))),
  };
}

type BrowserRimReferenceSample = Pick<BrowserRimReference, "xOffset" | "yOffset" | "widthRatio">;
