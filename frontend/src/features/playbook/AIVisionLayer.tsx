import { courtPointToSvg } from "./courtGeometry.ts";
import type { DefensiveRole } from "./defensiveResponsibilities.ts";
import { HOOP_POINT, pointDistanceFeet } from "./courtFeet.ts";
import type { SimulationFrame } from "./simulation.ts";

const JOB_LABELS: Record<DefensiveRole, string> = {
  primary: "ON BALL", screen: "SCREEN", helper: "HELP", "rim-protector": "RIM", recovery: "RECOVER", matchup: "MATCH", zone: "ZONE",
};
const MARKER_RADIUS = 18;
/** The backup rim protector still guards their own player until a drive starts. */
const RIM_JOB_FEET = 14;

/** Shows what each simulated defender is trying to do, plus the offense's live read. */
export function AIVisionLayer({ frame }: { frame: SimulationFrame }) {
  const duties = frame.defensiveResponsibilities ?? [];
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
      return <g key={duty.defenderId} className={`ai-vision-duty ai-vision-${role}`}>
                {show ? <line x1={inset(MARKER_RADIUS).x} y1={inset(MARKER_RADIUS).y} x2={inset(length - MARKER_RADIUS).x} y2={inset(length - MARKER_RADIUS).y} /> : null}
        <text x={from.x} y={from.y + MARKER_RADIUS + 16}>{JOB_LABELS[role]}</text>
      </g>;
    })}
    {frame.adaptiveReadRoute ? <path className="adaptive-read-route" d={`M${courtPointToSvg(frame.adaptiveReadRoute.start).x} ${courtPointToSvg(frame.adaptiveReadRoute.start).y}L${courtPointToSvg(frame.adaptiveReadRoute.end).x} ${courtPointToSvg(frame.adaptiveReadRoute.end).y}`} /> : null}
  </g>;
}
