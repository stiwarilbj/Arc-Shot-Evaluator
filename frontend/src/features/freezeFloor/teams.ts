// Sorts players into two teams by the color of their uniforms
// White is the home team · The other side keeps its own color
import type { Pixels } from "./courtFit.ts";
import type { Point } from "./types.ts";

export type Lab = { l: number; a: number; b: number };
// Left top, right top, right bottom, left bottom of a garment, in photo fractions
export type Quad = [Point, Point, Point, Point];
export type Body = { shirt: Quad; shorts: Quad };

const linear = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
export function toLab(r: number, g: number, b: number): Lab {
  const R = linear[r],
    G = linear[g],
    B = linear[b],
    f = (t: number) =>
      t > 216 / 24389 ? Math.cbrt(t) : (t * 24389) / 3132 + 4 / 29,
    x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047),
    y = f(0.2126 * R + 0.7152 * G + 0.0722 * B),
    z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return { l: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
}
const chroma = (c: Lab) => Math.hypot(c.a, c.b);
const mean = (v: number[]) =>
  v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
// The same cloth changes more in brightness, from light to shade, than in hue
const apart = (p: Lab, q: Lab) =>
  Math.hypot((p.l - q.l) * 0.6, p.a - q.a, p.b - q.b);
const skin = (c: Lab) => {
  const hue = (Math.atan2(c.b, c.a) * 180) / Math.PI,
    strength = chroma(c);
  return (
    hue > 25 && hue < 80 && strength > 12 && strength < 48 && c.l > 15 && c.l < 78
  );
};

/** Colors on a grid inside a garment, from one share of its length to another */
function sample(pixels: Pixels, quad: Quad, from: number, to: number): Lab[] {
  const { width, height, channels, data } = pixels,
    at = (p: Point) => ({ x: p.x * width, y: p.y * height }),
    [tl, tr, br, bl] = quad.map(at),
    top = { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 },
    end = { x: (bl.x + br.x) / 2, y: (bl.y + br.y) / 2 },
    long = Math.hypot(end.x - top.x, end.y - top.y),
    colors: Lab[] = [];
  if (!(long >= 3)) return colors;
  const across = {
      x: (tr.x - tl.x + br.x - bl.x) / 2,
      y: (tr.y - tl.y + br.y - bl.y) / 2,
    },
    seen = Math.hypot(across.x, across.y),
    // Someone seen from the side still has a body about this wide
    half = Math.max(seen * 0.4, long * 0.16),
    unit =
      seen > long * 0.2
        ? { x: across.x / seen, y: across.y / seen }
        : { x: -(end.y - top.y) / long, y: (end.x - top.x) / long };
  for (let v = 0; v < 10; v++)
    for (let u = 0; u < 7; u++) {
      const down = from + (v / 9) * (to - from),
        side = (u / 3 - 1) * half,
        x = Math.round(top.x + (end.x - top.x) * down + unit.x * side - 0.5),
        y = Math.round(top.y + (end.y - top.y) * down + unit.y * side - 0.5);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * channels;
      colors.push(toLab(data[i], data[i + 1], data[i + 2]));
    }
  return colors;
}
/** The most typical color, leaving out bare skin when enough cloth remains */
function typical(colors: Lab[]): Lab | null {
  if (colors.length < 20) return null;
  const cloth = colors.filter((c) => !skin(c)),
    pool = cloth.length >= colors.length * 0.3 ? cloth : colors;
  let best = pool[0],
    least = Infinity;
  for (const c of pool) {
    let sum = 0;
    for (const o of pool) sum += Math.min(30, apart(c, o));
    if (sum < least) {
      least = sum;
      best = c;
    }
  }
  return average(pool.filter((c) => apart(c, best) < 14));
}
const average = (colors: Lab[]): Lab => ({
  l: mean(colors.map((c) => c.l)),
  a: mean(colors.map((c) => c.a)),
  b: mean(colors.map((c) => c.b)),
});

export type Uniform = {
  // How white the shirt and the shorts are, from 0 to 1
  white: [number, number];
  shirt: Lab | null;
  shorts: Lab | null;
};
export function readUniforms(pixels: Pixels, bodies: Body[]): Uniform[] {
  const cloth = bodies.map((b) => [
      sample(pixels, b.shirt, 0.08, 0.92),
      sample(pixels, b.shorts, 0.05, 0.6),
    ]),
    tint = (c: Lab) => Math.max(0, chroma(c) - 8),
    // Light differs between pictures, so white means close to the brightest cloth
    bright = cloth
      .flat(2)
      .map((c) => c.l - tint(c))
      .sort((a, b) => a - b),
    top = Math.max(40, bright[Math.floor(bright.length * 0.95)] ?? 0),
    whiteness = (colors: Lab[]) =>
      mean(
        colors.map((c) =>
          Math.max(
            0,
            Math.min(1, (c.l - 1.1 * tint(c) - top * 0.45) / (top * 0.3)),
          ),
        ),
      );
  return cloth.map(([shirt, shorts]) => ({
    white: [whiteness(shirt), whiteness(shorts)],
    shirt: typical(shirt),
    shorts: typical(shorts),
  }));
}

const COLORS = [
  "white",
  "gray",
  "black",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export type TeamColor = (typeof COLORS)[number];
export const isTeamColor = (v: unknown): v is TeamColor =>
  COLORS.includes(v as TeamColor);
export function colorName(c: Lab): TeamColor {
  const strength = chroma(c),
    hue = ((Math.atan2(c.b, c.a) * 180) / Math.PI + 360) % 360;
  if (strength < (c.l > 70 ? 20 : c.l > 40 ? 15 : 11))
    return c.l > 60 ? "white" : c.l > 30 ? "gray" : "black";
  if (hue < 45 || hue >= 345) return c.l > 62 && strength < 45 ? "pink" : "red";
  if (hue < 70) return "orange";
  if (hue < 108) return "yellow";
  if (hue < 172) return "green";
  if (hue < 225) return "teal";
  if (hue < 307) return "blue";
  return hue < 328 ? "purple" : "pink";
}

const TEAMS = ["home", "away", "other"] as const;
// "other" matches neither team, such as referees and coaches
export type Team = (typeof TEAMS)[number];
export const isTeam = (v: unknown): v is Team => TEAMS.includes(v as Team);
export type TeamColors = { home?: TeamColor; away?: TeamColor };
export const teamRank = (team?: Team) =>
  team ? TEAMS.indexOf(team) : TEAMS.length;
export const swapTeam = (team?: Team): Team | undefined =>
  team === "home" ? "away" : team === "away" ? "home" : team;
// The home team is always drawn white, so the other side never is
const AWAY_PAINT: Partial<Record<TeamColor, string>> = {
  red: "#ff6b6b",
  orange: "#ff9a3d",
  yellow: "#ffd94a",
  green: "#4fd08a",
  teal: "#35cfc3",
  purple: "#bb95ff",
  pink: "#ff8fc7",
};
export const HOME_PAINT = "#ffffff";
/** The other team's drawing color · Black, gray, and white uniforms turn blue */
export const awayPaint = (colors?: TeamColors) =>
  (colors?.away && AWAY_PAINT[colors.away]) || "#5aa2ff";
export const teamPaint = (team: Team | undefined, colors?: TeamColors) =>
  team === "home" ? HOME_PAINT : team === "away" ? awayPaint(colors) : null;

// Shirts and shorts count alike · Arms and numbers often hide a shirt
const CAP = 36;
// Shade weakens a strong color, so strong and very strong count as close
const soften = (c: Lab) => {
  const strength = chroma(c),
    k = strength > 0.01 ? (18 * Math.log(1 + strength / 18)) / strength : 1;
  return { l: c.l, a: c.a * k, b: c.b * k };
};
const unlike = (p: Uniform, q: Uniform) => {
  const part = (a: Lab | null, b: Lab | null) =>
      a && b ? Math.min(CAP, apart(soften(a), soften(b))) : null,
    parts = [part(p.shirt, q.shirt), part(p.shorts, q.shorts)].filter(
      (d) => d !== null,
    );
  return parts.length ? mean(parts) : CAP;
};
// The name most garments agree on · Arms, faces, and shade say little
function teamColor(uniforms: Uniform[]): TeamColor {
  const votes = new Map<TeamColor, number>();
  for (const u of uniforms)
    for (const c of [u.shirt, u.shorts])
      if (c) {
        const name = colorName(c),
          plain = name === "black" || name === "gray" || name === "white";
        votes.set(
          name,
          (votes.get(name) ?? 0) +
            (skin(c) ? 0.2 : plain ? 0.4 : Math.min(1.5, 0.6 + chroma(c) / 40)),
        );
      }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "gray";
}
const median = (v: number[]) =>
  [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

/** What the player network and the court say about someone */
export type Look = {
  player: number; // How much someone is dressed to play, from 0 to 1
  kit: number[]; // Teammates get similar numbers here and opponents do not
};
export type Standing = Look & {
  floor: number; // Court floor near the feet, 0 to 1
  // Partly covered or found late · Joins a side without deciding what it wears
  follows?: boolean;
};
const DRESSED = 0.5,
  // Without one clear player, a picture shows a crowd and not a game
  CERTAIN = 0.85,
  ON_FLOOR = 0.25,
  // Someone doubtful joins only a side they match closely
  MAYBE = 0.15,
  REACH = 42,
  CLOSE = 18,
  // A second side must explain the picture this much better than one alone
  SECOND = 20,
  SECOND_EACH = 2,
  // Shirts and shorts this white make a white team
  WHITE = 0.4;
type Person = { i: number; u: Uniform; white: number } & Standing;
// Colors and the network each miss some uniforms the other gets right
const clash = (p: Person, q: Person) =>
  unlike(p.u, q.u) +
  5 * Math.min(8, p.kit.reduce((s, v, i) => s + (v - q.kit[i]) ** 2, 0));
/** Splits people into home, away, and those who match neither team */
export function sortTeams(
  uniforms: Uniform[],
  people: Standing[],
): { teams: (Team | undefined)[]; colors: TeamColors } | null {
  const readable = uniforms.flatMap((u, i): Person[] =>
      u.shirt || u.shorts
        ? [{ ...people[i], i, u, white: (u.white[0] + u.white[1]) / 2 }]
        : [],
    ),
    dressed = readable.filter((p) => p.player >= DRESSED),
    standing = dressed.filter((p) => p.floor >= ON_FLOOR),
    leading = standing.filter((p) => !p.follows),
    // Players clearly on the court show what the teams wear
    clear =
      leading.length > 3 ? leading : standing.length > 1 ? standing : dressed;
  if (dressed.length < 2 || !dressed.some((p) => p.player >= CERTAIN))
    return null;
  // One player stands for each side · The picks leave everyone else closest
  const apartFrom = clear.map((p) =>
      clear.map((q) => Math.min(REACH, clash(p, q))),
    ),
    total = (d: number[]) => d.reduce((s, x) => s + x, 0);
  let picks: Person[] = [],
    least = Infinity;
  const consider = (cost: number, chosen: Person[]) => {
    if (cost < least) {
      least = cost;
      picks = chosen;
    }
  };
  clear.forEach((p, a) => {
    consider(total(apartFrom[a]), [p]);
    for (let b = a + 1; b < clear.length; b++)
      consider(
        total(apartFrom[a].map((d, i) => Math.min(d, apartFrom[b][i]))) +
          SECOND +
          SECOND_EACH * clear.length,
        [p, clear[b]],
      );
  });
  const sides = picks.map((p) => [p]);
  for (const p of readable) {
    if (picks.includes(p)) continue;
    const d = picks.map((pick) => clash(pick, p)),
      k = d.indexOf(Math.min(...d)),
      reach =
        p.player >= DRESSED
          ? REACH
          : p.player >= MAYBE && p.floor >= ON_FLOOR
            ? CLOSE
            : 0;
    if (d[k] < reach) sides[k].push(p);
  }
  // Followers speak for a side only when fewer than two others are on it
  const known = sides.map((side) => {
    const led = side.filter((p) => !p.follows);
    return led.length > 1 ? led : side;
  });
  // White is home · Without white, the lighter side is
  const white = (side: Person[]) => median(side.map((p) => p.white)),
    light = (side: Person[]) =>
      mean(
        side.flatMap(({ u }) => [u.shirt, u.shorts].flatMap((c) => (c ? [c.l] : []))),
      );
  if (sides.length === 1) {
    if (white(known[0]) <= WHITE && teamColor(known[0].map((p) => p.u)) !== "white") {
      sides.unshift([]);
      known.unshift([]);
    }
  } else {
    const [p, q] = known,
      whiter = white(p) - white(q);
    if (Math.abs(whiter) > 0.12 ? whiter < 0 : light(p) < light(q)) {
      sides.reverse();
      known.reverse();
    }
  }
  const teams = uniforms.map((): Team | undefined => undefined),
    colors: TeamColors = {};
  for (const p of readable) teams[p.i] = "other";
  sides.forEach((side, k) => {
    if (!side.length) return;
    const team = TEAMS[k];
    for (const p of side) teams[p.i] = team;
    colors[team as "home" | "away"] =
      k === 0 && white(known[k]) > WHITE
        ? "white"
        : teamColor(known[k].map((p) => p.u));
  });
  return { teams, colors };
}
