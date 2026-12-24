import { replayResponse } from "./counterLabReplayArchive.ts";
import { localRunner, type RunnerRequest, type RunnerResponse } from "./counterLabRunner.ts";

/** One of Counter Lab's helpers: plays or records the possessions it is handed. */
const post = (message: RunnerResponse, transfer: Transferable[] = []) => (self as unknown as Pick<Worker, "postMessage">).postMessage(message, transfer);
self.onmessage = ({ data: { jobId, work, job } }: MessageEvent<RunnerRequest>) => {
  const failed = (error: unknown) => post({ jobId, error: error instanceof Error ? error.message : "A possession could not finish" });
  if (work === "play") localRunner.play(job).then((result) => post({ jobId, result }), failed);
  else localRunner.record(job).then(({ summary, replay }) => {
    const { archive, transfer } = replayResponse(replay);
    post({ jobId, result: { summary, replay: archive } }, transfer);
  }, failed);
};
