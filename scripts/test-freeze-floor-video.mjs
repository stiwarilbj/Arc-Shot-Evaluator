import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { VIDEO_SAMPLES } from "../frontend/src/features/freezeFloor/videoSamples.ts";
import { landmarksFor } from "../frontend/src/features/freezeFloor/geometry.ts";

// Real video decoding, seeking, and storage in a browser · A worker fixture
// returns a known court so every paused frame has something to inspect
const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const { chromium, expect } = require("@playwright/test");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [], uploads = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (e) => { if (["error", "warning"].includes(e.type())) errors.push(e.text()); });
page.on("request", (r) => { if (r.method() !== "GET") uploads.push(r.url()); });
// A plain overhead-like view: feet scaled into the lower part of the frame
const anchorsFor = (type) => landmarksFor(type)
  .filter((l) => ["baseline-left", "baseline-right", "free-left", "free-right", "half-left", "half-right"].includes(l.id))
  .map((l) => ({ landmark: l.id, x: 0.1 + (l.court.x / 50) * 0.8, y: 0.3 + (l.court.y / 47) * 0.6 }));
await context.addInitScript((fixtures) => {
  window.jobs = [];
  window.stopped = 0;
  window.delay = 0;
  window.shift = 0;
  window.encoding = 0;
  const encode = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
    return encode.call(this, (blob) => setTimeout(() => callback(blob), window.encoding), ...args);
  };
  const NativeWorker = window.Worker;
  window.Worker = function (url, options) {
    if (!String(url).includes("inference.worker")) return new NativeWorker(url, options);
    let stopped = false;
    return {
      terminate() { if (!stopped) window.stopped++; stopped = true; },
      postMessage(r) {
        window.jobs.push({ width: r.image.width, height: r.image.height, court: r.court ?? null, likely: r.likely ?? null });
        r.image.close();
        const court = r.court ?? "fiba", n = window.jobs.length;
        setTimeout(() => { if (!stopped) this.onmessage?.({ data: {
          type: "result", imageId: r.imageId, jobId: r.jobId, revision: r.revision,
          court, recognition: { level: "fair", score: 0.71 },
          anchors: fixtures[court].map((a, i) => ({ id: `a${n}-${i}`, landmark: a.landmark, image: { x: a.x, y: a.y + window.shift }, enabled: true, origin: "model", confidence: 0.7, error: 0.001 })),
          contacts: [0.4, 0.6].map((x, i) => ({ id: `c${n}-${i}`, label: String(i + 1), image: { x, y: 0.5 }, status: "uncertain", team: ["home", "away"][i], box: [x - 0.03, 0.3, x + 0.03, 0.51] })),
          teamColors: { home: "white", away: "blue" },
          provider: "wasm", warnings: [],
        } }); }, window.delay);
      },
    };
  };
}, { fiba: anchorsFor("fiba"), nba: anchorsFor("nba"), ncaa: anchorsFor("ncaa") });
const url = process.env.FREEZE_FLOOR_URL || "http://127.0.0.1:5178/Arc-Shot-Evaluator/#freeze-floor";
const button = (name) => page.getByRole("button", { name, exact: true });
const video = page.getByLabel("Local video preview", { exact: true });
const status = page.locator(".ff-status"), seconds = page.getByLabel("Video moment in seconds", { exact: true });
const jobs = () => page.evaluate(() => window.jobs);
const moments = page.locator(".ff-moment");
const still = page.locator(".ff-photo>svg image");
const settled = async (count) => {
  await expect.poll(async () => (await jobs()).length).toBe(count);
  await expect(page.locator(".ff-progress")).toHaveCount(0);
  await expect(status).toContainText("Fair match");
};
const fits = async () => assert.ok(await page.evaluate(() =>
  document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth), "the whole page stays in view");
try {
  await page.goto(url);
  await expect(status).toContainText("Alignment ready");
  await button("Example videos").click();
  // Every example shows with its name, without scrolling the chooser
  const examples = page.locator(".ff-video-samples button");
  await expect(examples).toHaveCount(VIDEO_SAMPLES.length);
  for (const [width, height] of [[1366, 768], [1536, 730], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.locator("#ff-video-chooser").evaluate((e) => e.scrollHeight <= e.clientHeight), `the examples fit at ${width} by ${height}`);
    await fits();
  }
  await examples.first().click();
  // The opening frame is inspected straight away, in the photo stage
  await settled(1);
  await expect(video).toBeVisible();
  await expect(still).toHaveCount(1);
  await expect(page.locator(".ff-panel h2").first()).toContainText("Inspecting frame 0:00.00");
  await fits();
  const paused = await page.locator(".ff-photo").boundingBox();

  // Playing puts the moving picture back and locks everything that needs a still
  await button("Play video").click();
  await expect(status).toContainText("Playing");
  await expect(still).toHaveCount(0);
  for (const name of ["Save project", "Download PNG", "Snap to lines", "Overlay looks right", "Measure distance", "Find court & players"])
    await expect(button(name)).toBeDisabled();
  await expect(page.locator(".ff-stage-note")).toContainText("Pause the video");
  const playing = await page.locator(".ff-photo").boundingBox();
  assert.ok(Math.abs(playing.height - paused.height) < 2 && Math.abs(playing.y - paused.y) < 2, "the picture does not jump between playing and paused");
  await page.waitForTimeout(500);
  await button("Pause and inspect").click();
  await settled(2);
  const at = await video.evaluate((v) => v.currentTime);
  assert.ok(at > 0.2, "the clip moved before the pause");
  await expect(moments).toHaveCount(2);
  const size = await video.evaluate((v) => ({ width: v.videoWidth, height: v.videoHeight }));
  assert.deepEqual((await jobs())[1], { ...size, court: null, likely: "fiba" }, "the paused frame itself is analyzed at full size");
  // The still shows the same pixels the video paused on
  const drift = await page.evaluate(async () => {
    const v = document.querySelector(".ff-photo video"), image = new Image();
    image.src = document.querySelector(".ff-photo>svg image").getAttribute("href");
    await image.decode();
    const read = (source) => {
      const c = Object.assign(document.createElement("canvas"), { width: 64, height: 48 }), g = c.getContext("2d");
      g.drawImage(source, 0, 0, 64, 48);
      return g.getImageData(0, 0, 64, 48).data;
    }, a = read(v), b = read(image);
    return a.reduce((s, value, i) => s + Math.abs(value - b[i]), 0) / a.length;
  });
  assert.ok(drift < 4, `the inspected still matches the paused video, mean difference ${drift}`);
  await expect(page.getByLabel("Court type")).toHaveValue("auto");
  await expect(page.getByLabel("Court type")).toContainText("Auto · FIBA");
  await expect(page.locator(".ff-panel h2").nth(1)).toContainText("FIBA · 49.2 × 45.9 ft");

  // Confirm, measure, and read a floor position on this frame
  await button("Overlay looks right").click();
  await expect(status).toContainText("Alignment ready");
  await button("Measure distance").click();
  const courtPoint = (x, y) => page.locator(".ff-panel").nth(1).locator("svg").evaluate((svg, v) => {
    const q = new DOMPoint(v.x + 2, v.y + 2).matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, { x, y });
  for (const [x, y] of [[18, 25], [28, 25]]) {
    const p = await courtPoint(x, y);
    await page.mouse.move(p.x, p.y);
    await expect(page.locator(".ff-reading")).toContainText("from the hoop");
    await page.mouse.click(p.x, p.y);
  }
  await expect(page.locator(".ff-measurements")).toContainText("Approx 10.0 ft");
  await page.screenshot({ path: "/tmp/freeze-floor-video-paused.png" });
  const reviewed = page.locator('.ff-moment[data-reviewed="true"]');

  // Every player on the frozen frame carries a label with the spot and distance
  const labels = page.locator(".ff-photo [data-player-label]"), toggle = page.getByRole("checkbox", { name: "Player labels", exact: true });
  await expect(toggle).toBeChecked();
  await expect(labels).toHaveCount(2);
  await expect(labels.first()).toHaveText(/^\d(Left|Right|Top|High|Free|Paint|Near).* ?\d+ ft$/);
  await expect(page.locator(".ff-panel").nth(1).locator("[data-player-label]")).toHaveCount(0);
  const plain = await video.evaluate(() => {
    const boxes = [...document.querySelectorAll(".ff-photo [data-player-label]")].map((g) => g.getBoundingClientRect());
    return { heights: boxes.map((b) => b.height), overlap: boxes[0].left < boxes[1].right && boxes[1].left < boxes[0].right && boxes[0].top < boxes[1].bottom && boxes[1].top < boxes[0].bottom };
  });
  assert.ok(plain.heights.every((v) => v > 14 && v < 26), `labels are readable on screen: ${plain.heights}`);
  assert.equal(plain.overlap, false);
  await page.getByRole("button", { name: "m", exact: true }).click();
  await expect(labels.first()).toHaveText(/\d+\.\d m$/);
  await page.getByRole("button", { name: "ft", exact: true }).click();
  await toggle.uncheck();
  await expect(labels).toHaveCount(0);
  await expect(page.locator(".ff-photo [data-contact]")).toHaveCount(2);
  await toggle.check();
  await expect(labels).toHaveCount(2);

  // The home team is white, the other side is colored, and nothing shows while playing
  const sides = () => page.locator(".ff-photo [data-contact]").evaluateAll((all) => all.map((g) => [g.dataset.team, [...g.querySelectorAll(":scope > circle")].at(-1).getAttribute("fill")].join(" ")));
  const teams = page.getByRole("group", { name: "Teams", exact: true });
  assert.deepEqual(await sides(), ["home #ffffff", "away #5aa2ff"]);
  await expect(teams).toContainText("Home 1");
  // A swap by hand carries to the frames inspected after it
  await button("Swap home and away").click();
  assert.deepEqual(await sides(), ["away #5aa2ff", "home #ffffff"]);

  // Stepping inspects the next frame · Coming back restores the earlier work
  await button("Next frame").click();
  await settled(3);
  await expect(page.locator(".ff-measurements")).toHaveCount(0);
  await expect(reviewed).toHaveCount(1);
  assert.deepEqual(await sides(), ["away #5aa2ff", "home #ffffff"]);
  const stepped = await video.evaluate((v) => v.currentTime);
  assert.ok(stepped > at && stepped - at < 0.21, "one step is one frame");
  await reviewed.click();
  await expect(status).toContainText("Alignment ready");
  await expect(page.locator(".ff-measurements")).toContainText("Approx 10.0 ft");
  assert.equal((await jobs()).length, 3, "returning to an inspected frame does not analyze it again");
  await expect(page.locator('.ff-moment[aria-current="true"]')).toHaveAttribute("data-reviewed", "true");

  // Comma and period step from the keyboard, and a typed second jumps there
  await button("Next frame").focus();
  await page.keyboard.press(".");
  await expect(status).toContainText("Fair match");
  assert.equal((await jobs()).length, 3, "the stepped frame is the one already inspected");
  await seconds.fill("2");
  await seconds.press("Enter");
  await settled(4);
  await expect(page.locator(".ff-panel h2").first()).toContainText("0:02.00");
  assert.equal((await jobs())[0].likely, null);
  assert.equal((await jobs())[3].likely, "fiba", "the clip's other frames settle close calls");

  // A court type picked by hand carries to later frames until it is cleared
  await page.getByLabel("Court type").selectOption("ncaa");
  await settled(5);
  assert.equal((await jobs())[4].court, "ncaa");
  await button("Previous frame").click();
  await settled(6);
  assert.equal((await jobs())[5].court, "ncaa");
  await expect(page.locator(".ff-panel h2").nth(1)).toContainText("College · 50 × 47 ft");
  await page.getByLabel("Court type").selectOption("auto");
  await settled(7);
  assert.equal((await jobs())[6].court, null);

  // Labels belong to frozen frames only · Typing over the time while the video
  // still plays replaces it instead of adding to it
  await button("Play video").click();
  await expect(labels).toHaveCount(0);
  await expect(teams).toHaveCount(0);
  await seconds.fill("2");
  await seconds.press("Enter");
  await expect(labels).toHaveCount(2);
  assert.equal(await video.evaluate((v) => v.currentTime), 2);
  assert.equal((await jobs()).length, 7);

  // A move made while a frame is still being captured is not lost, and the
  // frame left behind is not searched
  await page.evaluate(() => { window.encoding = 700; });
  await seconds.fill("1");
  await seconds.press("Enter");
  await expect(button("Play video")).toBeDisabled();
  await page.getByLabel("Video moment", { exact: true }).evaluate((input) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "1.5");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settled(8);
  assert.equal(await video.evaluate((v) => v.currentTime), 1.5);
  await expect(page.locator(".ff-panel h2").first()).toContainText("0:01.50");
  await page.evaluate(() => { window.encoding = 0; });

  // Playing again cancels an analysis that is still running
  await page.evaluate(() => { window.delay = 60000; window.stopped = 0; });
  await seconds.fill("1");
  await seconds.press("Enter");
  await expect(page.locator(".ff-progress")).toBeVisible();
  await button("Play video").click();
  await expect(page.locator(".ff-progress")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.stopped)).toBe(1);
  await page.evaluate(() => { window.delay = 0; });

  // With automatic inspection off, pausing waits for the button
  await page.getByLabel("Auto-inspect").uncheck();
  await button("Pause and inspect").click();
  const before = (await jobs()).length;
  await page.waitForTimeout(700);
  assert.equal((await jobs()).length, before);
  await expect(status).toContainText("Choose Inspect this frame");
  await expect(still).toHaveCount(0);
  await button("Inspect this frame").click();
  await settled(before + 1);
  // A dot still brings its frame back, corrections included, without a search
  const held = await seconds.inputValue();
  await reviewed.first().click();
  await expect(still).toHaveCount(1);
  await expect(page.locator(".ff-measurements")).toContainText("Approx 10.0 ft");
  assert.equal((await jobs()).length, before + 1);
  await seconds.fill(held);
  await seconds.press("Enter");
  await expect(status).toContainText("Choose Inspect this frame");
  await button("Inspect this frame").click();
  await expect(still).toHaveCount(1);
  await page.getByLabel("Auto-inspect").check();

  // Saving stores this frame as a still that remembers its moment
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(button("Saved")).toBeVisible();
  const saved = await page.evaluate(async () => {
    const db = await new Promise((resolve) => { const r = indexedDB.open("arc-freeze-floor-v1", 1); r.onsuccess = () => resolve(r.result); });
    const all = await new Promise((resolve) => { const r = db.transaction("projects").objectStore("projects").getAll(); r.onsuccess = () => resolve(r.result); });
    db.close();
    return all.map((s) => s.project);
  });
  assert.equal(saved.length, 1);
  assert.ok(saved[0].videoFrame.seconds > 0);
  assert.equal(saved[0].court, "fiba");
  assert.deepEqual(saved[0].teamColors, { home: "blue", away: "white" });
  assert.deepEqual(saved[0].contacts.map((c) => c.team), ["away", "home"]);
  assert.equal(saved[0].attribution.creator, VIDEO_SAMPLES[0].attribution.creator);

  // Searching a saved frame again keeps its place in the library
  const count = (await jobs()).length;
  await page.evaluate(() => { window.shift = 0.01; });
  await button("Find court & players").click();
  await settled(count + 1);
  await expect(page.getByText("Unsaved project", { exact: true })).toBeVisible();
  await button("Save project").click();
  await expect(button("Saved")).toBeVisible();
  await expect(page.locator(".ff-error")).toHaveCount(0);

  // Corrections on another frame are never dropped without asking
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); void d.dismiss(); });
  await button("Close video").click();
  assert.match(asked, /1 other inspected frame has unsaved corrections/);
  await expect(video).toBeVisible();
  await button("Choose photo").click();
  await page.locator("#ff-chooser .ff-samples").getByRole("button", { name: /Knicks at the Garden/ }).click();
  const dialog = page.getByRole("dialog", { name: "Keep your corrections?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(video).toHaveCount(0);
  await expect(page.getByText("Sample unchanged", { exact: true })).toBeVisible();
  await button("Choose photo").click();
  await expect(page.locator(".ff-library>div")).toHaveCount(2);
  await button("Close photo library").click().catch(() => page.keyboard.press("Escape"));

  // Small screens and the light theme
  await page.getByRole("button", { name: "Light", exact: true }).click();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByLabel("Upload basketball video", { exact: true }).setInputFiles(
    new URL(`../frontend/public/freeze-floor/videos/${VIDEO_SAMPLES[1].file}`, import.meta.url).pathname);
  await expect(status).toContainText("Fair match");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: "/tmp/freeze-floor-video-mobile.png", fullPage: true });
  // Untouched automatic frames close without any question
  await button("Close video").click();
  await expect(video).toHaveCount(0);
  // Leaving the workspace pauses the video
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.getByLabel("Upload basketball video", { exact: true }).setInputFiles(
    new URL(`../frontend/public/freeze-floor/videos/${VIDEO_SAMPLES[2].file}`, import.meta.url).pathname);
  await expect(status).toContainText("Fair match");
  await fits();
  await button("Play video").click();
  await expect(status).toContainText("Playing");
  await page.evaluate(() => { location.hash = "#home"; });
  await expect.poll(() => video.evaluate((v) => v.paused)).toBe(true);
  assert.deepEqual(errors, []);
  assert.deepEqual(uploads, []);
  console.log("Freeze Floor video inspection passed: play and pause in the stage, matching still, per-frame court and players, team colors and swaps that carry across frames, measuring, stepping, returning to earlier moments, court choice, cancellation, manual inspection, saving, unsaved protection, mobile, and leaving the workspace");
} finally { await browser.close(); }
