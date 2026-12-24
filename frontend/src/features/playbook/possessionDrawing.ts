import { clampCourt, pointDistanceFeet } from "./courtFeet.ts";
import type { SimulationRun } from "./simulation.ts";
import type { CourtPoint, PlaybookArrow } from "./types.ts";

type Step = SimulationRun["actions"][number];

/** Moves that began this close together were one moment, so they share a number. */
const SAME_MOMENT_MS = 60;
/** A step shorter than this is footwork, not a move worth drawing. */
const SHORTEST_MOVE_FEET = 2;
const MOST_MOVES = 30;
/** Farther than this from where they were last drawn, a player needs a cut. */
const DRIFT_FEET = 4;
const CUT_FEET_PER_SECOND = 13;

const round = (point: CourtPoint): CourtPoint => {
  const kept = clampCourt(point);
  return { x: Math.round(kept.x * 100) / 100, y: Math.round(kept.y * 100) / 100 };
};

/** Where a player really went on a move, including one that was cut short. */
function travelled(step: Step, playerId: number) {
  const path = step.execution?.paths.get(playerId);
  if (!path?.points.length) return null;
  const done = path.length > 0 ? Math.min(1, path.progress / path.length) : 1;
  const end = done > 0.97 ? path.points.at(-1)! : path.closest;
  const middle = path.lengths.findIndex((length) => length >= path.progress / 2);
  return { start: path.points[0], end, middle: path.points[Math.max(0, middle)] };
}

function drawStep(step: Step): PlaybookArrow | null {
  const state = step.execution, { arrow } = step;
  if (state?.startedAtMs == null || step.actorId == null || state.phase === "conflict") return null;
  const seconds = ((state.completedAtMs ?? step.startTime + step.durationMs) - state.startedAtMs) / 1000;
  const common = { id: "", kind: arrow.kind, timing: Math.round(Math.min(4, Math.max(0.5, seconds)) * 10) / 10 };

  if (arrow.kind === "pass" || arrow.kind === "handoff") {
    const record = step.transfer;
    if (record?.outcome.kind !== "caught" || record.giverId == null || record.receiverId == null || !record.release) return null;
    return { ...common, start: round(record.release.position), end: round(record.arrival?.position ?? arrow.end), path: "straight", actor_id: record.giverId, recipient_id: record.receiverId };
  }
  if (arrow.kind === "movement" || arrow.kind === "backdoor-cut") {
    const route = travelled(step, step.actorId);
    if (!route || pointDistanceFeet(route.start, route.end) < SHORTEST_MOVE_FEET) return null;
    const curved = arrow.path === "curve" || arrow.kind === "backdoor-cut";
    const control = { x: route.middle.x * 2 - (route.start.x + route.end.x) / 2, y: route.middle.y * 2 - (route.start.y + route.end.y) / 2 };
    return { ...common, start: round(route.start), end: round(route.end), actor_id: step.actorId, ...(curved ? { path: "curve", control: round(control) } : { path: "straight" }) };
  }
  // A screen nobody came off of never became part of the possession.
  if (arrow.kind !== "slip-screen" && state.usedAtMs == null) return null;
  const start = step.execution?.paths.get(step.actorId)?.points[0] ?? step.plannedStart ?? arrow.start;
  const offBall = arrow.kind === "off-ball-screen" || arrow.kind === "pin-down";
  return { ...common, start: round(state.setAtMs == null ? start : step.plannedStart ?? start), end: round(arrow.end), screener_id: step.actorId,
    ...(offBall && step.recipientId != null ? { cutter_id: step.recipientId } : {}),
    ...(!offBall && step.partnerId != null ? { handler_id: step.partnerId, ...(step.useSide ? { use_side: step.useSide } : {}) } : {}),
    ...(arrow.exit_target ? { exit_target: round(arrow.exit_target) } : {}) };
}

/** A straight move by the same player that keeps heading the same way. */
function continues(first: PlaybookArrow, second: PlaybookArrow) {
  if (first.kind !== "movement" || second.kind !== "movement" || first.path !== "straight" || second.path !== "straight" || first.actor_id !== second.actor_id) return false;
  const a = { x: first.end.x - first.start.x, y: first.end.y - first.start.y }, b = { x: second.end.x - second.start.x, y: second.end.y - second.start.y };
  return a.x * b.x + a.y * b.y > 0.9 * Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
}

/** Draw a finished possession the way it was really played: the drawn moves
 * that ran, the ones the AI added, and where each one actually went. Players
 * also drift on their own between moves. Those steps are drawn as cuts, so the
 * next catch or screen starts from the right place. */
export function drawPossession(run: SimulationRun, opening: ReadonlyArray<{ id: number } & CourtPoint>): PlaybookArrow[] {
  const steps = run.actions.map((step) => ({ step, atMs: step.execution?.startedAtMs ?? Infinity, arrow: drawStep(step) }))
    .filter((item): item is { step: Step; atMs: number; arrow: PlaybookArrow } => item.arrow !== null)
    .sort((a, b) => a.atMs - b.atMs || a.step.sequence - b.step.sequence);
  const at = new Map<number, CourtPoint>(opening.map((player) => [player.id, { x: player.x, y: player.y }]));
  const drawn: PlaybookArrow[] = [];
  let sequence = 0, momentMs = -Infinity;
  for (const { step, atMs, arrow } of steps) {
    if (atMs - momentMs > SAME_MOMENT_MS) { sequence += 1; momentMs = atMs; }
    const transfer = arrow.kind === "pass" || arrow.kind === "handoff";
    const moverId = transfer ? arrow.recipient_id : arrow.actor_id ?? arrow.screener_id;
    const from = transfer ? step.recipientStart : arrow.start, last = moverId == null ? null : at.get(moverId);
    if (moverId != null && from && last && pointDistanceFeet(last, from) > DRIFT_FEET) {
      // Cut there while the previous move happens, unless that move was theirs.
      const before = drawn.filter((item) => item.sequence === sequence - 1);
      const busy = !before.length || before.some((item) => [item.actor_id, item.recipient_id, item.screener_id, item.handler_id, item.cutter_id].includes(moverId));
      if (busy) sequence += 1;
      drawn.push({ id: "", kind: "movement", path: "straight", actor_id: moverId, start: round(last), end: round(from), sequence: sequence - 1,
        timing: Math.round(Math.min(4, Math.max(0.5, pointDistanceFeet(last, from) / CUT_FEET_PER_SECOND)) * 10) / 10 });
      at.set(moverId, from);
    }
    const previous = drawn.at(-1);
    if (previous && previous.sequence === sequence - 1 && continues(previous, arrow) && drawn.filter((item) => item.sequence === previous.sequence).length === 1) {
      // Two reads in a row down the same lane were one dribble.
      previous.end = arrow.end; sequence -= 1;
      previous.timing = Math.round(Math.min(4, previous.timing! + arrow.timing!) * 10) / 10;
      at.set(arrow.actor_id!, arrow.end);
      continue;
    }
    drawn.push({ ...arrow, sequence });
    if (moverId != null) {
      if (transfer || arrow.kind === "movement" || arrow.kind === "backdoor-cut") at.set(moverId, arrow.end);
      else {
        const path = step.execution?.paths.get(moverId);
        at.set(moverId, path ? path.closest : arrow.end);
      }
    }
  }
  return drawn.sort((a, b) => a.sequence! - b.sequence!).slice(0, MOST_MOVES).map((arrow, index) => ({ ...arrow, id: `kept-${index + 1}` }));
}
