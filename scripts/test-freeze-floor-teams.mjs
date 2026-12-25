import assert from "node:assert/strict";
import { mergeContactProposals } from "../frontend/src/features/freezeFloor/contactProposals.ts";
import { hasProjectChanges } from "../frontend/src/features/freezeFloor/projectChanges.ts";
import { findPeople } from "../frontend/src/features/freezeFloor/people.ts";
import { byTeam, joinColors, sidesAgainst, swapSides, teamSummary } from "../frontend/src/features/freezeFloor/teamList.ts";
import { awayPaint, colorName, HOME_PAINT, isTeamColor, readUniforms, sortTeams, swapTeam, teamPaint, toLab } from "../frontend/src/features/freezeFloor/teams.ts";
import { newProject, validateProject, validResponse } from "../frontend/src/features/freezeFloor/types.ts";

const WOOD = [196, 150, 98], SKIN = [140, 92, 66], WHITE = [236, 236, 232], BLUE = [28, 52, 140], RED = [176, 24, 36],
  YELLOW = [240, 190, 30], BLACK = [22, 22, 24], NAVY = [18, 20, 34], GREEN = [16, 110, 60], GRAY = [128, 130, 132];
const COURT = { width: 640, height: 640 };
// People painted on a wooden floor · Shirt, shorts, and lower legs in known colors
function picture(people, { light = 1 } = {}) {
  const { width, height } = COURT, data = new Uint8ClampedArray(width * height * 4);
  const fill = ([r, g, b], x0, y0, x1, y1) => {
    for (let y = Math.max(0, Math.round(y0)); y < Math.min(height, y1); y++)
      for (let x = Math.max(0, Math.round(x0)); x < Math.min(width, x1); x++) {
        // A little grain, so no garment is one flat color
        const i = (y * width + x) * 4, grain = ((x * 7 + y * 13) % 5) - 2;
        data.set([r * light + grain, g * light + grain, b * light + grain, 255], i);
      }
  };
  fill(WOOD, 0, 0, width, height);
  for (const p of people) {
    const { x, y, shirt, shorts = shirt, shins = SKIN } = p;
    fill(SKIN, x - 8, y - 90, x + 8, y - 62);
    fill(shirt, x - 16, y - 62, x + 16, y);
    fill(shorts, x - 15, y, x + 15, y + 32);
    for (const s of [-1, 1]) fill(shins, x + s * 9 - 5, y + 32, x + s * 9 + 5, y + 90);
  }
  return { data, width, height, channels: 4 };
}
const spot = (x, y) => ({ x: x / COURT.width, y: y / COURT.height });
const bodies = (people) => people.map(({ x, y }) => ({
  shirt: [spot(x - 14, y - 60), spot(x + 14, y - 60), spot(x + 11, y), spot(x - 11, y)],
  shorts: [spot(x - 11, y), spot(x + 11, y), spot(x + 9, y + 44), spot(x - 9, y + 44)],
  shins: [spot(x - 9, y + 44), spot(x + 9, y + 44), spot(x + 9, y + 88), spot(x - 9, y + 88)],
}));
const line = (list) => list.map((p, i) => ({ x: 45 + (i % 8) * 76, y: 120 + Math.floor(i / 8) * 205, ...p }));
const sort = (list, options) => {
  const people = line(list);
  return sortTeams(readUniforms(picture(people, options), bodies(people)));
};
const times = (n, p) => Array.from({ length: n }, () => p);
const five = (shirt, shorts = shirt) => times(5, { shirt, shorts });

// White is home and the other side keeps its own color, whichever comes first
for (const [color, name] of [[BLUE, "blue"], [RED, "red"], [GREEN, "green"], [BLACK, "black"], [YELLOW, "yellow"]]) {
  for (const light of [1, 0.6]) {
    const result = sort([...five(color), ...five(WHITE)], { light });
    assert.deepEqual(result.teams, [...times(5, "away"), ...times(5, "home")], `${name} against white at light ${light}`);
    assert.equal(result.colors.home, "white");
    if (light === 1) assert.equal(result.colors.away, name);
  }
}
// One player is enough for a side, and a lone white team has no opponent
assert.deepEqual(sort([{ shirt: WHITE }, ...times(3, { shirt: BLUE })]).teams, ["home", "away", "away", "away"]);
assert.deepEqual(sort(five(WHITE)), { teams: times(5, "home"), colors: { home: "white" } });
// Nobody in white · The lighter team is home, whatever order they stand in
assert.deepEqual(sort([...five(BLUE), ...five(YELLOW)]), { teams: [...times(5, "away"), ...times(5, "home")], colors: { home: "yellow", away: "blue" } });
assert.deepEqual(sort([...five(YELLOW), ...five(BLUE)]).teams, [...times(5, "home"), ...times(5, "away")]);
// One colored team alone is not split in two
assert.deepEqual(new Set(sort(five(RED)).teams), new Set(["away"]));
// A referee, a coach, and someone in an odd color belong to neither side
{
  const { teams } = sort([
    ...times(4, { shirt: WHITE }), ...times(4, { shirt: BLUE }),
    { shirt: GRAY, shorts: BLACK, shins: BLACK }, { shirt: NAVY, shorts: BLACK, shins: BLACK }, { shirt: [240, 120, 30] },
  ]);
  assert.deepEqual(teams, [...times(4, "home"), ...times(4, "away"), ...times(3, "other")]);
}
// Too few people, or a crowd dressed every which way, are left unsorted
assert.equal(sort([]), null);
assert.equal(sort([{ shirt: WHITE }]), null);
{
  const [player] = line([{ shirt: WHITE }]), [uniform] = readUniforms(picture([player]), bodies([player]));
  assert.ok(sortTeams(times(24, uniform)));
  assert.equal(sortTeams(times(25, uniform)), null);
}
{
  const wardrobe = [WHITE, RED, GREEN, YELLOW, BLACK, BLUE, GRAY, [220, 120, 180], [90, 40, 120], [240, 120, 30]];
  assert.equal(sort(Array.from({ length: 20 }, (_, i) => ({ shirt: wardrobe[i % 10], shorts: wardrobe[(i * 3 + 1) % 10] }))), null);
}
// A body outside the picture cannot be read and stays without a team
{
  const people = line([...times(2, { shirt: WHITE }), ...times(2, { shirt: BLUE })]), away = { x: 4000, y: 4000 };
  assert.deepEqual(sortTeams(readUniforms(picture(people), bodies([...people, away]))).teams, ["home", "home", "away", "away", undefined]);
}

// Color names and drawing colors · Only the home team is ever white
for (const [color, name] of [[WHITE, "white"], [GRAY, "gray"], [BLACK, "black"], [RED, "red"], [YELLOW, "yellow"], [GREEN, "green"], [BLUE, "blue"], [[90, 40, 150], "purple"], [[240, 130, 30], "orange"], [[0, 130, 140], "teal"]])
  assert.equal(colorName(toLab(...color)), name);
for (const away of ["white", "gray", "black", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", undefined]) {
  assert.ok(away === undefined || isTeamColor(away));
  const { l, a, b } = toLab(...awayPaint({ away }).match(/\w\w/g).map((v) => parseInt(v, 16)));
  assert.ok(Math.hypot(a, b) > 25, `the ${away} team is drawn in a color, not white`);
  assert.ok(l > 55, `the ${away} team shows on the dark court`);
}
assert.equal(teamPaint("home", { home: "yellow" }), HOME_PAINT);
assert.equal(HOME_PAINT, "#ffffff");
assert.equal(teamPaint("other"), null);
assert.equal(teamPaint(undefined), null);
assert.deepEqual(["home", "away", "other", undefined].map(swapTeam), ["away", "home", "other", undefined]);

// Through the person reader · Numbers run home, then away, then neither side
{
  const people = line([{ shirt: BLUE }, { shirt: GRAY, shorts: BLACK, shins: BLACK }, { shirt: WHITE }, { shirt: BLUE }, { shirt: WHITE }]);
  const rows = { values: new Float32Array(56 * people.length), n: people.length };
  people.forEach(({ x, y }, row) => {
    const set = (channel, value) => { rows.values[channel * people.length + row] = value; };
    [x, y, 44, 190, 0.9 - row * 0.01].forEach((v, c) => set(c, v));
    for (const [j, dx, dy] of [[5, -14, -60], [6, 14, -60], [11, -11, 0], [12, 11, 0], [13, -9, 44], [14, 9, 44], [15, -9, 88], [16, 9, 88]])
      [x + dx, y + dy, 0.9].forEach((v, k) => set(5 + j * 3 + k, v));
  });
  const { contacts, teamColors } = await findPeople(picture(people), async () => rows, { closer: false });
  assert.deepEqual(contacts.map((c) => c.team), ["home", "home", "away", "away", "other"]);
  assert.deepEqual(contacts.map((c) => c.label), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(contacts.map((c) => Math.round(c.image.x * 640)), [people[2].x, people[4].x, people[0].x, people[3].x, people[1].x]);
  assert.deepEqual(teamColors, { home: "white", away: "blue" });
  // With no joints the box still finds the uniform
  for (let j = 5; j < 15; j++) for (let row = 0; row < people.length; row++) rows.values[(7 + j * 3) * people.length + row] = 0;
  assert.deepEqual((await findPeople(picture(people), async () => rows, { closer: false })).contacts.slice(0, 4).map((c) => c.team), ["home", "home", "away", "away"]);
}

// Grouping, wording, and swapping
const person = (label, team, x = Number(label) / 10) => ({
  id: `p${label}`, label, image: { x, y: 0.5 }, box: [x - 0.02, 0.3, x + 0.02, 0.51], status: "uncertain", ...(team ? { team } : {}),
});
const squad = [person("1", "away"), person("2"), person("3", "home"), person("4", "other"), person("5", "away")];
assert.deepEqual(byTeam(squad).map(([team, group]) => [team, group.map((c) => c.label).join()]), [["home", "3"], ["away", "1,5"], ["other", "4"], [undefined, "2"]]);
assert.equal(teamSummary({ contacts: squad, teamColors: { home: "white", away: "red" } }), "1 home and 2 away · 1 on neither team");
assert.match(teamSummary({ contacts: squad, teamColors: { home: "yellow", away: "red" } }), /the lighter yellow team is shown as home/);
assert.match(teamSummary({ contacts: [person("1"), person("2")] }), /Teams not told apart/);
assert.equal(teamSummary({ contacts: [person("1")] }), "");
{
  const swapped = swapSides({ contacts: squad, teamColors: { home: "white", away: "red" } });
  assert.deepEqual(swapped.contacts.map((c) => c.team), ["home", undefined, "away", "other", "home"]);
  assert.deepEqual(swapped.teamColors, { home: "red", away: "white" });
  assert.deepEqual(swapSides(swapped), { contacts: squad, teamColors: { home: "white", away: "red" } });
  assert.equal("teamColors" in swapSides({ contacts: squad }), false);
}
// A later frame of the same clip keeps each uniform on its earlier side
assert.equal(sidesAgainst({ home: "white", away: "blue" }, { home: "blue", away: "white" }), "swapped");
assert.equal(sidesAgainst({ home: "white", away: "black" }, { home: "blue", away: "white" }), "swapped");
assert.equal(sidesAgainst({ home: "red", away: "yellow" }, { home: "yellow", away: "red" }), "swapped");
assert.equal(sidesAgainst({ home: "white", away: "blue" }, { home: "white", away: "blue" }), "same");
assert.equal(sidesAgainst({ home: "yellow", away: "blue" }, { home: "orange", away: "purple" }), undefined);
assert.equal(sidesAgainst({ home: "white", away: "blue" }, null), undefined);
assert.equal(sidesAgainst(undefined, { home: "white" }), undefined);
// A side first seen in a later search brings its color, and known colors stay
assert.deepEqual(joinColors({ home: "white" }, { home: "white", away: "red" }), { home: "white", away: "red" });
assert.deepEqual(joinColors({ home: "white", away: "red" }, { home: "white", away: "orange" }), { home: "white", away: "red" });
assert.deepEqual(joinColors(undefined, { home: "white", away: "red" }), { home: "white", away: "red" });
assert.equal(JSON.stringify(joinColors({ home: "white" }, { home: "white" })), JSON.stringify({ home: "white" }), "an unchanged search is no edit");

// Looking again keeps teams picked by hand and follows a swap
const again = (c, team) => ({ ...c, id: `again-${c.id}`, team });
{
  const image = { width: 1600, height: 900 }, before = [person("1", "home"), person("2", "home"), person("3", "away")];
  const corrected = before.map((c, i) => (i === 1 ? { ...c, team: "other" } : c));
  const merged = mergeContactProposals(corrected, before.map((c) => again(c, c.team)), image);
  assert.deepEqual(merged.contacts.map((c) => c.team), ["home", "other", "away"]);
  assert.equal(merged.swapped, false);
  const flipped = swapSides({ contacts: before }).contacts;
  const added = mergeContactProposals(flipped, [...before.map((c) => again(c, c.team)), person("7", "home"), person("8", "other")], image);
  assert.equal(added.swapped, true);
  assert.deepEqual(added.contacts.map((c) => c.team), ["away", "away", "home", "away", "other"]);
  // One corrected player is no swap once the colors confirm the sides
  const lone = [{ ...person("1", "home"), team: "away" }], found = [again(person("1"), "home"), person("5", "home")];
  assert.deepEqual(mergeContactProposals(lone, found, image, true).contacts.map((c) => c.team), ["away", "home"]);
  // Contacts from before teams existed gain one without losing anything else
  const old = { ...person("1"), status: "grounded" };
  assert.deepEqual(mergeContactProposals([old], [again(old, "away")], image).contacts, [{ ...old, team: "away" }]);
}

// Saved projects and worker answers may only hold real teams and colors
const project = { ...newProject(1600, 900, "Teams"), contacts: squad, teamColors: { home: "white", away: "red" } };
assert.ok(validateProject(project));
assert.ok(validateProject({ ...project, teamColors: undefined, contacts: [person("1")] }), "older projects have no teams");
assert.ok(validateProject({ ...project, teamColors: { home: "white" } }));
for (const team of ["visitors", "", null, 1])
  assert.equal(validateProject({ ...project, contacts: [{ ...person("1"), team }] }), false);
for (const teamColors of [null, "white", { home: "url(x)" }, { away: 3 }])
  assert.equal(validateProject({ ...project, teamColors }), false);
assert.equal(hasProjectChanges({ ...project, ...swapSides(project) }, project), true, "a swap is a change worth saving");
{
  const reply = { type: "result", imageId: "i", jobId: "j", revision: 0, anchors: [], contacts: squad, provider: "wasm", warnings: [], teamColors: { home: "white", away: "red" } };
  assert.ok(validResponse(reply));
  assert.equal(validResponse({ ...reply, teamColors: { away: "plaid" } }), false);
  assert.equal(validResponse({ ...reply, contacts: [{ ...person("1"), team: "guests" }] }), false);
}
console.log("Freeze Floor teams passed: white as home in bright and dim light, colored pairs, referees and staff, crowds, unreadable bodies, drawing colors, numbering by team, swaps, clip frames, repeated looks, and stored data");
