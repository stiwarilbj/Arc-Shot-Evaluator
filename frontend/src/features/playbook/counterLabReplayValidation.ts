import { BALL_PHASES, type BallPhase } from "./ballState.ts";
import { DEFENSIVE_ROLES, type DefensiveRole } from "./defensiveResponsibilities.ts";
import type { CounterLabFrame } from "./counterLabTypes.ts";
import { unpackReplay, type ReplayArchive } from "./counterLabReplayArchive.ts";
import { DILEMMA_CHOICES } from "./defenderDilemma.ts";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const point = (value: unknown) => record(value) && finite(value.x) && finite(value.y);
const identity = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;
const text = (value: unknown) => typeof value === "string" && value.length > 0;
const sequence = (value: unknown) => value === null || identity(value);
const clock = (value: unknown): value is number => finite(value) && value >= 0;
// No defender/lane obstruction is represented by positive infinity.
const gap = (value: unknown) => typeof value === "number" && value >= 0;
const phases = new Set(["pending", "approach", "set", "use", "release", "transfer", "completed", "obstructed", "conflict", "interrupted"]);
function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Replay data is damaged or incompatible · Retry loading the replay");
}

/** Decode once at playback ingress, then validate without changing samples or
 * shared metadata. The low-level lossless codec remains usable independently. */
export function decodeReplayForPlayback(archive: ReplayArchive): CounterLabFrame[] {
  const frames = unpackReplay(archive);
  check(frames.length > 0);
  let previousTime = -Infinity;
  let roster: Set<number> | undefined, defense: Set<number> | undefined;
  let dilemmaIdentity: string | undefined, dilemmaFrames = 0;
  let dilemmaStart: number | null = null, dilemmaRelease: number | null = null;
  for (const value of frames as unknown[]) {
    check(record(value));
    check(clock(value.elapsedMs) && value.elapsedMs >= previousTime);
    previousTime = value.elapsedMs;
    check(sequence(value.sequence) && (value.action === null || typeof value.action === "string"));
    check(["idle", "setup", "air", "result"].includes(value.shotPhase as string));
    check(value.ball === null || point(value.ball));
    const markers = (list: unknown) => {
      check(Array.isArray(list));
      const ids = new Set<number>();
      for (const marker of list) {
        check(record(marker) && identity(marker.id) && point(marker) && !ids.has(marker.id as number));
        ids.add(marker.id as number);
      }
      return ids;
    };
    const players = markers(value.players), defenders = markers(value.defenders);
    check(players.size > 0);
    // A possession has a fixed roster; ordering can differ between samples.
    check(!roster || roster.size === players.size && [...players].every((id) => roster!.has(id)));
    check(!defense || defense.size === defenders.size && [...defenders].every((id) => defense!.has(id)));
    roster ??= players; defense ??= defenders;
    if (value.defenderDilemma !== undefined) {
      const dilemma = value.defenderDilemma;
      check(record(dilemma) && identity(dilemma.defenderId) && defenders.has(dilemma.defenderId as number)
        && identity(dilemma.stayWithPlayerId) && players.has(dilemma.stayWithPlayerId as number)
        && identity(dilemma.tagPlayerId) && players.has(dilemma.tagPlayerId as number)
        && dilemma.stayWithPlayerId !== dilemma.tagPlayerId && text(dilemma.actionId)
        && ["complete", "catch", "pass-release", "screen-set", "screen-use", "screen-release"].includes(dilemma.milestone as string)
        && DILEMMA_CHOICES.includes(dilemma.choice as never)
        && (dilemma.startedAtMs === null || clock(dilemma.startedAtMs) && dilemma.startedAtMs <= value.elapsedMs + 1e-6)
        && (dilemma.releasedAtMs === null || clock(dilemma.releasedAtMs) && dilemma.releasedAtMs <= value.elapsedMs + 1e-6));
      const signature = JSON.stringify([dilemma.defenderId, dilemma.stayWithPlayerId, dilemma.tagPlayerId, dilemma.actionId, dilemma.milestone, dilemma.choice]);
      check(dilemmaIdentity === undefined || dilemmaIdentity === signature);
      dilemmaIdentity = signature;
      dilemmaFrames++;
      if (dilemma.startedAtMs !== null) {
        check(dilemmaStart === null || Math.abs(dilemmaStart - (dilemma.startedAtMs as number)) < 1e-6);
        dilemmaStart = dilemma.startedAtMs as number;
      }
      if (dilemma.releasedAtMs !== null) {
        check(dilemmaStart !== null && (dilemmaRelease === null || Math.abs(dilemmaRelease - (dilemma.releasedAtMs as number)) < 1e-6)
          && (dilemma.releasedAtMs as number) >= dilemmaStart - 1e-6);
        dilemmaRelease = dilemma.releasedAtMs as number;
      }
      check(dilemma.status === (dilemmaStart === null ? "waiting" : dilemmaRelease === null ? "committed" : "released"));
    }
    const player = (id: unknown) => typeof id === "number" && players.has(id);
    const participant = (id: unknown) => id === null || player(id);
    check(participant(value.ballHandlerId));
    if (value.ballPhase !== undefined) {
      check(BALL_PHASES.includes(value.ballPhase as BallPhase));
      const controlled = value.ballPhase === "held" || value.ballPhase === "handoff-pending" || value.ballPhase === "shot-setup";
      check(controlled ? player(value.ballHandlerId) : value.ballHandlerId === null);
      if (value.ballPhase !== "loose") check(point(value.ball));
      const shotPhase = value.ballPhase === "shot-setup" ? "setup" : value.ballPhase === "shot-in-flight" ? "air" : value.ballPhase === "shot-result" ? "result" : "idle";
      check(value.shotPhase === shotPhase);
    }
    check(Array.isArray(value.assignments) && Array.isArray(value.opportunities) && Array.isArray(value.involvedPlayerIds) && Array.isArray(value.activeRoutes));
    for (const assignment of value.assignments) check(record(assignment) && defenders.has(assignment.defenderId as number) && player(assignment.playerId));
    if (value.defensiveResponsibilities !== undefined) {
      check(Array.isArray(value.defensiveResponsibilities));
      const owners = new Set<number>(), exclusive = new Set<string>();
      for (const duty of value.defensiveResponsibilities) {
        check(record(duty) && defenders.has(duty.defenderId as number) && !owners.has(duty.defenderId as number));
        owners.add(duty.defenderId as number);
        check(DEFENSIVE_ROLES.includes(duty.role as DefensiveRole) && participant(duty.playerId));
        check(duty.zoneSlot === null || Number.isInteger(duty.zoneSlot) && (duty.zoneSlot as number) >= 0 && (duty.zoneSlot as number) < 5);
        check(duty.actionId === null || text(duty.actionId));
        check(duty.relatedDefenderId === null || defenders.has(duty.relatedDefenderId as number) && duty.relatedDefenderId !== duty.defenderId);
        check(text(duty.reason) && text(duty.releaseOn) && clock(duty.sinceMs) && duty.sinceMs <= value.elapsedMs + 1e-6);
        if (["primary", "helper", "rim-protector"].includes(duty.role as string)) {
          check(!exclusive.has(duty.role as string)); exclusive.add(duty.role as string);
        }
        if (duty.role === "primary" || duty.role === "helper" || duty.role === "screen") check(player(duty.playerId));
        if (duty.role === "screen") check(text(duty.actionId));
      }
    }
    for (const id of value.involvedPlayerIds) check(player(id));
    for (const opportunity of value.opportunities) {
      check(record(opportunity) && ["shot", "pass", "drive"].includes(opportunity.kind as string) && player(opportunity.playerId));
      check([undefined, 2, 3].includes(opportunity.points as undefined) && finite(opportunity.quality) && finite(opportunity.score) && gap(opportunity.receiverGap) && gap(opportunity.laneGap));
    }
    if (value.blockedPass !== null) {
      const pass = value.blockedPass;
      check(record(pass) && text(pass.actionId) && identity(pass.sequence) && player(pass.playerId) && gap(pass.receiverGap) && gap(pass.laneGap));
    }
    for (const route of value.activeRoutes) {
      check(record(route) && text(route.id) && text(route.kind) && player(route.playerId));
      check((route.actionId === null || text(route.actionId)) && sequence(route.sequence));
      check(["on-ball", "off-ball"].includes(route.scope as string) && ["main", "adjustment"].includes(route.importance as string));
      check(point(route.start) && point(route.end) && (route.control === undefined || point(route.control)) && (route.via === undefined || point(route.via)));
      if (route.points !== undefined) { check(Array.isArray(route.points)); for (const p of route.points) check(point(p)); }
    }
    if (value.execution !== undefined) {
      check(Array.isArray(value.execution));
      for (const action of value.execution) {
        check(record(action) && text(action.actionId) && identity(action.sequence) && phases.has(action.phase as string));
        check(participant(action.actorId) && participant(action.recipientId) && participant(action.partnerId));
        check((action.startedAtMs === null || clock(action.startedAtMs)) && (action.completedAtMs === null || clock(action.completedAtMs)));
        check((action.setAtMs === undefined || clock(action.setAtMs)) && (action.usedAtMs === undefined || clock(action.usedAtMs))
          && (action.releasedAtMs === undefined || clock(action.releasedAtMs)));
        check(finite(action.progress) && (action.notice === null || typeof action.notice === "string"));
        if (action.congestion !== undefined) {
          const congestion = action.congestion;
          const keys = new Set([...players].map(id => `player:${id}`).concat([...defenders].map(id => `defender:${id}`)));
          check(record(congestion) && ["yielding", "detouring", "blocked"].includes(congestion.status as string) && player(congestion.playerId));
          check(clock(congestion.sinceMs) && congestion.sinceMs <= previousTime + 1e-6 && text(congestion.reason));
          check(Array.isArray(congestion.blockers) && congestion.blockers.length > 0 && new Set(congestion.blockers).size === congestion.blockers.length);
          for (const key of congestion.blockers) check(typeof key === "string" && keys.has(key) && key !== `player:${congestion.playerId}`);
        }
        if (action.transfer !== undefined) {
          const transfer = action.transfer;
          check(record(transfer) && text(transfer.actionKey) && transfer.actionKey === `${action.actionId}:${action.sequence}` && ["pass", "handoff"].includes(transfer.kind as string));
          check(participant(transfer.giverId) && participant(transfer.receiverId));
          check(transfer.giverId === action.actorId && transfer.receiverId === action.recipientId);
          const sample = (value: unknown) => record(value) && clock(value.atMs) && value.atMs <= previousTime + 1e-6 && point(value.position);
          check(transfer.release === null || sample(transfer.release));
          check(transfer.arrival === null || sample(transfer.arrival));
          const outcome = transfer.outcome;
          check(record(outcome) && ["pending", "caught", "failed", "interrupted"].includes(outcome.kind as string));
          if (outcome.kind === "caught") {
            check(sample(outcome) && record(transfer.release) && record(transfer.arrival));
            check((transfer.release.atMs as number) <= (transfer.arrival.atMs as number) + 1e-6 && (transfer.arrival.atMs as number) <= (outcome.atMs as number) + 1e-6);
            check(action.phase === "completed" && player(transfer.giverId) && player(transfer.receiverId) && transfer.giverId !== transfer.receiverId);
          } else if (outcome.kind !== "pending") check(clock(outcome.atMs) && outcome.atMs <= previousTime + 1e-6 && text(outcome.reason));
        }
      }
    }
    if (value.defenderDilemma !== undefined) {
      const dilemma = value.defenderDilemma as Record<string, unknown>;
      if (dilemma.startedAtMs !== null) check(Array.isArray(value.execution) && value.execution.some((action) => record(action) && action.actionId === dilemma.actionId));
    }
  }
  check(dilemmaFrames === 0 || dilemmaFrames === frames.length);
  return frames;
}
