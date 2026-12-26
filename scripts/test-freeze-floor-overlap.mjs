// Players who overlap · Hidden feet, doubles, closer looks, and merging
import assert from "node:assert/strict";
import { mergeContactProposals } from "../frontend/src/features/freezeFloor/contactProposals.ts";
import { findPeople, hiddenFoot, letterbox, packWindows } from "../frontend/src/features/freezeFloor/people.ts";
import { sortTeams, readUniforms } from "../frontend/src/features/freezeFloor/teams.ts";

const WIDTH = 640, HEIGHT = 640, WOOD = [196, 150, 98], SKIN = [140, 92, 66], WHITE = [236, 236, 232], BLUE = [28, 52, 140], GRAY = [128, 130, 132], GREEN = [16, 110, 60];
const near = (a, b, t, what) => assert.ok(Math.abs(a - b) <= t, `${what ?? ""} ${a} is not within ${t} of ${b}`);
// People drawn farthest first, so nearer ones cover them · x and y mark the hips
function picture(people) {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const fill = (color, x0, y0, x1, y1) => {
    for (let y = Math.max(0, Math.round(y0)); y < Math.min(HEIGHT, y1); y++)
      for (let x = Math.max(0, Math.round(x0)); x < Math.min(WIDTH, x1); x++)
        data.set([...color, 255], (y * WIDTH + x) * 4);
  };
  fill(WOOD, 0, 0, WIDTH, HEIGHT);
  for (const { x, y, shirt, tall = 1 } of [...people].sort((a, b) => a.y - b.y)) {
    fill(SKIN, x - 8 * tall, y - 90 * tall, x + 8 * tall, y - 62 * tall);
    fill(shirt, x - 16 * tall, y - 62 * tall, x + 16 * tall, y + 32 * tall);
    for (const s of [-1, 1]) fill(SKIN, x + (s * 9 - 5) * tall, y + 32 * tall, x + (s * 9 + 5) * tall, y + 90 * tall);
  }
  return { data, width: WIDTH, height: HEIGHT, channels: 4 };
}
const JOINTS = [[5, -14, -60], [6, 14, -60], [11, -11, 0], [12, 11, 0], [13, -9, 44], [14, 9, 44], [15, -9, 88], [16, 9, 88]];
// What the person model reports for one look · `feet: false` hides knees and
// ankles, `body: false` hides everything above them, `zoom` keeps someone
// unseen until a look is at least that much closer, and `near` is how they look then
function detect(people, window = { left: 0, top: 0, width: WIDTH, height: HEIGHT }) {
  const f = letterbox(window), s = f.width / window.width,
    shown = people.filter((p) => s >= (p.zoom ?? 0) && p.x > window.left && p.x < window.left + window.width && p.y > window.top && p.y < window.top + window.height)
      .map((p) => (s > 1.2 ? { ...p, ...p.near } : p)),
    n = Math.max(1, shown.length), values = new Float32Array(56 * n);
  shown.forEach(({ x, y, tall = 1, feet = true, body = true, score = 0.9, ankleDrop = 0, box = [-22, -92, 22, feet ? 94 : 30] }, row) => {
    const set = (channel, value) => { values[channel * n + row] = value; },
      u = (v) => f.left + (v - window.left) * s, v = (v) => f.top + (v - window.top) * s,
      [l, t, r, b] = box.map((d) => d * tall);
    [u(x + (l + r) / 2), v(y + (t + b) / 2), (r - l) * s, (b - t) * s, score].forEach((value, c) => set(c, value));
    for (const [j, dx, dy] of JOINTS) {
      const lower = j > 12, sure = lower ? feet : body;
      [u(x + dx * tall), v(y + (dy + (j > 14 ? ankleDrop : 0)) * tall), sure ? 0.9 : 0.1].forEach((value, k) => set(5 + j * 3 + k, value));
    }
  });
  return { values, n };
}
// The player network's answer, read from the shirt in each cut-out
const looks = (change = {}) => async (input) => {
  const out = new Float32Array(input.count * 17), size = input.width * input.height, colors = [WHITE, BLUE, GRAY, GREEN];
  for (let i = 0; i < input.count; i++) {
    const at = (c) => input.data[(i * 3 + c) * size + Math.round(input.height * 0.36) * input.width + input.width / 2] * 255,
      apart = colors.map((c) => Math.hypot(at(0) - c[0], at(1) - c[1], at(2) - c[2])), k = apart.indexOf(Math.min(...apart));
    out[i * 17] = change[k] ?? (k === 2 ? -3 : 4);
    out[i * 17 + 1 + k] = 2;
  }
  return out;
};
const find = (people, options) => findPeople(picture(people), async () => detect(people), { closer: false, look: looks(), ...options });
const at = (contact) => [Math.round(contact.image.x * WIDTH), Math.round(contact.image.y * HEIGHT)];

// Where hidden feet stand comes from the shoulders, hips, and any visible knees
{
  const photo = { width: 1000, height: 500 }, torso = [[90, 100], [110, 100], [108, 160], [92, 160]].map(([x, y]) => ({ x: x / 1000, y: y / 500 })),
    foot = hiddenFoot(torso, [null, null], photo);
  near(foot.x, 0.1, 1e-9);
  near(foot.y * 500, 160 + 60 * 1.2 + 60 * 0.65 * 0.55, 1e-6, "legs follow the torso");
  assert.ok(hiddenFoot(torso, [{ x: 0.12, y: 0.36 }, null], photo).y < foot.y, "a bent knee brings the feet up");
  assert.ok(hiddenFoot(torso, [{ x: 0.12, y: 0.36 }, null], photo).x > 0.1, "the feet follow the knees sideways");
  assert.equal(hiddenFoot(torso.map((p) => ({ x: p.x, y: p.y + 0.6 })), [null, null], photo), null, "feet below the photo are not guessed");
  assert.equal(hiddenFoot([torso[3], torso[2], torso[1], torso[0]], [null, null], photo), null, "an upside-down body is no guide");
}

// A player behind another one is found, placed, and put on the right team
const front = { x: 300, y: 330, shirt: WHITE }, back = { x: 312, y: 260, shirt: BLUE, feet: false }, far = { x: 520, y: 300, shirt: BLUE };
{
  const { contacts, warnings } = await find([front, back, far]);
  assert.deepEqual(contacts.map((c) => [c.label, c.team, c.status]), [["1", "home", "uncertain"], ["2", "away", "uncertain"], ["3", "away", "hidden"]]);
  const hidden = contacts[2];
  near(at(hidden)[0], 312, 2);
  near(at(hidden)[1], 260 + 94, 6, "the spot sits where the feet would be");
  assert.ok(hidden.box[3] >= hidden.image.y && hidden.box[0] <= hidden.image.x && hidden.box[2] >= hidden.image.x);
  assert.equal(hidden.proposalAnkles, undefined, "ankles nobody saw are not reported");
  assert.match(warnings.join(" "), /Hidden feet · Player 3 stands behind someone · That spot is an estimate from the body/);
}
// Without a player of about that size in the way, hidden feet stay unplaced
for (const [why, people, options] of [
  ["nobody stands in front", [{ ...front, x: 120 }, back, far]],
  ["someone in other clothes stands in front", [{ ...front, shirt: GRAY }, back, far, { ...front, x: 120 }]],
  ["someone far closer to the camera stands in front", [{ ...front, y: 440, tall: 1.9 }, back, far]],
  ["the body behind is not clearly a player", [front, back, far], { look: looks({ 1: 1 }) }],
  ["the body behind is no body", [front, { ...back, body: false }, far]],
  ["nothing can tell who is a player", [front, back, far], { look: undefined }],
  ["the spot is off the court", [front, back, far], { onCourt: (p) => p.y > 0.57 }],
])
  assert.equal((await find(people, options)).contacts.filter((c) => c.status === "hidden").length, 0, why);
// Feet drawn on the back of the person in front move down to where they belong
{
  const { contacts } = await find([front, { ...back, feet: true, ankleDrop: -46, box: [-22, -92, 22, 48] }, far]),
    moved = contacts.find((c) => c.team === "away" && Math.abs(at(c)[0] - 312) < 5);
  assert.equal(moved.status, "hidden");
  near(at(moved)[1], 260 + 94, 6);
  // Short legs in the open are a crouch, not a mistake
  const open = (await find([{ ...front, x: 120 }, { ...back, feet: true, ankleDrop: -46, box: [-22, -92, 22, 48] }, far])).contacts;
  assert.ok(open.every((c) => c.status === "uncertain"));
}

// One body drawn twice is one player, and two bodies close together are two
{
  const people = [front, { ...front, x: 304, box: [-40, -60, 14, 160], score: 0.7 }, far];
  assert.equal((await find(people)).contacts.length, 2, "one body in two different boxes");
  assert.equal((await find([front, { ...front, x: 336, shirt: BLUE }, far])).contacts.length, 3, "shoulder to shoulder");
}
// A leg alone is nobody, unless the photo cuts off the rest of the body
{
  const leg = { x: 312, y: 330, shirt: WHITE, body: false, score: 0.6, box: [-10, 20, 10, 94] };
  assert.equal((await find([front, leg, far])).contacts.length, 2);
  const low = { ...front, y: 548 }, cut = { ...leg, y: 548 };
  assert.equal((await find([low, cut, far])).contacts.length, 3);
}

// Closer looks go where players overlap, busiest first
{
  const box = (x, y, h = 0.2) => ({ box: [x - h / 8, y - h / 2, x + h / 8, y + h / 2] }), photo = { width: 1600, height: 900 };
  assert.deepEqual(packWindows([box(0.2, 0.5), box(0.6, 0.5)], photo), [], "players apart need no second look");
  const pair = [box(0.8, 0.5), box(0.82, 0.52)], trio = [box(0.2, 0.5), box(0.22, 0.52), box(0.24, 0.5)], windows = packWindows([...pair, ...trio, box(0.5, 0.5)], photo);
  assert.equal(windows.length, 2);
  assert.ok(windows[0].left < 0.2 * 1600 && windows[0].left + windows[0].width > 0.24 * 1600, "the larger group comes first");
  for (const w of windows) {
    near((0.2 * 900 * 640) / w.width, 240, 1e-6, "players are 240 model pixels tall");
    assert.ok(w.left >= 0 && w.top >= 0 && w.left + w.width <= 1600 && w.top + w.height <= 900);
  }
  const crowd = Array.from({ length: 12 }, (_, i) => [box(0.04 + (i % 6) * 0.18, i < 6 ? 0.2 : 0.8, 0.12), box(0.05 + (i % 6) * 0.18, i < 6 ? 0.21 : 0.81, 0.12)]).flat();
  assert.equal(packWindows(crowd, photo).length, 5, "never more than five");
}
// Someone only a closer look can tell apart joins without moving anyone else
{
  const team = [{ x: 300, y: 300, shirt: WHITE, tall: 0.6 }, { x: 318, y: 292, shirt: BLUE, tall: 0.6, near: { x: 322, score: 0.97 } }, { x: 500, y: 300, shirt: BLUE, tall: 0.6 }, { x: 120, y: 300, shirt: WHITE, tall: 0.6 }];
  // Each look is recognized by how its pixels compare with the ones asked for
  const watch = async (people) => {
    const pixels = picture(people), windows = [], base = await findPeople(pixels, async () => detect(people), { closer: false, look: looks() });
    let first = true;
    const packs = packWindows(base.contacts, pixels);
    const result = await findPeople(pixels, async () => {
      if (first) { first = false; return detect(people); }
      windows.push(packs[windows.length]);
      return detect(people, packs[windows.length - 1]);
    }, { look: looks(), playerHeight: 400 });
    return { base, result, windows, packs };
  };
  const late = { x: 334, y: 304, shirt: WHITE, tall: 0.6, zoom: 1.5 }, { base, result, windows, packs } = await watch([...team, late]);
  assert.equal(base.contacts.length, 4);
  assert.ok(packs.length === 1 && windows.length === 1);
  assert.equal(result.contacts.length, 5);
  const spots = result.contacts.map((c) => at(c).join());
  assert.ok(base.contacts.every((c) => spots.includes(at(c).join())), "everyone already found stays put");
  assert.equal(result.contacts.find((c) => Math.abs(at(c)[0] - 334) < 3).team, "home");
  // The bench and the crowd behind a pack stay out
  assert.equal((await watch([...team, { ...late, shirt: GRAY }])).result.contacts.length, 4, "someone in other clothes");
  assert.equal((await watch([...team, { ...late, x: 250, y: 260 }])).result.contacts.length, 4, "someone apart from the pack");
}
// Someone partly covered joins a side without deciding what it wears
{
  const TEAL = [0, 130, 140], sort = (list) => {
    const people = list.map((p, i) => ({ x: 50 + i * 80, y: 300, ...p })), spot = (x, y) => ({ x: x / WIDTH, y: y / HEIGHT }),
      uniforms = readUniforms(picture(people), people.map(({ x, y }) => ({
        shirt: [spot(x - 14, y - 60), spot(x + 14, y - 60), spot(x + 11, y), spot(x - 11, y)],
        shorts: [spot(x - 11, y), spot(x + 11, y), spot(x + 9, y + 30), spot(x - 9, y + 30)],
      })));
    return sortTeams(uniforms, people.map(({ kit, follows }) => ({ player: 0.95, floor: 1, kit: Array.from({ length: 16 }, (_, i) => (i === kit ? 2 : 0)), follows })));
  }, two = (shirt, kit) => [{ shirt, kit }, { shirt, kit }], late = (shirt, kit) => ({ shirt, kit, follows: true });
  // Strangers found late never replace a team
  const strangers = sort([...two(WHITE, 0), ...two(BLUE, 1), ...Array(3).fill(late(GREEN, 2))]);
  assert.deepEqual(strangers.teams, ["home", "home", "away", "away", "other", "other", "other"]);
  assert.deepEqual(strangers.colors, { home: "white", away: "blue" });
  // Teammates whose shirts are misread keep their side and leave its color alone
  const misread = sort([...two(WHITE, 0), ...two(TEAL, 1), ...Array(3).fill(late(BLUE, 1))]);
  assert.deepEqual(misread.teams, ["home", "home", ...Array(5).fill("away")]);
  assert.deepEqual(misread.colors, { home: "white", away: "teal" });
  // They cannot turn the sides around either
  const paler = sort([...two(WHITE, 0), ...two(GRAY, 1), ...Array(3).fill(late(WHITE.map((v) => v - 6), 1))]);
  assert.deepEqual(paler.teams.slice(0, 4), ["home", "home", "away", "away"]);
  assert.equal(paler.colors.away, "gray");
  // With fewer than two others to go by, they still give their side a color
  assert.equal(sort([...two(WHITE, 0), late(BLUE, 1), late(BLUE, 1)]).colors.away, "blue");
  assert.equal(sort([...two(WHITE, 0), { shirt: TEAL, kit: 1 }, late(BLUE, 1), late(BLUE, 1)]).colors.away, "blue");
}

// Adding to earlier contacts keeps the hidden mark and every earlier choice
{
  const contact = (id, x, status) => ({ id, label: id, image: { x, y: 0.5 }, box: [x - 0.02, 0.3, x + 0.02, 0.51], status }),
    image = { width: 1600, height: 900 },
    merged = mergeContactProposals([contact("1", 0.2, "grounded")], [contact("a", 0.2, "hidden"), contact("b", 0.6, "hidden"), contact("c", 0.8, "uncertain"), contact("d", 0.9, "grounded")], image);
  assert.deepEqual(merged.contacts.map((c) => [c.label, c.status]), [["1", "grounded"], ["2", "hidden"], ["3", "uncertain"], ["4", "uncertain"]]);
}
console.log("Freeze Floor overlap passed: hidden feet, who may hide them, moved feet, doubles, stray legs, closer looks at packs, late finds, team colors, and merging");
