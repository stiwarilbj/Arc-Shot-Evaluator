import { courtPointToSvg } from "./courtGeometry.ts";
import type { DefensiveRole } from "./defensiveResponsibilities.ts";
import { HOOP_POINT, pointDistanceFeet } from "./courtFeet.ts";
import type { OffenseRead, SimulationFrame } from "./simulation.ts";

const JOB_LABELS: Record<DefensiveRole, string> = {
  primary: "ON BALL", screen: "SCREEN", helper: "HELP", "rim-protector": "RIM", recovery: "RECOVER", matchup: "MATCH", zone: "ZONE",
};
const MARKER_RADIUS = 18;
const LABEL_HEIGHT = 17, LETTER_WIDTH = 10.6, READ_WIDTH = 62, READ_HEIGHT = 24;
/** The backup rim protector still guards their own player until a drive starts. */
const RIM_JOB_FEET = 14;
type Box = { x: number; y: number; width: number; height: number };

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2))
  * Math.max(0, Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2));
/** First clear spot in order of preference, or the least crowded one. */
function clearest(spots: Box[], taken: Box[]) {
  let best = spots[0], least = Infinity;
  for (const spot of spots) {
    const outside = spot.x - spot.width / 2 < 4 || spot.x + spot.width / 2 > 996 || spot.y - spot.height / 2 < 4 || spot.y + spot.height / 2 > 936;
    const crowding = taken.reduce((sum, box) => sum + overlap(spot, box), outside ? 1e4 : 0);
    if (crowding < 1) return spot;
    if (crowding < least) { least = crowding; best = spot; }
  }
  return best;
}

/** Shows what each simulated defender is trying to do, plus the offense's live
 * read. While paused it shows the offense's best options instead. */
export function AIVisionLayer({ frame, reads = [] }: { frame: SimulationFrame; reads?: OffenseRead[] }) {
  const thief = frame.turnover && frame.defenders.find((defender) => defender.id === frame.turnover?.defenderId);
  if (thief) {
    // The possession is over, so nobody has an assignment left to show.
    const at = courtPointToSvg(thief);
    return <g className="ai-vision-layer" pointerEvents="none"><text x={at.x} y={at.y - 24}>STEAL</text></g>;
  }
  const duties = frame.defensiveResponsibilities ?? [];
  const taken: Box[] = [...frame.players, ...frame.defenders].map((marker) => ({ ...courtPointToSvg(marker), width: MARKER_RADIUS * 2, height: MARKER_RADIUS * 2 }));
  if (frame.ball) taken.push({ ...courtPointToSvg(frame.ball), width: 16, height: 16 });
  const readMarks = reads.map((read) => {
    const from = courtPointToSvg(read.start), to = courtPointToSvg(read.end), length = Math.hypot(to.x - from.x, to.y - from.y);
    const at = (distance: number) => length ? { x: from.x + (to.x - from.x) / length * distance, y: from.y + (to.y - from.y) / length * distance } : from;
    const tip = at(length - (read.kind === "pass" ? MARKER_RADIUS + 4 : 0));
    const anchors = length > 60 ? [at(length * 0.6), at(length * 0.4), at(length * 0.78)] : [];
    const label = clearest([...anchors.flatMap((point) => [point, { x: point.x, y: point.y - 24 }, { x: point.x, y: point.y + 24 }]),
      { x: from.x, y: from.y - 36 }, { x: from.x + 54, y: from.y }, { x: from.x - 54, y: from.y }, { x: from.x, y: from.y + 38 }]
      .map((point) => ({ ...point, width: READ_WIDTH, height: READ_HEIGHT })), taken);
    taken.push(label);
    return { read, from: at(MARKER_RADIUS + 2), to: tip, label, line: length > MARKER_RADIUS * 2 + 8 };
  });
  return <g className="ai-vision-layer" pointerEvents="none">
    {duties.map((duty) => {
      const defender = frame.defenders.find((marker) => marker.id === duty.defenderId);
      const player = frame.players.find((marker) => marker.id === duty.playerId);
      if (!defender) return null;
      const from = courtPointToSvg(defender), to = player ? courtPointToSvg(player) : null;
      const role = duty.role === "rim-protector" && player && pointDistanceFeet(defender, HOOP_POINT) > RIM_JOB_FEET ? "matchup" : duty.role;
      const length = to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
      const show = to && length > MARKER_RADIUS * 2 + 6;
      const inset = (distance: number) => ({ x: from.x + (to!.x - from.x) / length * distance, y: from.y + (to!.y - from.y) / length * distance });
      const width = JOB_LABELS[role].length * LETTER_WIDTH, aside = MARKER_RADIUS + 6 + width / 2;
      const label = clearest([[0, 28], [0, -28], [aside, 0], [-aside, 0], [aside * 0.7, 26], [-aside * 0.7, 26], [aside * 0.7, -26], [-aside * 0.7, -26], [0, 45], [0, -45]]
        .map(([x, y]) => ({ x: from.x + x, y: from.y + y, width, height: LABEL_HEIGHT })), taken);
      taken.push(label);
      return <g key={duty.defenderId} className={`ai-vision-duty ai-vision-${role}`}>
        {show ? <line x1={inset(MARKER_RADIUS).x} y1={inset(MARKER_RADIUS).y} x2={inset(length - MARKER_RADIUS).x} y2={inset(length - MARKER_RADIUS).y} /> : null}
        <text x={label.x} y={label.y + 6}>{JOB_LABELS[role]}</text>
      </g>;
    })}
    {!readMarks.length && frame.adaptiveReadRoute ? <path className="adaptive-read-route" d={`M${courtPointToSvg(frame.adaptiveReadRoute.start).x} ${courtPointToSvg(frame.adaptiveReadRoute.start).y}L${courtPointToSvg(frame.adaptiveReadRoute.end).x} ${courtPointToSvg(frame.adaptiveReadRoute.end).y}`} /> : null}
    {[...readMarks].reverse().map(({ read, from, to, label, line }) => {
      const rank = reads.indexOf(read) + 1;
      return <g key={read.label} className={`offense-read ${rank === 1 ? "is-best" : ""}`}>
        {line ? <path className={read.kind === "pass" ? "is-pass" : ""} d={`M${from.x} ${from.y}L${to.x} ${to.y}`} /> : null}
        <rect x={label.x - READ_WIDTH / 2} y={label.y - READ_HEIGHT / 2} width={READ_WIDTH} height={READ_HEIGHT} rx={12} />
        <text x={label.x} y={label.y + 6}>{rank} · {read.quality}</text>
      </g>;
    })}
  </g>;
}
