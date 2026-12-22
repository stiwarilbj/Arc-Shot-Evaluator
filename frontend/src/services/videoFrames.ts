import type { InputVideoTrack } from "mediabunny";

const VIDEO_READ_ERROR = "This browser couldn’t read the video · Try an H.264 MP4 or use the downloaded app";
const VIDEO_FRAME_ERROR = "This browser couldn’t load a video frame · Try again with an H.264 MP4 or use the downloaded app";

type DrawContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface FrameRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DecodedFrame {
  /** Presentation time of the decoded frame, which can differ slightly from the time requested. */
  time: number;
  /** The time that was asked for. */
  requested: number;
  draw(context: DrawContext, region: FrameRegion, width: number, height: number): void;
}

export interface VideoFrameReader {
  /** Average source frame rate, when the container reports it. */
  frameRate: number | null;
  /** Visit each distinct frame shown at the requested times, in order. */
  read(times: number[], visit: (frame: DecodedFrame) => void | Promise<void>): Promise<void>;
  close(): void;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function waitForVideoEvent(
  video: HTMLVideoElement,
  event: "loadedmetadata" | "loadeddata" | "seeked",
  signal: AbortSignal,
  ready: () => boolean,
  start?: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(event, finish);
      video.removeEventListener("error", fail);
      signal.removeEventListener("abort", abort);
    };
    const finish = () => {
      if (!ready()) return;
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error(event === "loadedmetadata" ? VIDEO_READ_ERROR : VIDEO_FRAME_ERROR));
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    const timeout = window.setTimeout(fail, event === "seeked" ? 5_000 : 12_000);
    video.addEventListener(event, finish);
    video.addEventListener("error", fail, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    if (video.error) {
      fail();
      return;
    }
    try {
      if (start) start();
      else finish();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function hasDecodedFrame(video: HTMLVideoElement) {
  return !video.error && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
}

/** Load the video far enough to know its size and length and to show a first frame. */
export async function loadVideo(video: HTMLVideoElement, source: string, signal: AbortSignal) {
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  await waitForVideoEvent(video, "loadedmetadata", signal,
    () => video.readyState >= HTMLMediaElement.HAVE_METADATA, () => { video.src = source; });
  signal.throwIfAborted();
  if (!video.videoWidth || !video.videoHeight) {
    throw new Error("This file doesn’t contain a readable video track · Choose a basketball video");
  }
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error(VIDEO_READ_ERROR);
  await waitForVideoEvent(video, "loadeddata", signal, () => hasDecodedFrame(video));
  signal.throwIfAborted();
}

async function seekVideo(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const target = clamp(time, 0, Math.max(0, video.duration - 0.03));
  const atTarget = () => hasDecodedFrame(video) && Math.abs(video.currentTime - target) < 0.02;
  if (atTarget()) return video.currentTime;
  // A seek can land on either neighbor of a frame boundary. Ask which frame is showing.
  let shown: number | undefined;
  let request: number | undefined;
  const presented = video.requestVideoFrameCallback ? new Promise<void>((resolve) => {
    request = video.requestVideoFrameCallback((_, { mediaTime }) => { shown = mediaTime; resolve(); });
  }) : undefined;
  try {
    await waitForVideoEvent(video, "seeked", signal, atTarget, () => { video.currentTime = target; });
    if (presented) await Promise.race([presented, new Promise((resolve) => window.setTimeout(resolve, 100))]);
  } finally {
    if (request !== undefined) video.cancelVideoFrameCallback(request);
  }
  return shown ?? video.currentTime;
}

/** Decoding forward is many times quicker than seeking, which restarts from an earlier keyframe each time. */
async function openDecoder(source: File | string, video: HTMLVideoElement, signal: AbortSignal) {
  if (typeof VideoDecoder === "undefined") return undefined;
  const { ALL_FORMATS, BlobSource, Input, UrlSource, VideoSampleSink } = await import("mediabunny");
  signal.throwIfAborted();
  const input = new Input({
    source: typeof source === "string" ? new UrlSource(new URL(source, document.baseURI)) : new BlobSource(source),
    formats: ALL_FORMATS,
  });
  try {
    const track: InputVideoTrack | null = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error("This codec needs the video player");
    const matches = (decoded: number, shown: number) => Math.abs(decoded / shown - 1) <= 0.02;
    if (!matches(track.displayWidth, video.videoWidth) || !matches(track.displayHeight, video.videoHeight)) {
      throw new Error("The decoder and player disagree about the picture size");
    }
    const origin = Math.max(0, await track.getFirstTimestamp());
    const { averagePacketRate } = await track.computePacketStats(240);
    const sink = new VideoSampleSink(track);
    return {
      frameRate: averagePacketRate >= 5 && averagePacketRate <= 480 ? averagePacketRate : null,
      dispose: () => input.dispose(),
      async read(times: number[], visit: (frame: DecodedFrame) => void | Promise<void>, onVisited: (index: number) => void) {
        const samples = sink.samplesAtTimestamps(times.map((time) => time + origin));
        let previous = -Infinity;
        try {
          for (let index = 0; index < times.length; index++) {
            signal.throwIfAborted();
            let timer: number | undefined;
            const { value: sample, done } = await Promise.race([samples.next(), new Promise<never>((_, reject) => {
              timer = window.setTimeout(() => reject(new Error(VIDEO_FRAME_ERROR)), 10_000);
            })]).finally(() => window.clearTimeout(timer));
            if (done) break;
            if (sample) {
              try {
                signal.throwIfAborted();
                const time = Math.max(0, sample.timestamp - origin);
                if (time > previous + 1e-4) {
                  previous = time;
                  await visit({
                    time,
                    requested: times[index],
                    draw: (context, region, width, height) =>
                      sample.draw(context, region.x, region.y, region.width, region.height, 0, 0, width, height),
                  });
                }
              } finally {
                sample.close();
              }
            }
            onVisited(index + 1);
          }
        } finally {
          void samples.return(undefined).catch(() => undefined);
        }
      },
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

/** Read exact frames with WebCodecs, or by seeking the player when the browser or codec needs it. */
export async function openVideoFrames(
  source: File | string, video: HTMLVideoElement, signal: AbortSignal,
): Promise<VideoFrameReader> {
  let decoder: Awaited<ReturnType<typeof openDecoder>>;
  try {
    decoder = await openDecoder(source, video, signal);
  } catch {
    signal.throwIfAborted();
  }
  return {
    frameRate: decoder?.frameRate ?? null,
    async read(requested, visit) {
      const last = Math.max(0, video.duration - 0.001);
      const times = [...new Set(requested.filter(Number.isFinite).map((time) => clamp(time, 0, last)))].sort((a, b) => a - b);
      let visited = 0;
      let failure: { error: unknown } | undefined;
      const visitOnce = async (frame: DecodedFrame) => {
        try {
          await visit(frame);
        } catch (error) {
          // Only decoding problems are worth retrying with the player.
          failure = { error };
          throw error;
        }
      };
      if (decoder) {
        try {
          await decoder.read(times, visitOnce, (count) => { visited = count; });
          return;
        } catch {
          signal.throwIfAborted();
          if (failure) throw failure.error;
          decoder.dispose();
          decoder = undefined;
        }
      }
      let previous = -Infinity;
      for (const requestedTime of times.slice(visited)) {
        const time = await seekVideo(video, requestedTime, signal);
        signal.throwIfAborted();
        if (time <= previous + 1e-4) continue;
        previous = time;
        await visit({
          time,
          requested: requestedTime,
          draw: (context, region, width, height) =>
            context.drawImage(video, region.x, region.y, region.width, region.height, 0, 0, width, height),
        });
      }
    },
    close() {
      decoder?.dispose();
      decoder = undefined;
    },
  };
}
