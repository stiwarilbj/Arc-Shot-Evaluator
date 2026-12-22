import assert from 'node:assert/strict';
import { browserScanPlan, isProcessingMode, processingModeLabel, PROCESSING_MODE_OPTIONS } from '../frontend/src/domain/analysisModes.ts';

assert.deepEqual(PROCESSING_MODE_OPTIONS.map((option) => option.value), ['fast', 'normal', 'deep']);
assert.deepEqual(PROCESSING_MODE_OPTIONS.map((option) => option.label), ['Fast', 'Normal', 'Deep']);
// 60 fps clips and 30 fps clips are searched at the same number of looks per second.
assert.deepEqual(browserScanPlan('fast', 60, 8), { searchStride: 10, rimStride: 2, poseStride: 4 });
assert.deepEqual(browserScanPlan('normal', 60, 8), { searchStride: 8, rimStride: 2, poseStride: 4 });
assert.deepEqual(browserScanPlan('deep', 60, 8), { searchStride: 6, rimStride: 2, poseStride: 4 });
assert.deepEqual(browserScanPlan('normal', 30, 8), { searchStride: 4, rimStride: 1, poseStride: 2 });
for (const mode of ['fast', 'normal', 'deep']) {
  for (const fps of [15, 23.976, 25, 29.97, 30, 50, 59.94, 60, 120]) {
    for (const duration of [0, 5, 30, 600, 3600]) {
      const { searchStride, rimStride, poseStride } = browserScanPlan(mode, fps, duration);
      assert.ok(rimStride >= 1 && searchStride % rimStride === 0 && poseStride % rimStride === 0, 'Every pass shares one frame grid');
      // A shot spends about a second in the air, so a long video may be searched less often but never less than this.
      assert.ok(fps / searchStride >= 3.2, `${mode} looks only ${fps / searchStride} times a second at ${fps} fps`);
    }
  }
}
assert.equal(isProcessingMode('fast'), true);
assert.equal(isProcessingMode('normal'), true);
assert.equal(isProcessingMode('deep'), true);
assert.equal(isProcessingMode('turbo'), false);
assert.equal(processingModeLabel('deep'), 'Deep');
assert.equal(processingModeLabel(undefined), 'Normal');

console.log('Analysis mode tests passed: scan spacing, long videos, and mode fallback');
