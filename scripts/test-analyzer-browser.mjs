/*
 * Checks how the Shot Analyzer's controls behave in a real browser: navigation,
 * the queue, uploads, editing, saved reviews, measurements, playback, keyboard
 * focus, and layout. Predictions, results, outcome corrections, unreadable files,
 * and stopped uploads belong in test-shot-results-browser.mjs.
 *
 * Serve a GitHub Pages build with `examples/` beside its index.html, then run:
 *
 *   ARC_ANALYZER_URL=http://127.0.0.1:5190/Arc-Shot-Evaluator/ node scripts/test-analyzer-browser.mjs
 *
 * Name groups to run only those, such as `queue layout`. To check the downloaded
 * app instead, serve a build made without VITE_DEPLOY_TARGET and set
 * ARC_ANALYZER_NATIVE_URL. Its local API is stubbed. Set ARC_CHROMIUM_PATH to use
 * a specific Chromium.
 */
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const { chromium, expect } = require("@playwright/test");
const nativeBase = process.env.ARC_ANALYZER_NATIVE_URL;
const base = nativeBase || process.env.ARC_ANALYZER_URL || "http://127.0.0.1:5190/Arc-Shot-Evaluator/";
const browser = await chromium.launch(process.env.ARC_CHROMIUM_PATH
  ? { executablePath: process.env.ARC_CHROMIUM_PATH }
  : { channel: process.env.ARC_CHROMIUM_CHANNEL || "chrome" });
const queueKey = "arc-analysis-queue-pages-v1";
const uploadFixture = fileURLToPath(new URL("../examples/20.0-26.0.mp4", import.meta.url));
const occupiedFrame = "An attempt already uses this frame · Review that shot or choose another frame";
/** Analysis time depends on the machine, so waits for a finished example are long. */
const ANALYZED = { timeout: 60_000 };
const errors = [];

const isTouch = (width) => width < 620;
const activate = (page, control) => isTouch(page.viewportSize().width) ? control.tap() : control.click();

async function openPage({ width = 1440, height = 900, before } = {}) {
  const touch = isTouch(width);
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  if (before) await page.addInitScript(before);
  await page.goto(new URL("#shot-analyzer", base).href);
  await expect(page.locator(".upload-drop")).toBeVisible();
  return page;
}

/** Analyze a supplied example and wait until its review is open and saved. */
async function openExample(number, { mode = "normal", ...options } = {}) {
  const page = await openPage(options);
  await page.getByRole("combobox", { name: "Analysis depth" }).selectOption(mode);
  await activate(page, page.locator(".example-card").nth(number - 1));
  await expect(page.getByRole("group", { name: "Correct shot outcome" })).toBeVisible(ANALYZED);
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key) ?? "[]")[0]?.result, queueKey);
  return page;
}

const readQueue = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), queueKey);
const readResult = async (page) => (await readQueue(page))[0].result;

async function reopen(page) {
  await page.reload();
  await activate(page, page.getByTitle("Open this analysis"));
}

/** Change the saved review the way an earlier version could have left it, then open it again. */
async function reopenEdited(page, edit) {
  const queue = await readQueue(page);
  edit(queue[0].result);
  await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [queueKey, queue]);
  await reopen(page);
}

async function readExport(page) {
  const href = await page.getByRole("link", { name: "Shot data JSON" }).getAttribute("href");
  return JSON.parse(decodeURIComponent(href.slice(href.indexOf(",") + 1)));
}

const metric = (page, label) => page.locator(".metric-row")
  .filter({ has: page.getByText(label, { exact: true }) }).locator("strong");
const summary = (page, label) => page.locator(".overview-strip > div").filter({ hasText: label }).locator("strong");
const pageWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth);
const player = (page) => page.getByRole("region", { name: "Video analysis workspace" });
const position = (page) => player(page).locator("video").evaluate((video) => video.currentTime);
const paused = (page) => player(page).locator("video").evaluate((video) => video.paused);
const seekTo = (page, time) => player(page).locator("video").evaluate((video, value) => { video.currentTime = value; }, time);
const poseDrawn = (page) => page.locator(".pose-overlay-canvas").evaluate((canvas) =>
  canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0));

async function checkNavigation() {
  for (const width of [320, 390, 768, 861, 1440]) {
    const height = width === 320 ? 640 : width === 390 ? 700 : 780;
    const touch = isTouch(width);
    const page = await openPage({ width, height });
    const uploadLabel = await page.locator(".upload-drop strong").boundingBox();
    expect(uploadLabel.y + uploadLabel.height).toBeLessThanOrEqual(height);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    for (const label of ["Games", "Others"]) {
      const trigger = page.getByRole("button", { name: label, exact: true });
      const menu = page.getByRole("menu", { name: label, exact: true });
      await activate(page, trigger);
      await expect(menu).toBeVisible();
      const box = await menu.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await activate(page, trigger);
      await expect(menu).toBeHidden();
      await activate(page, trigger);
      await activate(page, page.getByText("Analysis depth", { exact: true }));
      await expect(menu).toBeHidden();
    }
    if (!touch) {
      const trigger = page.getByRole("button", { name: "Others", exact: true });
      const first = page.getByRole("menuitem", { name: "Guess the Jumper" });
      const last = page.getByRole("menuitem", { name: "Freeze Floor" });
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(first).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(last).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(first).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Space");
      await expect(first).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(trigger).not.toBeFocused();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await trigger.focus();
      await page.keyboard.press("ArrowUp");
      await expect(last).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/#freeze-floor$/);
      await page.goBack();
      await expect(page.locator(".upload-drop")).toBeVisible();
    }
    await page.close();
  }
}

async function delayResponse(page, url) {
  const request = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(url, async (route) => {
    request.resolve();
    await release.promise;
    // Cancellation may already have closed the underlying media request.
    await route.continue().catch(() => {});
  });
  return { requested: request.promise, release: release.resolve };
}

async function waitForRequest(delayed) {
  const timer = new AbortController();
  try {
    await Promise.race([
      delayed.requested,
      wait(8000, undefined, { signal: timer.signal }).then(() => { throw new Error("Expected browser request did not start"); }),
    ]);
  } finally {
    timer.abort();
  }
}

async function sampleInfo(card) {
  const source = await card.locator("video").evaluate((video) => video.src);
  const filename = decodeURIComponent(new URL(source).pathname.split("/").at(-1));
  // Match any data version so a new one doesn't leave these requests unblocked.
  const isPose = (url) => decodeURIComponent(url.pathname).endsWith(`/pose-data/${filename}.json`);
  return { source, filename, isPose };
}

/** Browsers without WebCodecs read frames by seeking a video element, which can stall. */
const withoutDecoder = () => { delete window.VideoDecoder; };

async function stallSeeks(page, source, sendWrongPosition = false) {
  await page.evaluate(({ source, sendWrongPosition }) => {
    const position = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
    Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
      ...position,
      set(time) {
        if (!this.isConnected && this.src === source) {
          window.stalledAnalyzerSeek = true;
          if (sendWrongPosition) this.dispatchEvent(new Event("seeked"));
          return;
        }
        position.set.call(this, time);
      },
    });
  }, { source, sendWrongPosition });
}

async function checkCancellation(stage) {
  const page = await openPage({ before: stage === "seek" ? withoutDecoder : undefined });
  const cards = page.locator(".example-card");
  const first = cards.nth(0);
  const second = cards.nth(1);
  const [firstVideo, secondVideo] = await Promise.all([first, second].map(sampleInfo));
  const stopped = stage === "seek" ? null
    : await delayResponse(page, stage === "metadata" ? firstVideo.source : firstVideo.isPose);
  if (stage === "seek") await stallSeeks(page, firstVideo.source);
  const waiting = await delayResponse(page, secondVideo.isPose);
  try {
    await first.click();
    if (stopped) await waitForRequest(stopped);
    else await page.waitForFunction(() => window.stalledAnalyzerSeek === true);
    const stop = page.getByRole("button", { name: `Stop ${firstVideo.filename}`, exact: true });
    await expect(stop).toBeVisible();
    await second.click();
    await expect(page.locator(".queue-queued")).toContainText(secondVideo.filename);
    await stop.click();
    await expect(page.locator(".queue-processing")).toContainText(secondVideo.filename);
    await waitForRequest(waiting);
    stopped?.release();
    await expect(page.getByRole("navigation", { name: "Analysis views" })).toHaveCount(0);
    waiting.release();
    await expect(page.locator(".queue-done")).toHaveCount(1, ANALYZED);
    await expect(page.locator(".queue-done")).toContainText(secondVideo.filename);
    await expect(page.locator(".header-filename")).toHaveText(secondVideo.filename);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    stopped?.release();
    waiting.release();
    await page.close();
  }
}

async function checkSeekTimeout() {
  const page = await openPage({ before: withoutDecoder });
  try {
    const cards = page.locator(".example-card");
    const [first, second] = await Promise.all([cards.nth(0), cards.nth(1)].map(sampleInfo));
    await stallSeeks(page, first.source, true);
    await cards.nth(0).click();
    await page.waitForFunction(() => window.stalledAnalyzerSeek === true);
    await cards.nth(1).click();
    await expect(page.locator(".queue-queued")).toContainText(second.filename);
    const failed = page.locator(".queue-error");
    await expect(failed).toContainText("couldn’t load a video frame", { timeout: 8000 });
    await expect(failed).toContainText(first.filename);
    await expect(page.locator(".queue-done")).toHaveCount(1, ANALYZED);
    await expect(page.locator(".header-filename")).toHaveText(second.filename);
  } finally {
    await page.close();
  }
}

async function checkUploads() {
  const page = await openPage();
  const button = page.getByRole("button", { name: /Choose basketball videos/ });
  const choose = async (file) => {
    const picker = page.waitForEvent("filechooser");
    await button.press("Enter");
    await (await picker).setFiles(file);
  };
  const input = await page.context().newCDPSession(page);
  const { x, y } = await button.boundingBox();
  const label = await button.locator("strong").boundingBox();
  const edge = { x: x + 5, y: y + 5 };
  const center = { x: label.x + label.width / 2, y: label.y + label.height / 2 };
  const drag = (type, point) => input.send("Input.dispatchDragEvent",
    { type, ...point, data: { items: [], files: [fileURLToPath(import.meta.url)], dragOperationsMask: 1 } });
  try {
    await drag("dragEnter", edge);
    await expect(button).toHaveClass(/is-dragging/);
    // Passing over the label is still inside the box.
    await drag("dragOver", center);
    await wait(200);
    await expect(button).toHaveClass(/is-dragging/);
    await drag("dragOver", { x: 1, y: 1 });
    await expect(button).not.toHaveClass(/is-dragging/);
    await drag("dragOver", center);
    await drag("drop", center);
    await expect(button).not.toHaveClass(/is-dragging/);
    await expect(page.locator(".queue-error")).toContainText("test-analyzer-browser.mjs");

    // Choosing the same file again adds it again.
    await choose(uploadFixture);
    await choose(uploadFixture);
    await expect(page.locator(".queue-row").filter({ hasText: "20.0-26.0.mp4" })).toHaveCount(2);
    // Uploads have no prepared tracks, so every frame goes through the detectors.
    await expect(page.locator(".header-filename")).toHaveText("20.0-26.0.mp4", { timeout: 180_000 });
    await expect.poll(() => player(page).locator("video").evaluate(
      (video) => video.currentSrc.startsWith("blob:") && video.readyState >= 1,
    )).toBe(true);
  } finally {
    await page.close();
  }
}

async function checkQueueReload() {
  const page = await openPage();
  try {
    const cards = page.locator(".example-card");
    const [running, waiting, completed] = await Promise.all([0, 1, 2].map((index) => sampleInfo(cards.nth(index))));
    await cards.nth(2).click();
    await expect(page.locator(".queue-done")).toContainText(completed.filename, ANALYZED);
    await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key) ?? "[]")[0]?.result, queueKey);
    await page.evaluate(({ key, running, waiting }) => {
      const entry = (filename, kind, status, exampleId) => ({
        id: filename, filename, kind, status, exampleId, progress: 0, error: null,
        processingMode: "normal", shotMode: "free_throw",
      });
      const saved = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify([
        ...saved,
        entry("running-upload.mp4", "upload", "processing"),
        entry("waiting-upload.mp4", "upload", "queued"),
        entry("completed-upload.mp4", "upload", "done"),
        entry(running, "example", "processing", "example-1"),
        entry(waiting, "example", "queued", "example-2"),
      ]));
    }, { key: queueKey, running: running.filename, waiting: waiting.filename });
    await page.reload();
    const failed = page.locator(".queue-error");
    for (const filename of ["running-upload.mp4", "waiting-upload.mp4"]) {
      await expect(failed.filter({ hasText: filename })).toContainText("Add the video again");
    }
    await expect(failed.filter({ hasText: "completed-upload.mp4" })).toContainText("cannot be restored after a page reload");
    await expect(page.locator(".queue-done")).toHaveCount(3, ANALYZED);
    await expect(page.locator(".queue-processing, .queue-queued")).toHaveCount(0);
    await page.reload();
    const saved = page.getByTitle("Open this analysis").filter({ hasText: completed.filename });
    await saved.click();
    await expect(page.locator(".header-filename")).toHaveText(completed.filename);
  } finally {
    await page.close();
  }
}

async function checkBackgroundCompletion(width) {
  const page = await openPage({ width, height: 800 });
  const cards = page.locator(".example-card");
  const [first, second] = await Promise.all([0, 1].map((index) => sampleInfo(cards.nth(index))));
  const firstDelay = await delayResponse(page, first.isPose);
  const secondDelay = await delayResponse(page, second.isPose);
  try {
    await cards.nth(0).click();
    await waitForRequest(firstDelay);
    await cards.nth(1).click();
    firstDelay.release();
    await waitForRequest(secondDelay);
    await expect(page.locator(".header-filename")).toHaveText(first.filename, ANALYZED);
    await page.getByRole("button", { name: "Tracking", exact: true }).click();
    const reviewUrl = page.url();
    secondDelay.release();
    await expect(page.locator(".queue-done")).toHaveCount(2, ANALYZED);
    await expect(page.locator(".header-filename")).toHaveText(first.filename, { timeout: 1500 });
    await expect(page).toHaveURL(reviewUrl);
    const queue = page.getByRole("complementary", { name: "Analysis Queue" });
    const headingRight = await queue.getByRole("heading", { name: "Analysis Queue" }).evaluate((heading) => {
      const text = document.createRange();
      text.selectNodeContents(heading);
      return text.getBoundingClientRect().right;
    });
    const count = await queue.getByText("2 saved", { exact: true }).boundingBox();
    expect(headingRight).toBeLessThanOrEqual(count.x);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await page.getByTitle("Open this analysis").filter({ hasText: second.filename }).click();
    await expect(page.locator(".header-filename")).toHaveText(second.filename);
  } finally {
    firstDelay.release();
    secondDelay.release();
    await page.close();
  }
}

async function checkClearQueue(width) {
  const page = await openPage({ width, height: isTouch(width) ? 640 : 900 });
  const cards = page.locator(".example-card");
  const first = await sampleInfo(cards.nth(0));
  const delayed = await delayResponse(page, first.isPose);
  try {
    await cards.nth(0).click();
    await waitForRequest(delayed);
    await cards.nth(1).click();
    await expect(page.locator(".queue-queued")).toHaveCount(1);
    const clear = page.getByRole("button", { name: "Clear queue" });
    await activate(page, clear);
    await expect(page.locator(".queue-queued")).toHaveCount(0);
    await expect(page.locator(".queue-processing")).toContainText(first.filename);
    await expect(clear).toBeDisabled();
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    if (isTouch(width)) {
      await page.getByRole("button", { name: `Stop ${first.filename}`, exact: true }).tap();
      await expect(page.locator(".queue-row")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Analysis views" })).toHaveCount(0);
    } else {
      delayed.release();
      await expect(page.locator(".queue-done")).toHaveCount(1, ANALYZED);
      await expect(page.locator(".header-filename")).toHaveText(first.filename);
    }
  } finally {
    delayed.release();
    await page.close();
  }
}

async function checkShotEditing(width) {
  const page = await openExample(1, { width, height: isTouch(width) ? 700 : 900 });
  try {
    const frame = page.getByRole("spinbutton", { name: "Release frame" });
    const save = page.getByRole("button", { name: "Save timing / shooter correction" });
    const addMiss = page.getByRole("button", { name: "Add missed attempt at this frame" });
    const note = page.getByRole("textbox", { name: "Shot notes" });
    const alert = page.getByRole("alert");
    const overview = page.getByRole("button", { name: "Overview", exact: true });
    const original = await readExport(page);
    const lastFrame = (await readResult(page)).session.frame_count - 1;
    expect(original).toHaveLength(1);
    expect(original[0].outcome).toBe("make");
    await expect(page.getByRole("link", { name: "Source original" })).toHaveAttribute("href", /\/examples\//);
    await expect(page.getByRole("link", { name: "Annotated MP4" })).toHaveCount(0);
    await note.fill("Keep the follow-through");

    // The field only holds whole frames from the start of the clip.
    await expect(frame).toHaveValue(String(original[0].release_frame));
    for (const [typed, shown] of [["", "0"], ["-1", "0"], ["1.5", "1"]]) {
      await frame.fill(typed);
      await expect(frame).toHaveValue(shown);
    }
    // A frame past the end, or one another attempt uses, changes nothing.
    for (const [value, button, message] of [
      [lastFrame + 1, save, `Enter a whole release frame from 0 to ${lastFrame}`],
      [lastFrame + 1, addMiss, `Enter a whole release frame from 0 to ${lastFrame}`],
      [original[0].release_frame, addMiss, occupiedFrame],
    ]) {
      await frame.fill(String(value));
      await activate(page, button);
      await expect(alert).toHaveText(message);
      await expect(frame).toHaveValue(String(value));
      expect(await readExport(page)).toEqual(original);
    }

    await frame.fill(String(lastFrame));
    await activate(page, save);
    await expect(alert).toHaveCount(0);
    expect((await readExport(page))[0]).toMatchObject({ outcome: "make", release_frame: lastFrame, end_frame: lastFrame });
    await activate(page, addMiss);
    await expect(alert).toHaveText(occupiedFrame);

    // An added miss counts, once. A double-click adds one attempt and isn't an error.
    await frame.fill("0");
    await (isTouch(width) ? addMiss.tap() : addMiss.dblclick());
    await expect(alert).toHaveCount(0);
    await activate(page, overview);
    await expect(summary(page, "Observed FT%")).toHaveText("50%");
    const edited = await readExport(page);
    expect(edited).toHaveLength(2);
    expect(edited[1]).toMatchObject({ outcome: "miss", release_frame: 0 });
    await activate(page, addMiss);
    await expect(alert).toHaveText(occupiedFrame);
    expect(await readExport(page)).toEqual(edited);
    await activate(page, page.getByRole("button", { name: "Next shot" }));
    await expect(note).toHaveValue("");
    await activate(page, page.getByRole("button", { name: "Previous shot" }));
    await expect(note).toHaveValue("Keep the follow-through");
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);

    // Totals and exports come from the saved shots, not from saved copies of the totals.
    await reopenEdited(page, (result) => {
      result.summary.observed_ft_pct = 0;
      result.artifacts.shots_jsonl = "data:application/json,%5B%5D";
    });
    await activate(page, overview);
    await expect(summary(page, "Observed FT%")).toHaveText("50%");
    expect(await readExport(page)).toEqual(edited);
    await expect(note).toHaveValue("Keep the follow-through");
  } finally {
    await page.close();
  }
}

async function checkShooterCorrection() {
  const page = await openExample(1, { width: 390, height: 780 });
  try {
    const shooter = page.getByRole("textbox", { name: "Shooter label (optional)" });
    const frame = page.getByRole("spinbutton", { name: "Release frame" });
    const save = page.getByRole("button", { name: "Save timing / shooter correction" });
    const [original] = await readExport(page);
    const { fps } = (await readResult(page)).session;
    const release = original.release_frame - 3;
    await expect(shooter).toHaveValue(original.evidence.pose_track_id);

    // Setting the result neither saves nor discards the other fields.
    await shooter.fill("reviewed-player");
    await frame.fill(String(release));
    await page.getByRole("group", { name: "Correct shot outcome" }).getByRole("button", { name: "Missed", exact: true }).tap();
    await expect.poll(async () => (await readExport(page))[0].outcome).toBe("miss");
    const [outcomeOnly] = await readExport(page);
    expect(outcomeOnly.release_frame).toBe(original.release_frame);
    expect(outcomeOnly.evidence.shooter_id).toBe(original.evidence.shooter_id);
    await expect(shooter).toHaveValue("reviewed-player");
    await expect(frame).toHaveValue(String(release));

    await save.tap();
    const time = `00:${(release / fps).toFixed(2).padStart(5, "0")}`;
    await expect(metric(page, "Release")).toHaveText(time);
    await expect(player(page).locator(".release-marker")).toHaveAttribute("title", `Release ${time}`);
    const [corrected] = await readExport(page);
    expect(corrected).toMatchObject({
      outcome: "miss",
      release_frame: release,
      evidence: {
        shooter_id: "reviewed-player",
        pose_track_id: original.evidence.pose_track_id,
        motion_events: { release_frame: release, timing_source: "manual_review" },
      },
    });

    // Older saves could keep the detector's release beside the corrected one.
    await reopenEdited(page, ({ shots: [shot] }) => {
      shot.evidence.motion_events.release_frame += 3;
      shot.evidence.motion_events.release_after_takeoff_ms = 1;
    });
    await expect(shooter).toHaveValue("reviewed-player");
    await expect(frame).toHaveValue(String(release));
    expect((await readExport(page))[0]).toEqual(corrected);

    // Clearing the label removes it for good, and leaves the other corrections alone.
    await shooter.fill("");
    await save.tap();
    await expect.poll(async () => (await readExport(page))[0].evidence.shooter_id).toBeNull();
    await reopen(page);
    await expect(frame).toHaveValue(String(release));
    await expect(shooter).toHaveValue("");
    expect((await readExport(page))[0]).toMatchObject({ outcome: "miss", evidence: { shooter_id: null } });
  } finally {
    await page.close();
  }
}

async function checkExportName() {
  const page = await openExample(1);
  try {
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Shot data JSON" }).click();
    expect((await download).suggestedFilename()).toBe("shot-data.json");
  } finally {
    await page.close();
  }
}

/** Without site storage, or once it's full, a review still opens and keeps notes while it's open. */
async function checkUnsavedNotes() {
  const page = await openPage({ before: () => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Site storage is blocked", "SecurityError"); } });
  } });
  const note = page.getByRole("textbox", { name: "Shot notes" });
  const warning = page.getByText("Your browser isn’t saving notes. They’ll be lost when you leave this review.");
  const step = (name) => page.getByRole("button", { name, exact: true }).click();
  try {
    await page.locator(".example-card").first().click();
    await expect(note).toBeVisible(ANALYZED);
    await expect(warning).toBeVisible();
    await note.fill("Hold the finish");
    await page.getByRole("spinbutton", { name: "Release frame" }).fill("0");
    await page.getByRole("button", { name: "Add missed attempt at this frame" }).click();
    await step("Next shot");
    await expect(note).toHaveValue("");
    await step("Previous shot");
    await expect(note).toHaveValue("Hold the finish");
  } finally {
    await page.close();
  }

  const full = await openExample(1);
  try {
    const typed = full.getByRole("textbox", { name: "Shot notes" });
    const unsaved = full.getByText("Your browser isn’t saving notes.");
    await expect(unsaved).toHaveCount(0);
    await full.evaluate(() => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = () => { throw new DOMException("Storage is full", "QuotaExceededError"); };
      window.freeStorage = () => { Storage.prototype.setItem = setItem; };
    });
    await typed.fill("Too long to save");
    await expect(unsaved).toBeVisible();
    await full.evaluate(() => window.freeStorage());
    await typed.fill("Saved again");
    await expect(unsaved).toHaveCount(0);
    await reopen(full);
    await expect(typed).toHaveValue("Saved again");
  } finally {
    await full.close();
  }
}

/** The page no longer makes jump-shot reviews, but still opens ones saved when it did. */
async function checkSavedJumpShots() {
  const page = await openExample(1, { width: 390, height: 780 });
  try {
    const guard = { id: "guard-2", role: "opponent", evidence_frames: [100] };
    const coach = { id: "coach-1", role: "opponent", evidence_frames: [100] };
    await reopenEdited(page, (result) => {
      const [shot] = result.shots;
      const attempt = (id, outcome, evidence) => ({ ...shot, id, outcome, release_frame: shot.release_frame + id,
        evidence: { ...shot.evidence, shot_prediction: undefined, ...evidence } });
      result.shot_mode = "jump_shot";
      result.shots = [
        // Early saves named an excluded type without its status, and replaced defenders with bare labels.
        attempt(1, "make", { shot_type: "pump_fake", statistics_eligibility: undefined, defenders: [{ id: "old-label" }] }),
        attempt(2, "make", { shot_type: "three_pointer", defenders: [guard, coach], team_assignments: { "coach-1": "official" } }),
        attempt(3, "miss", { shot_type: "three_pointer" }),
      ];
    });
    await page.getByRole("button", { name: "Overview", exact: true }).tap();
    await expect(summary(page, "Attempts")).toHaveText("2");
    await expect(summary(page, "Actual makes / misses")).toHaveText("1 / 1");
    await expect(summary(page, "Observed FG%")).toHaveText("50%");
    await expect(summary(page, "Three-point%")).toHaveText("50%");
    await expect(page.getByText("1 proposal(s) excluded from jump-shot statistics after review")).toBeVisible();
    const [fake, three] = (await readExport(page)).map(({ evidence }) => evidence);
    expect(fake).toMatchObject({ statistics_eligibility: { status: "excluded" }, defender_ids: ["old-label"], defenders: [] });
    expect(three).toMatchObject({ defenders: [guard], detected_defenders: [guard, coach] });
  } finally {
    await page.close();
  }
}

async function checkMeasurements() {
  const page = await openExample(5);
  const assertMeasurements = async () => {
    await expect(metric(page, "Entry angle")).toHaveText(/^4[3-7]\.\d° · estimated$/);
    await expect(metric(page, "Release speed")).toHaveText(/^4\.[4-9] m\/s · estimated$/);
    await expect(metric(page, "Release height")).toHaveText(/^2\.[5-9]\d m$/);
    await expect(metric(page, "Arc peak")).toHaveText(/^3\.[5-8]\d m$/);
    await expect(metric(page, "Elbow extension")).toHaveText(/^-?\d{1,2} ms$/);
    await expect(metric(page, "Follow-through")).toHaveText(/^≥(8[5-9]\d|9[0-4]\d) ms$/);
    await expect(metric(page, "Future FT%")).toHaveText("Unavailable");
    const [shot] = await readExport(page);
    expect(shot.evidence.metric_uncertainty.entry_angle_deg).toBeGreaterThan(0);
    expect(shot.evidence.browser_flight_fit.verified_measurement.rim_samples).toBeGreaterThanOrEqual(5);
    expect(shot.evidence.predicted_ft_pct).toBeUndefined();
  };
  try {
    await assertMeasurements();
    const note = page.getByRole("textbox", { name: "Shot notes" });
    await note.fill("Review the release and follow-through");
    const original = await readResult(page);

    // An early save without checked measurements is measured again, and its guess at future shooting goes.
    await reopenEdited(page, (result) => {
      const [shot] = result.shots;
      result.analysis_version = "browser-motion-4";
      delete shot.evidence.browser_flight_fit.verified_measurement;
      Object.assign(shot.evidence, { predicted_ft_pct: 67, prediction_status: "confirmed_attempt_estimate", prediction_sample_size: 1 });
      result.summary.predicted_ft_pct = 67;
    });
    await expect.poll(async () => (await readResult(page)).analysis_version, ANALYZED).toBe(original.analysis_version);
    await assertMeasurements();
    await expect(note).toHaveValue("Review the release and follow-through");
    const restored = await readResult(page);
    expect(restored.session.id).toBe(original.session.id);
    expect(restored.shots[0].release_frame).toBe(original.shots[0].release_frame);
    expect(restored.summary.predicted_ft_pct).toBeNull();
  } finally {
    await page.close();
  }
}

async function checkShooterTrack(mode, width) {
  const page = await openExample(7, { mode, width, height: isTouch(width) ? 700 : 900 });
  try {
    const assessment = await readResult(page);
    expect(assessment.processing_mode).toBe(mode);
    expect(assessment.shots).toHaveLength(1);
    const [shot] = assessment.shots;
    const { pose_track_id: person, motion_events: motion } = shot.evidence;
    expect(person).toBeTruthy();
    expect(motion.timing_source).toBe("ball_departure");
    expect(motion.motion_start_source).toBe("tracked_shooter_pose");
    expect(motion.motion_start_time).toBeGreaterThan(3.05);
    expect(motion.motion_start_time).toBeLessThan(3.5);
    expect(shot.release_time).toBeGreaterThan(3.65);
    expect(shot.release_time).toBeLessThan(3.80);
    expect(shot.evidence.observed_ball_frames).toBeGreaterThanOrEqual({ normal: 4, deep: 5 }[mode]);
    const rimSamples = shot.evidence.browser_flight_fit.verified_measurement.rim_samples;
    expect(rimSamples).toBeGreaterThanOrEqual({ normal: 6, deep: 9 }[mode]);
    expect(rimSamples).toBeLessThanOrEqual({ normal: 8, deep: 12 }[mode]);
    // Only the shooter's pose is kept. They stand right of center in this clip.
    const poses = assessment.pose_overlay.frames;
    expect([...new Set(poses.map(({ track_id }) => track_id))]).toEqual([person]);
    const releasePose = poses.find(({ frame }) => frame === shot.evidence.pose_sample_frame);
    expect((releasePose.box[0] + releasePose.box[2]) / 2).toBeGreaterThan(840);

    // The pose is drawn where it was tracked, and the player says so where it wasn't.
    const coverageNote = player(page).getByText("Pose unavailable here");
    await seekTo(page, shot.release_time);
    await expect.poll(() => poseDrawn(page)).toBe(true);
    await expect(coverageNote).toBeHidden();
    const untracked = poses[0].frame / assessment.session.fps - 1;
    expect(untracked).toBeGreaterThan(0);
    await seekTo(page, untracked);
    await expect.poll(() => poseDrawn(page)).toBe(false);
    await expect(coverageNote).toBeVisible();
    await seekTo(page, shot.release_time);
    await expect.poll(() => poseDrawn(page)).toBe(true);
    await expect(coverageNote).toBeHidden();
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
  } finally {
    await page.close();
  }
}

async function checkSmoothPlayback(width) {
  const touch = isTouch(width);
  const page = await openExample(5, { width, height: 780 });
  try {
    const workspace = player(page);
    const video = workspace.locator("video");
    const timeline = workspace.getByRole("slider", { name: "Video position" });
    const sliderPosition = () => timeline.evaluate((element) => element.valueAsNumber);
    const play = workspace.getByRole("button", { name: "Play", exact: true });
    const pause = workspace.getByRole("button", { name: "Pause", exact: true });
    const releaseMarker = workspace.locator(".release-marker");
    await expect.poll(() => video.evaluate((element) => element.readyState)).toBeGreaterThanOrEqual(2);
    const releaseTitle = await releaseMarker.getAttribute("title");

    async function checkCadence() {
      await activate(page, play);
      await expect(pause).toBeVisible();
      const readings = await timeline.evaluate(async (slider) => {
        const video = slider.closest(".video-workspace").querySelector("video");
        const start = performance.now();
        const samples = [];
        while (performance.now() - start < 550) {
          await new Promise((resolve) => requestAnimationFrame(() => {
            const fill = Number.parseFloat(slider.style.getPropertyValue("--progress")) * video.duration / 100;
            samples.push({ video: video.currentTime, slider: slider.valueAsNumber, fill });
            resolve();
          }));
        }
        return {
          distinctVideo: new Set(samples.map(({ video }) => video)).size,
          distinctSlider: new Set(samples.map(({ slider }) => slider)).size,
          maxLag: Math.max(...samples.map(({ video, slider, fill }) => Math.max(Math.abs(video - slider), Math.abs(video - fill)))),
        };
      });
      expect(readings.distinctSlider).toBeGreaterThanOrEqual(8);
      expect(readings.distinctSlider / readings.distinctVideo).toBeGreaterThan(0.55);
      expect(readings.maxLag).toBeLessThan(0.085);
      await activate(page, pause);
      await expect(play).toBeVisible();
      const pausedTime = await position(page);
      await expect.poll(async () => Math.abs(await sliderPosition() - pausedTime)).toBeLessThan(0.011);
      await wait(100);
      expect(await position(page)).toBe(pausedTime);
      expect(await releaseMarker.getAttribute("title")).toBe(releaseTitle);
      return readings.distinctSlider;
    }

    const normalUpdates = await checkCadence();
    const bounds = await timeline.boundingBox();
    const target = { x: bounds.width / 2, y: bounds.height / 2 };
    if (touch) await timeline.tap({ position: target });
    else await timeline.click({ position: target });
    const duration = await video.evaluate((element) => element.duration);
    await expect.poll(async () => Math.abs(await position(page) - duration / 2)).toBeLessThan(0.1);
    await expect.poll(async () => Math.abs(await sliderPosition() - await position(page))).toBeLessThan(0.01);
    if (!touch) {
      const before = await sliderPosition();
      await timeline.press("ArrowRight");
      await expect.poll(() => position(page)).toBeCloseTo(before + 0.01, 2);
    }

    await activate(page, workspace.getByRole("combobox", { name: "Playback speed" }));
    await activate(page, page.getByRole("option", { name: "0.5×", exact: true }));
    await expect.poll(() => video.evaluate((element) => element.playbackRate)).toBe(0.5);
    const slowUpdates = await checkCadence();
    console.log(`Playback at ${width}px showed ${normalUpdates} bar updates at 1× and ${slowUpdates} at 0.5× in 550 ms, with pause and scrubbing in sync`);
  } finally {
    await page.close();
  }
}

async function checkReviewSeeks() {
  const page = await openExample(1, { width: 390, height: 844 });
  const lateMode = await delayResponse(page, (url) => url.searchParams.get("view") === "annotated");
  try {
    // Reviews with an annotated copy, such as the downloaded app's, can switch between videos.
    await reopenEdited(page, ({ shots, artifacts }) => {
      shots.push(...[1, 2, 3].map((offset) => ({ ...shots[0], id: shots[0].id + offset })));
      const annotated = new URL(artifacts.original);
      annotated.searchParams.set("view", "annotated");
      artifacts.annotated = annotated.href;
    });
    const { shots: [first], pose_overlay: { frames: poses, fps } } = await readResult(page);
    // A shot opens 0.7 seconds before its release, or where the shooter's pose starts if that's later.
    const start = Math.max(first.release_time - 0.7, poses[0].frame / fps);
    expect(start).toBeLessThan(first.release_time);
    const video = player(page).locator("video");
    const cards = page.locator(".shot-option");
    await expect(cards).toHaveCount(4);
    await expect.poll(() => position(page)).toBeCloseTo(start, 2);
    await seekTo(page, first.release_time + 1);
    await page.getByRole("button", { name: "Next shot" }).tap();
    await expect.poll(() => position(page)).toBeCloseTo(start, 2);
    await seekTo(page, first.release_time + 1);
    // Tapping the open shot goes back to it, which is all a one-shot clip's card can do.
    await cards.nth(1).tap();
    await expect.poll(() => position(page)).toBeCloseTo(start, 2);

    // Playback carries on through a switch to a video that's slow to load, and back again.
    const views = player(page).getByRole("group", { name: "Video view" });
    const play = player(page).getByRole("button", { name: "Play", exact: true });
    const pause = player(page).getByRole("button", { name: "Pause", exact: true });
    await play.tap();
    await expect.poll(() => paused(page)).toBe(false);
    await views.getByRole("button", { name: "Annotated" }).tap();
    await waitForRequest(lateMode);
    expect(await video.evaluate((element) => element.readyState)).toBe(0);
    await pause.tap();
    await expect(play).toBeVisible();
    await play.tap();
    await expect.poll(() => paused(page)).toBe(false);
    await views.getByRole("button", { name: "Original" }).tap();
    await expect.poll(() => paused(page)).toBe(false);
    expect(await position(page)).toBeGreaterThanOrEqual(start - 0.02);
    await pause.tap();

    // The strip follows the selected shot, including when the page gets narrower.
    const offsets = (card) => card.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const strip = element.parentElement.getBoundingClientRect();
      return { left: bounds.left - strip.left, right: strip.right - bounds.right };
    });
    const inStrip = async (card) => Object.values(await offsets(card)).every((space) => space >= -1);
    for (let index = 2; index < 4; index += 1) await page.getByRole("button", { name: "Next shot" }).tap();
    await expect(cards.last()).toHaveClass(/is-selected/);
    await expect.poll(() => inStrip(cards.last())).toBe(true);
    await page.setViewportSize({ width: 360, height: 844 });
    await expect.poll(() => inStrip(cards.last())).toBe(true);
    for (let index = 0; index < 3; index += 1) await page.getByRole("button", { name: "Previous shot" }).tap();
    await expect(cards.first()).toHaveClass(/is-selected/);
    await expect.poll(() => inStrip(cards.first())).toBe(true);
    // At 320px a card is wider than the strip, so its thumbnail and number stay in view.
    await page.setViewportSize({ width: 320, height: 844 });
    await page.getByRole("button", { name: "Next shot" }).tap();
    await expect.poll(async () => Math.abs((await offsets(cards.nth(1))).left)).toBeLessThanOrEqual(1);
  } finally {
    lateMode.release();
    await page.close();
  }
}

async function checkReviewLayout(width, height) {
  const page = await openPage({ width, height });
  try {
    if (isTouch(width)) await page.getByRole("button", { name: "Light", exact: true }).tap();
    await activate(page, page.locator(".example-card").nth(8));
    const workspace = player(page);
    const video = workspace.locator("video");
    const pose = workspace.locator("canvas");
    await expect(workspace).toBeVisible(ANALYZED);
    await expect.poll(() => position(page)).toBeGreaterThan(0);
    // Example 09 is far down the list on a phone, but its review opens at the top.
    await expect(workspace).toBeInViewport({ ratio: 0.99 });
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await expect(page.locator(".coach-tip")).toHaveCount(3);
    await page.getByRole("button", { name: "Why these tips?" }).click();
    await expect(page.locator(".coach-source-list strong").filter({ hasText: "% match" })).toHaveCount(3);
    await expect(page.locator(".coach-source-list a").first()).toHaveAttribute("href", /^https:/);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByRole("link", { name: "Shot data JSON", exact: true })).toBeInViewport({ ratio: 0.99 });
    await page.getByRole("button", { name: "Hide details" }).click();
    const initialPosition = await position(page);
    const views = workspace.getByRole("group", { name: "Video view" });
    await expect(views.getByRole("button")).toHaveText(["Pose", "Original"]);
    await expect(pose).toBeVisible();
    await views.getByRole("button", { name: "Original" }).click();
    await expect(pose).toHaveCount(0);
    expect(await position(page)).toBeCloseTo(initialPosition, 2);
    await views.getByRole("button", { name: "Pose" }).click();
    await expect(pose).toBeVisible();

    const menu = page.getByRole("button", { name: "Others", exact: true });
    const tools = await menu.boundingBox();
    const guide = await page.locator(".guide-trigger").boundingBox();
    expect(tools.x + tools.width <= guide.x || tools.y >= guide.y + guide.height).toBe(true);
    await menu.click();
    await expect(page.getByRole("menuitem", { name: "Freeze Floor" })).toBeVisible();
    await page.keyboard.press("Escape");

    if (width < 1280) return;
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    const totals = page.getByRole("region", { name: "Session summary" });
    expect(await totals.evaluate((strip) => new Set([...strip.children].map((card) => card.getBoundingClientRect().top)).size)).toBe(1);

    await workspace.getByRole("button", { name: "Full screen", exact: true }).click();
    const exit = workspace.getByRole("button", { name: "Exit full screen" });
    await expect(exit).toBeInViewport();
    expect(await page.evaluate(() => document.fullscreenElement?.classList.contains("video-workspace"))).toBe(true);
    await expect.poll(() => poseDrawn(page)).toBe(true);
    await workspace.getByRole("combobox", { name: "Playback speed" }).click();
    await workspace.getByRole("option", { name: "0.5×", exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.playbackRate)).toBe(0.5);
    await exit.click();
    await expect(workspace.getByRole("button", { name: "Full screen", exact: true })).toBeVisible();
    expect(await position(page)).toBeCloseTo(initialPosition, 2);

    await video.evaluate((element) => { element.currentTime = element.duration * 0.85; });
    await workspace.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => paused(page)).toBe(false);
    for (const hidden of [true, false]) {
      await page.evaluate((value) => {
        Object.defineProperty(document, "hidden", { configurable: true, value });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
      await expect.poll(() => paused(page)).toBe(true);
    }
    await page.getByTitle("Open this analysis").click();
    await expect.poll(() => position(page)).toBeCloseTo(initialPosition, 2);
    expect(await paused(page)).toBe(true);
    // Exercise the time display at a boundary that the short sample never reaches.
    await video.evaluate((element) => {
      Object.defineProperty(element, "currentTime", { configurable: true, value: 59.999 });
      element.dispatchEvent(new Event("timeupdate"));
    });
    await expect(workspace.locator(".timecode")).toHaveText(/^01:00\.00 \/ /);
    await video.evaluate((element) => {
      delete element.currentTime;
      element.dispatchEvent(new Event("timeupdate"));
    });
    await page.evaluate(() => { HTMLElement.prototype.requestFullscreen = undefined; });
    await workspace.getByRole("button", { name: "Full screen", exact: true }).click();
    await expect(workspace.getByRole("alert")).toHaveText("Full screen is unavailable in this browser");
  } finally {
    await page.close();
  }
}

async function checkPlaybackFocus(width) {
  const mobile = isTouch(width);
  const page = await openPage({ width, height: mobile ? 700 : 900 });
  const screenshotDirectory = process.env.ARC_ANALYZER_FOCUS_SCREENSHOTS;
  try {
    if (mobile) await activate(page, page.getByRole("button", { name: "Light", exact: true }));
    await activate(page, page.locator(".example-card").filter({ hasText: "Example 05" }));
    const workspace = player(page);
    await expect(workspace).toBeVisible(ANALYZED);
    const play = workspace.locator(".play-button");
    const slider = workspace.getByRole("slider", { name: "Video position" });
    const mode = workspace.getByRole("button", { name: "Original", exact: true });
    const notes = page.getByRole("textbox", { name: "Shot notes" });
    const guide = page.getByRole("button", { name: "How to use ARCade Hoops" });

    await activate(page, play);
    await expect(play).toHaveAccessibleName("Pause");
    await page.keyboard.press("ArrowRight");
    await expect(play).toHaveCSS("outline-style", "none");
    await activate(page, play);
    await expect(play).toHaveAccessibleName("Play");

    await activate(page, mode);
    await page.keyboard.press("Tab");
    await expect(play).toBeFocused();
    await expect(play).toHaveCSS("outline-style", "solid");
    await expect(play).toHaveCSS("outline-color", mobile ? "rgb(27, 38, 33)" : "rgb(243, 241, 236)");
    if (screenshotDirectory && !mobile) {
      await workspace.locator(".transport").screenshot({ path: `${screenshotDirectory}/arc-keyboard-focus.png` });
    }
    await activate(page, play);
    await expect(play).toHaveAccessibleName("Pause");
    await expect(play).toHaveCSS("outline-style", "none");
    await activate(page, play);
    await expect(play).toHaveAccessibleName("Play");
    if (mobile) await expect(play).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    if (screenshotDirectory) {
      if (!mobile) await page.mouse.move(0, 0);
      await workspace.locator(".transport").screenshot({ path: `${screenshotDirectory}/arc-pointer-${width}.png` });
    }

    await activate(page, slider);
    await expect(slider).toHaveCSS("outline-style", "none");
    await activate(page, mode);
    await page.keyboard.press("Tab");
    await expect(play).toBeFocused();
    if (!mobile) {
      await page.keyboard.press("Tab");
      await expect(workspace.getByRole("button", { name: "Back 10 seconds" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(workspace.getByRole("button", { name: "Forward 10 seconds" })).toBeFocused();
    }
    await page.keyboard.press("Tab");
    await expect(slider).toBeFocused();
    await expect(slider).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("ArrowRight");
    if (screenshotDirectory && !mobile) {
      await workspace.locator(".transport").screenshot({ path: `${screenshotDirectory}/arc-keyboard-scrub.png` });
    }

    await activate(page, notes);
    await expect(notes).toBeFocused();
    await expect(notes).toHaveCSS("outline-style", "none");
    await page.keyboard.type("Keep the follow-through");
    await expect(notes).toHaveValue("Keep the follow-through");
    await expect(notes).toHaveCSS("outline-style", "none");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(notes).toBeFocused();
    await expect(notes).toHaveCSS("outline-style", "solid");

    await activate(page, guide);
    const closeGuide = page.getByRole("button", { name: "Close guide" });
    await expect(closeGuide).toBeFocused();
    await expect(closeGuide).toHaveCSS("outline-style", "none");
    await activate(page, closeGuide);
    await expect(guide).toBeFocused();
    await expect(guide).toHaveCSS("outline-style", "none");

    await activate(page, page.getByRole("button", { name: "Games", exact: true }));
    await page.keyboard.press("ArrowDown");
    const menuItem = page.getByRole("menuitem", { name: "Shotform Jenga" });
    await expect(menuItem).toBeFocused();
    await expect(menuItem).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Escape");
  } finally {
    await page.close();
  }
  console.log(`Focus at ${width}px kept keyboard navigation visible and removed unwanted outlines on pointer playback, scrubbing, notes, and dialog buttons`);
}

async function checkNativeReconnect() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  const pendingPoll = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const releasePoll = Promise.withResolvers();
  let polls = 0;
  const status = (id, value, result = null) => ({
    id, status: value, result, filename: id + ".mp4", stage: value,
    frames_done: 0, frames_total: 0, error: null,
  });
  await page.addInitScript(() => {
    const entry = (id, status, options = {}) => ({
      id, status, filename: id + ".mp4", kind: "upload", stage: "Test",
      progress: 0, error: null, processingMode: "normal", shotMode: "free_throw", ...options,
    });
    localStorage.setItem("arc-analysis-queue-v2", JSON.stringify([
      entry("active", "processing", { jobId: "active" }),
      entry("waiting", "queued"),
      entry("interrupted", "processing"),
      entry("broken", "done", { jobId: "broken" }),
      entry("next", "queued", { kind: "example", exampleId: "example-1" }),
    ]));
  });
  await page.route("**/api/examples", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs/active", async (route) => {
    if (route.request().method() === "DELETE") {
      cancelled.resolve();
      return route.fulfill({ json: status("active", "cancelled") });
    }
    polls += 1;
    pendingPoll.resolve();
    await releasePoll.promise;
    await route.fulfill({ json: status("active", "processing") }).catch(() => {});
  });
  await page.route("**/api/jobs/broken", (route) => route.fulfill({ json: status("broken", "done") }));
  await page.route("**/api/examples/example-1/jobs?**", (route) => route.fulfill({ json: { job_id: "next" } }));
  await page.route("**/api/jobs/next", (route) => route.fulfill({ json: status("next", "done") }));
  try {
    await page.goto(base);
    await waitForRequest({ requested: pendingPoll.promise });
    const stop = page.getByRole("button", { name: "Stop active.mp4", exact: true });
    await expect(stop).toBeVisible();
    await expect(page.locator(".queue-queued")).toHaveCount(1);
    await expect(page.locator(".queue-error").filter({ hasText: "waiting.mp4" })).toContainText("Add the video again");
    await expect(page.locator(".queue-error").filter({ hasText: "interrupted.mp4" })).toContainText("Add the video again");
    await expect(page.locator(".queue-error").filter({ hasText: "broken.mp4" })).toContainText("No review result was saved");
    expect(polls).toBe(1);
    await stop.click();
    await waitForRequest({ requested: cancelled.promise });
    await expect(page.locator(".queue-error").filter({ hasText: "next.mp4" })).toContainText("No review result was saved");
    releasePoll.resolve();
    await expect(page.locator(".queue-row").filter({ hasText: "active.mp4" })).toHaveCount(0);
    await expect(page.locator(".queue-processing, .queue-queued")).toHaveCount(0);
  } finally {
    releasePoll.resolve();
    await page.close();
  }
}

async function checkNativeEdits() {
  const page = await openPage();
  const firstSave = Promise.withResolvers();
  const acknowledgeFirst = Promise.withResolvers();
  const sent = [];
  const id = "overlapping-review";
  const shot = {
    id: 1, outcome: "review", confidence: 0.6, confidence_label: "review", release_frame: 30, release_time: 1,
    end_frame: 50, release_speed_ms: null, release_height_m: null, entry_angle_deg: null, arc_peak_m: null,
    form: { elbow: null, knee: null, shoulder: null, hip: null }, flags: [], evidence: { shooter_id: null },
  };
  const result = {
    session: { id, filename: "Review.mp4", width: 1280, height: 720, fps: 30, frame_count: 60, duration: 2 },
    summary: { attempts: 1, makes: 0, misses: 0, review: 1, fg_pct: null, best_streak: 0, average_confidence: 60 },
    shot_mode: "free_throw", shots: [shot], warnings: [],
    artifacts: { original: "", annotated: "", pose: "", shots_jsonl: "", analysis_json: "", thumbnails: [] },
  };
  try {
    await page.addInitScript((id) => {
      localStorage.setItem("arc-analysis-queue-v2", JSON.stringify([{
        id, jobId: id, filename: "Review.mp4", kind: "upload", status: "done", progress: 100,
        processingMode: "normal", shotMode: "free_throw", error: null,
      }]));
    }, id);
    await page.route(`**/api/jobs/${id}`, (route) => route.fulfill({ json: { id, status: "done", result } }));
    await page.route(`**/api/sessions/${id}/shots/1`, async (route) => {
      const changes = route.request().postDataJSON();
      sent.push(changes);
      shot.release_frame = changes.release_frame;
      shot.evidence.shooter_id = changes.shooter_id;
      const json = structuredClone(result);
      if (sent.length === 1) {
        firstSave.resolve();
        await acknowledgeFirst.promise;
      }
      await route.fulfill({ json });
    });
    await reopen(page);
    const shooter = page.getByRole("textbox", { name: "Shooter label (optional)" });
    const frame = page.getByRole("spinbutton", { name: "Release frame" });
    const save = page.getByRole("button", { name: "Save timing / shooter correction" });
    const first = { release_frame: 20, shooter_id: "first-label" };
    const second = { release_frame: 25, shooter_id: "second-label" };
    await expect(frame).toHaveValue("30");
    await shooter.fill(first.shooter_id);
    await frame.fill(String(first.release_frame));
    await save.click();
    await waitForRequest({ requested: firstSave.promise });
    await shooter.fill(second.shooter_id);
    await frame.fill(String(second.release_frame));
    await save.click();
    // The later save waits, so an older reply can't replace it.
    await wait(300);
    expect(sent).toEqual([first]);
    acknowledgeFirst.resolve();
    await expect.poll(() => sent).toEqual([first, second]);
    await expect(shooter).toHaveValue(second.shooter_id);
    await expect(frame).toHaveValue(String(second.release_frame));
    await reopen(page);
    await expect(shooter).toHaveValue(second.shooter_id);
    await expect(frame).toHaveValue(String(second.release_frame));

    const addMiss = page.getByRole("button", { name: "Add missed attempt at this frame" });
    const releaseAdd = Promise.withResolvers();
    let addRequests = 0;
    await page.route(`**/api/sessions/${id}/shots`, async (route) => {
      addRequests += 1;
      await releaseAdd.promise;
      await route.fulfill({ status: 409, json: { detail: occupiedFrame } });
    });
    await addMiss.dblclick();
    await expect.poll(() => addRequests).toBe(1);
    // A second click waits for the first one's answer.
    await addMiss.click({ force: true });
    releaseAdd.resolve();
    await expect(page.getByRole("alert").filter({ hasText: occupiedFrame })).toBeVisible();
    await expect(addMiss).toBeEnabled();
    await expect(frame).toHaveValue(String(second.release_frame));
    // The answer can also arrive between the two clicks of a double-click.
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    // Requests go out one at a time, so give another one time to follow.
    await wait(500);
    expect(addRequests).toBe(1);
    await addMiss.click();
    await expect.poll(() => addRequests).toBe(2);

    // Removing a label sends that it's gone, not nothing.
    await shooter.fill("");
    await save.click();
    await expect.poll(() => sent.at(-1)).toEqual({ release_frame: second.release_frame, shooter_id: null });
    await reopen(page);
    await expect(shooter).toHaveValue("");
  } finally {
    acknowledgeFirst.resolve();
    await page.close();
  }
}

/** On a laptop, the whole review is in view. These two examples have the longest coaching and result text. */
async function checkReviewFits(number) {
  const page = await openExample(number);
  const fits = (height) => expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(height);
  try {
    for (const [width, height] of [[1440, 900], [1469, 735], [1280, 720]]) {
      await page.setViewportSize({ width, height });
      for (const tab of ["Shot 01", "Tracking"]) {
        await page.getByRole("button", { name: tab, exact: true }).click();
        await fits(height);
        for (const part of [".outcome-panel", ".notes-panel", ".export-panel"]) await expect(page.locator(part)).toBeInViewport({ ratio: 0.99 });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await fits(900);
  } finally {
    await page.close();
  }
}

const CHECKS = nativeBase ? {
  async reconnect() {
    await checkNativeReconnect();
    console.log("The local queue polls each job once, recovers missing results, and moves on after a stalled poll is stopped");
  },
  async edits() {
    await checkNativeEdits();
    console.log("Overlapping local corrections save in order, a label can be removed, and a double-click adds one attempt");
  },
} : {
  async navigation() {
    await checkNavigation();
    console.log("Menus work by mouse, touch, and keyboard, and the upload box is in view, at five widths");
  },
  async queue() {
    await checkCancellation("metadata");
    await checkCancellation("pose");
    for (const width of [1440, 320]) {
      await checkBackgroundCompletion(width);
      await checkClearQueue(width);
    }
    await checkQueueReload();
    console.log("Stopping, clearing, and reloading keep the queue moving, and a finished clip doesn’t replace the open review");
  },
  async stalls() {
    await checkCancellation("seek");
    await checkSeekTimeout();
    console.log("Without WebCodecs, a stalled or misplaced seek can be stopped or fails cleanly, and the next clip runs");
  },
  async uploads() {
    await checkUploads();
    console.log("Dropped files, keyboard uploads, and choosing the same file twice reach the queue, and an upload plays");
  },
  async editing() {
    await checkShotEditing(1440);
    await checkShotEditing(320);
    await checkShooterCorrection();
    await checkExportName();
    await checkUnsavedNotes();
    console.log("Release frames, shooter labels, added attempts, and notes save, reject bad frames, and survive a reload");
  },
  async measurements() {
    await checkMeasurements();
    await checkSavedJumpShots();
    console.log("Example 05’s measurements hold, and older free-throw and jump-shot reviews open up to date");
  },
  async shooter() {
    await checkShooterTrack("normal", 1440);
    await checkShooterTrack("deep", 320);
    console.log("Example 07 finds the shooter, times the shot, and draws only the tracked pose in Normal and Deep");
  },
  async playback() {
    await checkSmoothPlayback(1440);
    await checkSmoothPlayback(390);
    await checkReviewSeeks();
    console.log("Playback, scrubbing, shot changes, and switching to a slow video stay in sync");
  },
  async focus() {
    await checkPlaybackFocus(1440);
    await checkPlaybackFocus(390);
  },
  async layout() {
    for (const [width, height] of [[1440, 900], [1469, 735], [1280, 720], [1050, 780], [320, 640]]) await checkReviewLayout(width, height);
    for (const number of [1, 3]) await checkReviewFits(number);
    console.log("Review controls, video views, full screen, reopening, and hidden-tab pausing work from 320 to 1469 px");
  },
};

const names = process.argv.slice(2);
const unknown = names.filter((name) => !Object.hasOwn(CHECKS, name));
try {
  if (unknown.length) throw new Error(`Unknown check: ${unknown.join(", ")}. Choose from ${Object.keys(CHECKS).join(", ")}`);
  for (const name of names.length ? names : Object.keys(CHECKS)) {
    await CHECKS[name]();
    expect(errors).toEqual([]);
  }
} finally {
  await browser.close();
}
