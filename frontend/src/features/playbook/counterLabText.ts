import { pointDistanceFeet } from "./courtFeet.ts";
import { bindAuthoredActions } from "./simulation.ts";
import { MAKE_LINE_QUALITY } from "./offenseAI.ts";
import { compareDefenses, possessionsOf, type CounterLabMode, type CounterLabPossession, type CounterLabSample, type CounterLabSummary, type RepairEvidence } from "./counterLabTypes.ts";
import type { PlaybookDraft } from "./types.ts";

export const clock = (time: number) => `${(time / 1000).toFixed(1)}s`;
export const signed = (value: number) => `${value > 0 ? "+" : ""}${Number(value.toFixed(1))}`;
export const modeName = (mode: CounterLabMode) => mode === "scripted" ? "Drawn play" : "Adaptive offense";
const scored = (sample: CounterLabSample) => `${sample.made} of ${sample.possessions.length}`;

export function endingLabel(item: CounterLabPossession) {
  if (item.result === "stolen") return item.stripped ? "Stripped dribble" : "Stolen pass";
  return `${item.result === "made" ? "Made" : "Missed"} ${item.three ? "three" : "two"} · look ${Math.round(item.look)}`;
}

/** The answer first: which defense stops this play, and which one can't. */
export function matchupHeadline(results: CounterLabSummary[], mode: CounterLabMode): { title: string; detail: string } | null {
  const ranked = results.filter((result) => result.mode === mode).map((result) => ({ label: result.profile.label, sample: possessionsOf(result) }))
    .sort((a, b) => compareDefenses(a.sample, b.sample));
  const toughest = ranked[0], easiest = ranked.at(-1);
  if (!toughest || !easiest) return null;
  const count = toughest.sample.possessions.length, look = (sample: CounterLabSample) => `average look ${Math.round(sample.look)}`;
  if (ranked.length === 1) return { title: `${toughest.label} gave up ${scored(toughest.sample)}`, detail: `${look(toughest.sample)} · A shot needs ${MAKE_LINE_QUALITY} to go in` };
  if (!ranked.some(({ sample }) => sample.made)) return {
    title: count > 1 ? `No defense gave up a basket in ${count} tries each` : "No defense gave up a basket",
    detail: `Closest against ${easiest.label}, ${look(easiest.sample)} · A shot needs ${MAKE_LINE_QUALITY} to go in${mode === "scripted" ? " · Drawn play ends with whoever has the ball shooting" : ""}`,
  };
  if (compareDefenses(toughest.sample, easiest.sample) === 0) return { title: "Every defense did equally well", detail: `Each gave up ${scored(toughest.sample)} · ${look(toughest.sample)}` };
  return { title: `Toughest: ${toughest.label} · gave up ${scored(toughest.sample)}`, detail: `Easiest: ${easiest.label} · gave up ${scored(easiest.sample)} · ${look(easiest.sample)}` };
}

export function resultLabel(result: CounterLabSummary) {
  const event = result.firstBreakdown;
  if (!event) return result.createdAdvantage ? "No breakdown" : "No clear opening";
  const move = event.sequence == null ? "" : ` · Move ${event.sequence}`;
  return event.kind === "stolen-pass" ? `Pass stolen · ${clock(event.atMs)}` : event.kind === "stripped-dribble" ? `Ball stripped · ${clock(event.atMs)}` : event.kind === "failed-pass" ? `Pass failed${move}`
    : event.kind === "obstructed-action" ? `Route blocked${move}` : event.kind === "action-conflict" ? `Moves conflict${move}` : `Opening lost · ${clock(event.atMs)}`;
}
export function explainResult(result: CounterLabSummary) {
  const event = result.firstBreakdown;
  if (event?.kind === "obstructed-action" || event?.kind === "action-conflict") return result.actionDiagnostics.find((action) => action.actionId === event.actionId)?.notice ?? "This move could not finish in the time it had";
  if (event?.kind === "stolen-pass") return "A defender reached the passing lane before the ball arrived. Pass sooner, move the defender first, or pick another target";
  if (event?.kind === "stripped-dribble") return `Two defenders closed around Player ${event.playerId} near the rim and knocked the ball loose. Pass or shoot sooner, or space the floor so a second defender can’t get there`;
  if (event?.kind === "failed-pass") return `The pass or handoff at ${clock(event.atMs)} was never caught. The receiver wasn’t in place in time`;
  if (event?.kind === "opening-lost") return `A good look was there, then the defense closed it: it fell by 15 or more and stayed poor for 0.3 seconds. ${result.notice ?? ""}`.trim();
  return result.createdAdvantage ? "A good look stayed available until the shot, and every drawn pass arrived" : "No look reached 55, so there was no opening to lose. The play needs to move the defense more";
}

/** A play's moves in order, in words. */
export function describeMoves(play: PlaybookDraft) {
  const name = (id: number | null | undefined) => id == null ? "a teammate" : `Player ${id}`;
  let holder = play.ball ? play.players.slice().sort((a, b) => pointDistanceFeet(a, play.ball!) - pointDistanceFeet(b, play.ball!))[0]?.id : undefined;
  const moves = bindAuthoredActions(play).sort((a, b) => a.sequence - b.sequence).map(({ arrow, actorId, recipientId, partnerId }) => {
    if (arrow.kind === "pass" || arrow.kind === "handoff") {
      holder = recipientId ?? holder;
      return `${name(actorId)} ${arrow.kind === "pass" ? "passes" : "hands off"} to ${name(recipientId)}`;
    }
    if (arrow.kind === "movement" || arrow.kind === "backdoor-cut") return `${name(actorId)} ${actorId === holder ? "dribbles" : "moves"}`;
    return `${name(actorId)} screens for ${name(partnerId ?? recipientId)}`;
  });
  // An improvised route is drawn as several short moves in a row; say it once.
  return moves.filter((move, index) => move !== moves[index - 1]);
}
export function describeChanges(original: PlaybookDraft, repaired: PlaybookDraft) {
  return repaired.arrows.flatMap((arrow, index) => {
    const before = original.arrows.find((a) => a.id === arrow.id); if (!before) return [`Added ${arrow.kind}`]; const changes: string[] = [];
    if (before.kind !== arrow.kind) changes.push(`${before.kind.replaceAll("-", " ")} → ${arrow.kind.replaceAll("-", " ")}`);
    if (before.timing !== arrow.timing) changes.push(`duration ${(before.timing ?? 1.2).toFixed(2)}s → ${(arrow.timing ?? 1.2).toFixed(2)}s`);
    if (before.recipient_id !== arrow.recipient_id && arrow.recipient_id != null) changes.push(`to Player ${arrow.recipient_id}`);
    else if (before.end.x !== arrow.end.x || before.end.y !== arrow.end.y) changes.push("destination changed");
    if (JSON.stringify(before.exit_target) !== JSON.stringify(arrow.exit_target)) changes.push("finish route changed");
    return changes.length ? [`Move ${arrow.sequence ?? index + 1}: ${changes.join(" · ")}`] : [];
  });
}

export function repairHeadline(evidence: RepairEvidence) {
  if (evidence.original && evidence.repaired) {
    const { original, repaired } = evidence;
    if (repaired.made !== original.made) return `Scored ${original.made} → ${repaired.made} of ${repaired.possessions.length}`;
    return `Average look ${Math.round(original.look)} → ${Math.round(repaired.look)}`;
  }
  return evidence.cleared ? "Breakdown cleared" : `${signed(evidence.gain)} quality points`;
}
/** The matched possession this change helped most, to watch first. */
export function bestRepairPossession(evidence: RepairEvidence) {
  const pairs = evidence.repaired?.possessions.map((after) => ({ after, before: evidence.original?.possessions.find((item) => item.index === after.index) })) ?? [];
  return pairs.sort((a, b) => (b.after.points - (b.before?.points ?? 0)) - (a.after.points - (a.before?.points ?? 0)) || (b.after.look - (b.before?.look ?? 0)) - (a.after.look - (a.before?.look ?? 0)))[0]?.after.index ?? 0;
}
