// Sorts players into two teams by the color of their uniforms
// White is the home team · The other side keeps its own color
import type { Pixels } from "./courtFit.ts";
import type { Point } from "./types.ts";

export type Lab = { l: number; a: number; b: number };
// Left top, right top, right bottom, left bottom of a garment, in photo fractions
export type Quad = [Point, Point, Point, Point];
export type Body = { shirt: Quad; shorts: Quad; shins: Quad };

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
  // How white the shirt, the shorts, and the lower legs are, from 0 to 1
  white: [number, number, number];
  shirt: Lab | null;
  shorts: Lab | null;
  shins: Lab | null;
};
export function readUniforms(pixels: Pixels, bodies: Body[]): Uniform[] {
  const cloth = bodies.map((b) => [
      sample(pixels, b.shirt, 0.08, 0.92),
      sample(pixels, b.shorts, 0.05, 0.6),
      ...[0, 1].map((leg) =>
        sample(
          pixels,
          [b.shins[leg], b.shins[leg], b.shins[3 - leg], b.shins[3 - leg]],
          0.15,
          0.85,
        ),
      ),
    ]),
    tint = (c: Lab) => Math.max(0, chroma(c) - 8),
    // Light differs between pictures, so white means close to the brightest cloth
    bright = cloth
      .flatMap(([shirt, shorts]) => [...shirt, ...shorts])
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
  return cloth.map(([shirt, shorts, left, right]) => ({
    white: [whiteness(shirt), whiteness(shorts), whiteness([...left, ...right])],
    shirt: typical(shirt),
    shorts: typical(shorts),
    shins: typical([...left, ...right]),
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
const CAP = 36,
  REACH = 28;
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
// Dark all the way to the shoes, where players show skin or socks
const trousers = ({ shorts, shins }: Uniform) =>
  !!shorts &&
  !!shins &&
  shorts.l < 20 &&
  chroma(shorts) < 10 &&
  shins.l < 22 &&
  chroma(shins) < 11;
// Trousers under a lighter shirt · Referees and staff
function official(u: Uniform) {
  const { shirt, shorts, white } = u;
  if (!shirt || !shorts || white[1] > 0.05) return false;
  if (white[0] > 0.3 && shorts.l < 45 && (chroma(shorts) < 14 || white[0] > 0.6))
    return true;
  return trousers(u) && shirt.l - shorts.l > 12;
}
const cool = (c: Lab | null) => {
  if (!c) return 0;
  const hue = ((Math.atan2(c.b, c.a) * 180) / Math.PI + 360) % 360;
  return hue > 15 && hue < 100 ? 0 : chroma(c);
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
/** Splits people into home, away, and those who match neither team */
export function sortTeams(
  uniforms: Uniform[],
): { teams: (Team | undefined)[]; colors: TeamColors } | null {
  const readable = uniforms.flatMap((u, i) =>
    u.shirt || u.shorts ? [{ i, u, w: 0 }] : [],
  );
  // One court never holds more people than this in a game
  if (readable.length < 2 || readable.length > 24) return null;
  for (const p of readable)
    // Bright floor around someone in a strong color is not a white uniform
    p.w =
      ((p.u.white[0] + p.u.white[1]) / 2) *
      (cool(p.u.shirt) + cool(p.u.shorts) > 50 ? 0.2 : 1);
  const staff = readable.filter((p) => official(p.u)),
    // When most people dress that way they are the team
    players =
      staff.length * 2 > readable.length
        ? readable
        : readable.filter((p) => !staff.includes(p));
  // The split that leaves both sides most alike in how white they are
  const order = [...players].sort((a, b) => b.w - a.w);
  let cut = 0,
    most = 0;
  for (let k = 1; k < order.length; k++) {
    const gap =
      mean(order.slice(0, k).map((p) => p.w)) -
      mean(order.slice(k).map((p) => p.w));
    const spread = gap * gap * k * (order.length - k);
    if (spread > most) {
      most = spread;
      cut = k;
    }
  }
  const high = median(order.slice(0, cut).map((p) => p.w)),
    low = median(order.slice(cut).map((p) => p.w));
  let home: typeof players = [];
  if (median(order.map((p) => p.w)) > 0.35 && low > 0.35) home = players;
  else if (high > 0.4 && high - low > 0.25) {
    // White seen from the side reads low, so the line sits just above the others
    const scatter = median(order.slice(cut).map((p) => Math.abs(p.w - low))),
      line = low + Math.min((high - low) * 0.35, scatter + 0.08);
    home = players.filter((p) => p.w > line);
  }
  const white = home.length > 0;
  let rest = players.filter((p) => !home.includes(p));
  // A few dark suits beside a colored team are not part of it
  const dressed = rest.filter((p) => !trousers(p.u));
  if (
    dressed.length * 2 > rest.length &&
    teamColor(dressed.map((p) => p.u)) !== "black"
  )
    rest = dressed;
  const total = (centers: Uniform[], group: typeof players) =>
    group.reduce(
      (s, p) => s + Math.min(REACH, ...centers.map((c) => unlike(c, p.u))),
      0,
    );
  let centers: Uniform[] = [],
    least = Infinity;
  for (const [k, p] of rest.entries()) {
    const alone = total([p.u], rest);
    if (alone < least) {
      least = alone;
      centers = [p.u];
    }
    // Two colored teams, when neither wears white
    if (!white)
      for (const q of rest.slice(k + 1)) {
        const both = total([p.u, q.u], rest) + REACH / 2;
        if (both < least) {
          least = both;
          centers = [p.u, q.u];
        }
      }
  }
  const groups = centers.map((): typeof players => []);
  let strangers = 0;
  for (const p of rest) {
    const d = centers.map((c) => unlike(c, p.u)),
      k = d.indexOf(Math.min(...d));
    if (d[k] < REACH) groups[k].push(p);
    else strangers++;
  }
  if (groups.length === 2) {
    const light = (g: typeof players) =>
      mean(
        g.flatMap(({ u }) => [u.shirt, u.shorts].flatMap((c) => (c ? [c.l] : []))),
      );
    groups.sort((a, b) => light(a) - light(b));
    home = groups.pop()!;
  }
  const away = groups[0] ?? [];
  // More people than a game holds, dressed less alike than a team, is a crowd
  // Staff already set aside say nothing either way
  if (readable.length > 13) {
    const sorted = [home, away].filter((g) => g.length > 1),
      spread =
        sorted.reduce(
          (s, g) =>
            s +
            Math.min(
              ...g.map((c) => g.reduce((t, p) => t + unlike(c.u, p.u), 0)),
            ),
          0,
        ) / sorted.reduce((s, g) => s + g.length - 1, 0);
    if (
      !(spread < 13) ||
      strangers > (home.length + away.length) * 0.35
    )
      return null;
  }
  const teams = uniforms.map((): Team | undefined => undefined),
    colors: TeamColors = {};
  for (const p of readable) teams[p.i] = "other";
  for (const [team, group] of [
    ["home", home],
    ["away", away],
  ] as const) {
    if (!group.length) continue;
    for (const p of group) teams[p.i] = team;
    colors[team] =
      team === "home" && white ? "white" : teamColor(group.map((p) => p.u));
  }
  return { teams, colors };
}
