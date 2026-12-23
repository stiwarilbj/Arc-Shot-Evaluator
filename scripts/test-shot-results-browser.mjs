/*
 * Checks the hosted Shot Analyzer in a real browser. Serve a GitHub Pages build
 * with `examples/` beside its index.html, then run:
 *
 *   ARC_ANALYZER_URL=http://127.0.0.1:5190/Arc-Shot-Evaluator/ node scripts/test-shot-results-browser.mjs
 *
 * Name groups to run only those, such as `examples review`. Set
 * ARC_CHROMIUM_PATH to use a specific Chromium.
 */
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const { chromium, expect } = require("@playwright/test");
const base = process.env.ARC_ANALYZER_URL || "http://127.0.0.1:5190/Arc-Shot-Evaluator/";
const browser = await chromium.launch(process.env.ARC_CHROMIUM_PATH
  ? { executablePath: process.env.ARC_CHROMIUM_PATH }
  : { channel: process.env.ARC_CHROMIUM_CHANNEL || "chrome" });
const queueKey = "arc-analysis-queue-pages-v1";
const example = (name) => fileURLToPath(new URL(`../examples/${name}`, import.meta.url));
const errors = [];

const IN = "Will go in";
const OUT = "Will miss";
/** What each clip shows, checked by eye. */
const EXAMPLES = [
  [[IN, "Made it"]], [[OUT, "Missed"]], [[IN, "Missed"]], [[IN, "Made it"]], [[OUT, "Missed"]], [[IN, "Made it"]],
  [[IN, "Made it"]], [[OUT, "Missed"]], [[IN, "Made it"]], [[OUT, "Missed"]], [[IN, "Made it"]],
  [[IN, "Missed"], [IN, "Made it"]],
];

async function openPage({ width = 1440, height = 900, before } = {}) {
  const touch = width < 620;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => errors.push(error.message));
  if (before) await page.addInitScript(before);
  await page.goto(new URL("#shot-analyzer", base).href);
  await expect(page.locator(".upload-drop")).toBeVisible();
  return page;
}

const area = (page, name) => page.getByRole("region", { name: `${name} result`, exact: true });
const answer = (page, name) => area(page, name).locator("strong");
const upload = (page, files) => page.locator('.video-upload input[type="file"]').setInputFiles(files);
const savedResult = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key))[0].result, queueKey);

async function readShots(page) {
  const cards = page.locator(".shot-option");
  await expect(cards.first()).toBeVisible({ timeout: 180_000 });
  return cards.evaluateAll((items) => items.map((item) =>
    [...item.querySelectorAll("strong")].map((strong) => strong.textContent)));
}

async function checkExamples(mode) {
  for (const [index, expected] of EXAMPLES.entries()) {
    const page = await openPage();
    try {
      await page.getByRole("combobox", { name: "Analysis depth" }).selectOption(mode);
      await page.locator(".example-card").nth(index).click();
      expect(await readShots(page), `Example ${index + 1} in ${mode}`).toEqual(expected);
      await expect(answer(page, "Predicted")).toHaveText(expected[0][0]);
      await expect(answer(page, "Actual")).toHaveText(expected[0][1]);
      await expect(page.locator(".pose-overlay-canvas")).toBeVisible();
    } finally {
      await page.close();
    }
  }
  console.log(`All ${EXAMPLES.length} supplied examples show the right prediction and result in ${mode}`);
}

async function checkUpload(name, expected, options = {}) {
  const page = await openPage(options);
  try {
    await page.getByRole("combobox", { name: "Analysis depth" }).selectOption(options.mode ?? "normal");
    await upload(page, example(name));
    expect(await readShots(page), name).toEqual(expected);
    await expect(page.locator(".pose-overlay-canvas")).toBeVisible();
  } finally {
    await page.close();
  }
}

async function checkReview() {
  const page = await openPage();
  try {
    await page.locator(".example-card").nth(2).click();
    await expect(answer(page, "Actual")).toHaveText("Missed", { timeout: 30_000 });
    await expect(answer(page, "Predicted")).toHaveText(IN);
    await expect(page.getByText("It was on target in the air, but it didn’t stay in.")).toBeVisible();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    const summary = (label) => page.locator(".overview-strip > div").filter({ hasText: label }).locator("strong");
    await expect(summary("Actual makes / misses")).toHaveText("0 / 1");
    await expect(summary("Predicted makes / misses")).toHaveText("1 / 0");
    await expect(summary("Observed FT%")).toHaveText("0%");

    // Correcting the result leaves the prediction alone.
    const choices = page.getByRole("group", { name: "Correct shot outcome" });
    const choose = (name) => choices.getByRole("button", { name, exact: true }).click();
    await expect(choices.getByRole("button", { name: "Missed", exact: true })).toHaveAttribute("aria-pressed", "true");
    await choose("Not sure");
    await expect(answer(page, "Actual")).toHaveText("Can’t tell");
    await expect(summary("Observed FT%")).toHaveText("—");
    await choose("Made it");
    await expect(answer(page, "Actual")).toHaveText("Made it");
    await expect(area(page, "Actual")).toContainText("You set this result.");
    await expect(answer(page, "Predicted")).toHaveText(IN);
    await expect(summary("Actual makes / misses")).toHaveText("1 / 0");

    // A later timing correction keeps the result that was already set.
    const releaseFrame = page.getByRole("spinbutton", { name: "Release frame" });
    const correctedFrame = Number(await releaseFrame.inputValue()) + 4;
    await releaseFrame.fill(String(correctedFrame));
    await page.getByRole("button", { name: "Save timing / shooter correction" }).click();
    await expect.poll(async () => (await savedResult(page)).shots[0].release_frame).toBe(correctedFrame);
    await expect(answer(page, "Actual")).toHaveText("Made it");
    await expect(area(page, "Actual")).toContainText("You set this result.");
    expect((await savedResult(page)).shots[0].evidence.correction.fields).toEqual(expect.arrayContaining(["outcome", "release_frame"]));
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Shot data JSON" }).click();
    const [exported] = JSON.parse(await readFile(await (await download).path(), "utf8"));
    expect(exported.outcome).toBe("make");
    expect(exported.evidence.shot_prediction.outcome).toBe("make");
    expect(exported.evidence.outcome_assessment?.outcome ?? "miss").toBe("miss");
    await page.reload();
    await page.getByTitle("Open this analysis").click();
    await expect(answer(page, "Actual")).toHaveText("Made it");
    await expect(answer(page, "Predicted")).toHaveText(IN);

    // An example saved before predictions were kept is analyzed again when it opens.
    const rewind = (corrected) => page.evaluate(([key, corrected]) => {
      const queue = JSON.parse(localStorage.getItem(key));
      const { result } = queue[0];
      result.analysis_version = "browser-motion-6";
      const [shot] = result.shots;
      shot.outcome = "make";
      delete shot.evidence.shot_prediction;
      shot.evidence.outcome_assessment = { outcome: "make", source: "predicted", basis: "Heading for the hoop", crossing_frame: 270 };
      // Earlier versions listed only the latest edit.
      if (corrected) shot.evidence.correction.fields = ["release_frame", "shooter_id"];
      else delete shot.evidence.correction;
      localStorage.setItem(key, JSON.stringify(queue));
    }, [queueKey, corrected]);
    for (const [corrected, actual] of [[true, "Made it"], [false, "Missed"]]) {
      await rewind(corrected);
      await page.reload();
      await page.getByTitle("Open this analysis").click();
      await expect.poll(async () => (await savedResult(page)).analysis_version, { timeout: 30_000 }).not.toBe("browser-motion-6");
      await expect(answer(page, "Predicted")).toHaveText(IN);
      await expect(answer(page, "Actual")).toHaveText(actual);
      const { release_frame: frame } = (await savedResult(page)).shots[0];
      expect(frame === correctedFrame).toBe(corrected);
    }
  } finally {
    await page.close();
  }
  console.log("Corrections, totals, exports, reloads, and older saved reviews keep the prediction and result apart");
}

async function checkLayout() {
  for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1050, 780], [1280, 720], [1440, 900]]) {
    const page = await openPage({ width, height });
    try {
      await page.locator(".example-card").nth(11).click();
      expect(await readShots(page)).toHaveLength(2);
      const [predicted, actual] = await Promise.all(["Predicted", "Actual"].map((name) => area(page, name).boundingBox()));
      expect(Math.abs(predicted.y - actual.y)).toBeLessThan(1);
      expect(predicted.x + predicted.width).toBeLessThanOrEqual(actual.x);
      expect(await page.locator(".outcome-area, .shot-option").evaluateAll((items) =>
        items.filter((item) => item.scrollWidth > item.clientWidth + 1).length)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("button", { name: "Next shot" }).click();
      await expect(answer(page, "Actual")).toHaveText("Made it");
      await page.getByRole("button", { name: "Overview", exact: true }).click();
      expect(await page.locator(".overview-strip > div").evaluateAll((items) =>
        items.filter((item) => item.scrollWidth > item.clientWidth + 1).length)).toBe(0);
    } finally {
      await page.close();
    }
  }
  console.log("Predicted and actual areas sit side by side without clipping from 320 to 1440 px");
}

async function checkFailures() {
  const page = await openPage();
  try {
    // One second of silence in a WAV container.
    const audio = Buffer.alloc(8044, 128);
    audio.write("RIFF", 0);
    audio.writeUInt32LE(8036, 4);
    audio.write("WAVEfmt ", 8);
    [[16, 16], [24, 8000], [28, 8000], [40, 8000]].forEach(([at, value]) => audio.writeUInt32LE(value, at));
    [[20, 1], [22, 1], [32, 1], [34, 8]].forEach(([at, value]) => audio.writeUInt16LE(value, at));
    audio.write("data", 36);
    await upload(page, [
      { name: "unreadable.mp4", mimeType: "video/mp4", buffer: Buffer.from("not a video") },
      { name: "audio-only.mp4", mimeType: "audio/wav", buffer: audio },
    ]);
    const failed = page.locator(".queue-error");
    await expect(failed.filter({ hasText: "unreadable.mp4" })).toContainText("Try an H.264 MP4 or use the downloaded app");
    await expect(failed.filter({ hasText: "audio-only.mp4" })).toContainText("doesn’t contain a readable video track");

    // Stopping an upload partway frees the queue for the next clip.
    const running = "195d59e5-bee1-0f97-3f5d-25144f1dba0e_1280x720.mp4";
    await upload(page, example(running));
    await expect(page.locator(".queue-processing")).toContainText(/Looking for shots/, { timeout: 60_000 });
    await page.locator(".example-card").first().click();
    await page.getByRole("button", { name: `Stop ${running}`, exact: true }).click();
    expect(await readShots(page)).toEqual(EXAMPLES[0]);
    await expect(page.locator(".queue-done")).toHaveCount(1);
  } finally {
    await page.close();
  }
  console.log("Unreadable files, audio-only files, and stopped uploads leave the queue working");
}

const CHECKS = {
  normal: () => checkExamples("normal"),
  deep: () => checkExamples("deep"),
  review: checkReview,
  layout: checkLayout,
  failures: checkFailures,
  async uploads() {
    await checkUpload("a090504f-62b8-9820-fb69-58fecfd5fe12_1280x720.mp4", EXAMPLES[7]);
    await checkUpload("9d07df92-9175-9d5f-0b91-5ded80044c3e_1280x720.mp4", EXAMPLES[0], { mode: "deep" });
    console.log("A miss and a make read correctly as uploads in Normal and Deep");
  },
  async seeking() {
    // Browsers without WebCodecs read frames by seeking the video player.
    await checkUpload("195d59e5-bee1-0f97-3f5d-25144f1dba0e_1280x720.mp4", EXAMPLES[2],
      { before: () => { delete window.VideoDecoder; } });
    console.log("An upload reads correctly in a browser without WebCodecs");
  },
};

const names = process.argv.slice(2);
const unknown = names.filter((name) => !(name in CHECKS));
try {
  if (unknown.length) throw new Error(`Unknown check: ${unknown.join(", ")}. Choose from ${Object.keys(CHECKS).join(", ")}`);
  for (const name of names.length ? names : Object.keys(CHECKS)) {
    await CHECKS[name]();
    expect(errors).toEqual([]);
  }
} finally {
  await browser.close();
}
