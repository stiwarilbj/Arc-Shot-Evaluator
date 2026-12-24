import { parseCounterLabRequest, counterLabRequestError } from "./counterLabRequests.ts";
import { analyzeCounterLabDilemma } from "./counterLabEngine.ts";
import { analyzeCounterLabSamples } from "./counterLabAnalysis.ts";
import { createHelperRunner, localRunner, recordPossession, type PossessionRunner } from "./counterLabRunner.ts";
import type { CounterLabRepair, CounterLabRequest, CounterLabMessage, CounterLabSummary } from "./counterLabTypes.ts";
import { replayResponse, type ReplayArchive } from "./counterLabReplayArchive.ts";
import { createCounterLabDetailQueue } from "./counterLabDetailQueue.ts";
import { createCounterLabAnalysisLifecycle } from "./counterLabAnalysisLifecycle.ts";

type AnalyzeRequest = Extract<CounterLabRequest, { type: "analyze" }>;
type DetailRequest = Extract<CounterLabRequest, { type: "details" }>;
const lifecycle = createCounterLabAnalysisLifecycle();
const post = (message: CounterLabMessage, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

// Leave the page and this worker a core each. Small machines play it all here.
const helpers = Math.min(6, (self.navigator?.hardwareConcurrency ?? 1) - 1);
const runner: PossessionRunner = helpers > 1 && typeof Worker !== "undefined"
  ? createHelperRunner(helpers, () => new Worker(new URL("./counterLabPossessions.worker.ts", import.meta.url), { type: "module" }))
  : localRunner;

/** What a finished comparison needs to replay any of its possessions. */
const reports = new Map<string, { request: AnalyzeRequest; results: CounterLabSummary[]; repairs: CounterLabRepair[] }>();
async function respondWithReplay(request: DetailRequest) {
  const report = reports.get(request.id), index = request.possession ?? 0;
  const current = () => !detailQueue.newer(request) && reports.get(request.id) === report;
  const result = report?.results.find((item) => item.key === request.key), repair = report?.repairs.find((item) => item.id === request.repairId);
  try {
    if (!report || !result || request.repairId !== "original" && !repair) throw new Error("This replay is unavailable · Test defenses again to regenerate it");
    const { draft, ai } = report.request;
    const replay = async (variantId: string, play: typeof draft, summary: CounterLabSummary | undefined): Promise<{ replay: ReplayArchive; summary: CounterLabSummary }> => {
      // The first possession was kept. Any other plays out the same way again.
      const kept = index === 0 ? lifecycle.archive(request.id, `${variantId}:${request.key}`) : undefined;
      if (kept && summary) return { replay: kept, summary };
      return recordPossession({ draft: play, profile: result.profile, mode: result.mode, ai }, index, () => !current(), variantId !== "original");
    };
    const original = await replay("original", draft, result);
    const repaired = repair ? await replay(repair.id, repair.play, repair.results.find((item) => item.key === request.key)) : null;
    if (!current()) return;
    const a = replayResponse(original.replay), b = repaired ? replayResponse(repaired.replay) : null;
    post({ ...request, original: a.archive, repaired: b?.archive ?? null, originalSummary: original.summary, repairedSummary: repaired?.summary ?? null }, [...a.transfer, ...(b?.transfer ?? [])]);
  } catch (error) {
    if (current()) post({ type: "error", id: request.id, detailId: request.detailId, message: error instanceof Error ? error.message : "This replay could not be loaded · Retry it" });
  }
}
const detailQueue = createCounterLabDetailQueue((request) => { void respondWithReplay(request); });
type DilemmaOwner = { id: string; dilemmaId: string; cancelled: boolean; archives: Map<string, ReplayArchive>; detailId: string | null };
const dilemmaOwners = new Map<string, DilemmaOwner>();
const dilemmaKey = (id: string, dilemmaId: string) => `${id}\u0000${dilemmaId}`;
self.onmessage = (event: MessageEvent<unknown>) => {
  let request: CounterLabRequest;
  try { request = parseCounterLabRequest(event.data); }
  catch (error: unknown) { post(counterLabRequestError(event.data, error)); return; }
  if (request.type === "cancel") { lifecycle.cancel(request.id); return; }
  if (request.type === "release") {
    detailQueue.release(request.id); lifecycle.release(request.id); reports.delete(request.id);
    for (const [key, owner] of dilemmaOwners) if (owner.id === request.id) { owner.cancelled = true; dilemmaOwners.delete(key); }
    return;
  }
  if (request.type === "dilemma-cancel") {
    const key = dilemmaKey(request.id, request.dilemmaId);
    const owner = dilemmaOwners.get(key);
    if (owner) { owner.cancelled = true; dilemmaOwners.delete(key); }
    return;
  }
  if (request.type === "dilemma-details") {
    const owner = dilemmaOwners.get(dilemmaKey(request.id, request.dilemmaId));
    if (!owner || owner.cancelled) { post({ type: "dilemma-error", id: request.id, dilemmaId: request.dilemmaId, detailId: request.detailId, message: "This Dilemma replay has expired · Run the comparison again" }); return; }
    owner.detailId = request.detailId;
    const archive = owner.archives.get(request.choice);
    if (!archive) {
      post({ type: "dilemma-error", id: request.id, dilemmaId: request.dilemmaId, detailId: request.detailId,
        message: "This commitment replay is unavailable · Run the three choices again" });
      return;
    }
    const response = replayResponse(archive);
    if (owner.detailId !== request.detailId || owner.cancelled || dilemmaOwners.get(dilemmaKey(request.id, request.dilemmaId)) !== owner) return;
    post({ type: "dilemma-details", id: request.id, dilemmaId: request.dilemmaId, detailId: request.detailId, choice: request.choice, archive: response.archive }, response.transfer);
    return;
  }
  if (request.type === "dilemma") {
    const key = dilemmaKey(request.id, request.dilemmaId);
    const previous = dilemmaOwners.get(key);
    if (previous) previous.cancelled = true;
    const owner: DilemmaOwner = { id: request.id, dilemmaId: request.dilemmaId, cancelled: false, archives: new Map(), detailId: null };
    dilemmaOwners.set(key, owner);
    void analyzeCounterLabDilemma(request.draft, request.profile, request.mode, request.configuration, request.seed,
      (progress) => { if (!owner.cancelled && dilemmaOwners.get(key) === owner) post({ type: "dilemma-progress", id: request.id, dilemmaId: request.dilemmaId, ...progress }); },
      () => owner.cancelled, request.ai,
    ).then((analysis) => {
      if (owner.cancelled || dilemmaOwners.get(key) !== owner) return;
      owner.archives = new Map([...analysis.archives].map(([choice, archive]) => [choice, archive]));
      post({ type: "dilemma-complete", id: request.id, dilemmaId: request.dilemmaId, summaries: analysis.summaries });
    }).catch((error: unknown) => {
      if (owner.cancelled || dilemmaOwners.get(key) !== owner) { post({ type: "dilemma-cancelled", id: request.id, dilemmaId: request.dilemmaId }); return; }
      post({ type: "dilemma-error", id: request.id, dilemmaId: request.dilemmaId, message: error instanceof Error ? error.message : "The Dilemma comparison failed · Retry it" });
    });
    return;
  }
  if (request.type === "details") {
    detailQueue.request(request);
    return;
  }
  detailQueue.release(request.id); reports.delete(request.id);
  const owner = lifecycle.start(request.id);
  void analyzeCounterLabSamples(request, {
    runner, shouldCancel: () => lifecycle.shouldCancel(owner),
    onProgress: (progress) => { if (lifecycle.canPublish(owner)) post({ type: "progress", id: request.id, ...progress }); },
    onBaseline: (results, archives) => {
      if (!lifecycle.store(owner, archives) || !lifecycle.canPublish(owner)) return;
      reports.set(request.id, { request, results, repairs: [] });
      post({ type: "baseline", id: request.id, results });
    },
  }).then((analysis) => {
    if (!lifecycle.store(owner, analysis.detailArchives) || !lifecycle.canPublish(owner)) return;
    // Keep the same report, so a replay being loaded right now still arrives.
    const report = reports.get(request.id);
    if (report) report.repairs = analysis.repairs;
    post({ type: "complete", id: request.id, results: analysis.results, repairs: analysis.repairs });
  }).catch((error: unknown) => {
    if (!lifecycle.owns(owner)) return;
    if (error instanceof DOMException && error.name === "AbortError") { post({ type: "cancelled", id: request.id }); return; }
    if (!lifecycle.canPublish(owner)) return;
    post({ type: "error", id: request.id, message: error instanceof Error ? error.message : "The comparison could not finish · Try again" });
  }).finally(() => { lifecycle.finish(owner); });
};
export {};
