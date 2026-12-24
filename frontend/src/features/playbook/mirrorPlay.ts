import { arrowControl } from "./playbookPaths.ts";
import { clonePlaybook, type CourtPoint, type PlaybookArrow, type PlaybookDraft } from "./types.ts";

const flip = <T extends CourtPoint>(point: T): T => ({ ...point, x: 100 - point.x });
const flipArrow = (arrow: PlaybookArrow): PlaybookArrow => ({
  ...arrow, start: flip(arrow.start), end: flip(arrow.end),
  // A curve without a saved bend always bows to one side, so save the flipped bend.
  ...(arrow.control || arrow.path === "curve" ? { control: flip(arrowControl(arrow)) } : {}),
  ...(arrow.exit_target ? { exit_target: flip(arrow.exit_target) } : {}),
  ...(arrow.use_side ? { use_side: arrow.use_side === 1 ? -1 as const : 1 as const } : {}),
});

/** Run the same play to the other side of the floor. Every authored position and
 * ending flips across the middle of the court; order, timing, players, ratings,
 * and badges stay the same. Read Coach lessons and walkthroughs are frozen
 * recordings, so they keep the side they were captured on. */
export function mirrorPlaybook(source: PlaybookDraft): PlaybookDraft {
  const next = clonePlaybook(source);
  next.players = next.players.map(flip);
  next.defenders = next.defenders.map(flip);
  next.ball = next.ball ? flip(next.ball) : null;
  next.arrows = next.arrows.map(flipArrow);
  if (next.branches) next.branches = next.branches.map((branch) => ({ ...branch, continuation: branch.continuation.map(flipArrow) }));
  if (next.spacingGates) next.spacingGates = { ...next.spacingGates, gates: next.spacingGates.gates.map((gate) => ({ ...gate, area: { ...gate.area, center: flip(gate.area.center) } })) };
  if (next.baitPayoffs) next.baitPayoffs = { ...next.baitPayoffs, connections: next.baitPayoffs.connections.map((connection) => connection.reaction
    ? { ...connection, reaction: { ...connection.reaction, area: { ...connection.reaction.area, center: flip(connection.reaction.area.center) } } } : connection) };
  return next;
}
