import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Pause,
  Play,
  Repeat,
  ScanLine,
  X,
} from "lucide-react";
import {
  captureVideoFrame,
  frameStep,
  seekTime,
  validateVideoMetadata,
  VIDEO_STEP,
  videoTime,
  type CapturedFrame,
} from "./video.ts";

export type DeckMoment = { key: string; seconds: number; reviewed: boolean };
export type VideoDeckState = {
  element: RefObject<HTMLVideoElement | null>;
  // True while the moving picture should cover the inspected still
  live: boolean;
  ready: boolean;
  seeking: boolean;
  capturing: boolean;
  playing: boolean;
  position: number;
  duration: number;
  step: number;
  rate: number;
  loop: boolean;
  auto: boolean;
  error: string;
  toggle: () => void;
  seek: (seconds: number) => void;
  // Goes to a moment and freezes it, whatever Auto-inspect says
  open: (seconds: number) => void;
  setRate: (rate: number) => void;
  setLoop: (loop: boolean) => void;
  setAuto: (auto: boolean) => void;
  inspect: () => void;
  download: () => void;
  handlers: {
    onLoadedMetadata: () => void;
    onLoadedData: () => void;
    onError: () => void;
    onTimeUpdate: () => void;
    onSeeking: () => void;
    onSeeked: () => void;
    onPlay: () => void;
    onPause: () => void;
    onEnded: () => void;
  };
};
// A paused picture settles briefly so scrubbing does not freeze every step
const SETTLE_MS = 220;

export function useVideoDeck({
  file,
  active,
  onLive,
  onFrame,
}: {
  file: File | null;
  active: boolean;
  // Playback or scrubbing started · The inspected still no longer matches
  onLive: () => void;
  onFrame: (frame: CapturedFrame) => void;
}): VideoDeckState {
  const element = useRef<HTMLVideoElement>(null),
    alive = useRef(false),
    capturingRef = useRef(false),
    settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    callbacks = useRef({ onLive, onFrame }),
    activeRef = useRef(active),
    shown = useRef<number | null>(null),
    wanted = useRef(false), // A chosen moment freezes on arrival
    // The latest move asked for while a frame was being captured
    queued = useRef<{ seconds: number; open: boolean } | null>(null),
    travel = useRef<(seconds: number, open: boolean) => void>(() => {}),
    deltas = useRef<number[]>([]);
  callbacks.current = { onLive, onFrame };
  activeRef.current = active;
  const [ready, setReady] = useState(false),
    [live, setLive] = useState(true),
    [seeking, setSeeking] = useState(false),
    [capturing, setCapturing] = useState(false),
    [playing, setPlaying] = useState(false),
    [position, setPosition] = useState(0),
    [duration, setDuration] = useState(0),
    [step, setStep] = useState(VIDEO_STEP),
    [rate, setRateState] = useState(1),
    [loop, setLoopState] = useState(false),
    [auto, setAutoState] = useState(true),
    [error, setError] = useState("");
  const autoRef = useRef(auto),
    durationRef = useRef(0);
  autoRef.current = auto;
  const goLive = useCallback(() => {
    clearTimeout(settle.current);
    if (shown.current === null) return;
    shown.current = null;
    setLive(true);
    callbacks.current.onLive();
  }, []);
  const capture = useCallback(async (download: boolean) => {
    const video = element.current;
    if (
      !video ||
      !alive.current ||
      !activeRef.current ||
      document.hidden ||
      capturingRef.current ||
      video.seeking ||
      video.readyState < 2
    )
      return;
    capturingRef.current = true;
    setCapturing(true);
    setError("");
    try {
      const frame = await captureVideoFrame(video);
      if (!alive.current || element.current !== video) return;
      if (download) {
        const url = URL.createObjectURL(frame.blob),
          link = document.createElement("a");
        link.href = url;
        link.download = `freeze-floor-frame-${frame.seconds.toFixed(2)}s.jpg`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } else if (
        activeRef.current &&
        !queued.current &&
        video.paused &&
        !video.seeking &&
        Math.abs(video.currentTime - frame.seconds) < 1e-4
      ) {
        shown.current = frame.seconds;
        wanted.current = false;
        setLive(false);
        callbacks.current.onFrame(frame);
      }
    } catch (e) {
      if (alive.current)
        setError(
          e instanceof Error ? e.message : "Frame capture failed · Try again",
        );
    } finally {
      capturingRef.current = false;
      if (alive.current) setCapturing(false);
      const next = queued.current;
      queued.current = null;
      if (next && alive.current && element.current === video)
        travel.current(next.seconds, next.open);
    }
  }, []);
  // Freeze the current picture once the player has rested on it
  const rest = useCallback(() => {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const video = element.current;
      if (
        !video ||
        !(autoRef.current || wanted.current) ||
        !video.paused ||
        video.seeking ||
        (shown.current !== null &&
          Math.abs(shown.current - video.currentTime) < 1e-4)
      )
        return;
      if (capturingRef.current) rest();
      else void capture(false);
    }, SETTLE_MS);
  }, [capture]);
  useEffect(() => {
    alive.current = !!file;
    shown.current = null;
    wanted.current = false;
    queued.current = null;
    deltas.current = [];
    setReady(false);
    setLive(true);
    setSeeking(false);
    setPlaying(false);
    setPosition(0);
    setDuration(0);
    durationRef.current = 0;
    setStep(VIDEO_STEP);
    setError("");
    const video = element.current;
    if (!file || !video) return;
    const url = URL.createObjectURL(file);
    video.src = url;
    video.playbackRate = rate;
    video.loop = loop;
    const timeout = setTimeout(() => {
      if (video.readyState < 2 && alive.current)
        setError(
          "The video could not decode · Try an MP4 with H264 video or a supported WebM",
        );
    }, 20000);
    const hidden = () => {
      if (document.hidden) video.pause();
      else rest();
    };
    document.addEventListener("visibilitychange", hidden);
    // Presented frame times reveal the real frame spacing of this clip
    let handle = 0;
    let last = -1;
    const watch = (_: number, meta: VideoFrameCallbackMetadata) => {
      if (last >= 0 && !video.paused && meta.mediaTime > last) {
        deltas.current = [...deltas.current.slice(-40), meta.mediaTime - last];
        if (deltas.current.length >= 8) setStep(frameStep(deltas.current));
      }
      last = meta.mediaTime;
      handle = video.requestVideoFrameCallback(watch);
    };
    if ("requestVideoFrameCallback" in video)
      handle = video.requestVideoFrameCallback(watch);
    return () => {
      alive.current = false;
      clearTimeout(timeout);
      clearTimeout(settle.current);
      document.removeEventListener("visibilitychange", hidden);
      if ("cancelVideoFrameCallback" in video)
        video.cancelVideoFrameCallback(handle);
      video.pause();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  useEffect(() => {
    if (!active) {
      clearTimeout(settle.current);
      element.current?.pause();
    } else if (file) rest();
  }, [active, file, rest]);
  const sync = () => {
    if (element.current && alive.current)
      setPosition(element.current.currentTime);
  };
  const metadata = () => {
    const video = element.current;
    if (!video || !alive.current) return false;
    try {
      validateVideoMetadata(
        video.videoWidth,
        video.videoHeight,
        video.duration,
      );
      durationRef.current = video.duration;
      setDuration(video.duration);
      setError("");
      return true;
    } catch (e) {
      video.pause();
      setReady(false);
      setError((e as Error).message);
      return false;
    }
  };
  travel.current = (seconds, open) => {
    const video = element.current,
      value = seekTime(seconds, durationRef.current);
    if (!video || value === null) return;
    if (capturingRef.current) {
      queued.current = { seconds, open };
      return;
    }
    wanted.current = open;
    video.pause();
    if (Math.abs(video.currentTime - value) > 0.00001) {
      goLive();
      setSeeking(true);
      video.currentTime = value;
      setPosition(value);
    } else rest();
  };
  return {
    element,
    live,
    ready,
    seeking,
    capturing,
    playing,
    position,
    duration,
    step,
    rate,
    loop,
    auto,
    error,
    toggle: () => {
      const video = element.current;
      if (!video || !ready || !activeRef.current) return;
      if (!video.paused) {
        video.pause();
        return;
      }
      void video.play().catch(() => {
        if (alive.current)
          setError(
            "Playback could not start · Choose another moment or reopen the video",
          );
      });
    },
    seek: (seconds) => travel.current(seconds, false),
    open: (seconds) => travel.current(seconds, true),
    setRate: (value) => {
      setRateState(value);
      if (element.current) element.current.playbackRate = value;
    },
    setLoop: (value) => {
      setLoopState(value);
      if (element.current) element.current.loop = value;
    },
    setAuto: (value) => {
      setAutoState(value);
      autoRef.current = value;
      if (value) rest();
    },
    inspect: () => {
      clearTimeout(settle.current);
      element.current?.pause();
      void capture(false);
    },
    download: () => void capture(true),
    handlers: {
      onLoadedMetadata: () => void metadata(),
      onLoadedData: () => {
        if (!metadata()) return;
        setReady(true);
        sync();
        rest();
      },
      onError: () => {
        if (!alive.current || !element.current?.getAttribute("src")) return;
        setReady(false);
        setError(
          "This video cannot decode in your browser · Try an MP4 with H264 video or a supported WebM",
        );
      },
      onTimeUpdate: sync,
      onSeeking: () => setSeeking(true),
      onSeeked: () => {
        setSeeking(false);
        sync();
        if (element.current?.paused) rest();
      },
      onPlay: () => {
        if (!activeRef.current || document.hidden) element.current?.pause();
        else {
          wanted.current = false;
          goLive();
          setPlaying(true);
        }
      },
      onPause: () => {
        setPlaying(false);
        sync();
        rest();
      },
      onEnded: () => {
        setPlaying(false);
        sync();
        rest();
      },
    },
  };
}

export function VideoTransport({
  deck,
  moments,
  current,
  onMoment,
  onClose,
}: {
  deck: VideoDeckState;
  moments: DeckMoment[];
  current: string | null;
  onMoment: (moment: DeckMoment) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null),
    // The text stands still while the field has focus, so a selection survives
    [held, setHeld] = useState<string | null>(null),
    cancelled = useRef(false),
    off = !deck.ready || deck.capturing;
  const commit = () => {
    const value = draft;
    setDraft(null);
    setHeld(null);
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (value?.trim() && Number.isFinite(Number(value)))
      deck.seek(Number(value));
  };
  const keys = (e: KeyboardEvent) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement
    )
      return;
    if (e.key === ",") deck.seek(deck.position - deck.step);
    else if (e.key === ".") deck.seek(deck.position + deck.step);
    else return;
    e.preventDefault();
  };
  return (
    <div
      className="ff-transport"
      role="group"
      aria-label="Video controls"
      onKeyDown={keys}
    >
      <button
        className="ff-play"
        disabled={off}
        onClick={deck.toggle}
        aria-label={deck.playing ? "Pause and inspect" : "Play video"}
      >
        {deck.playing ? <Pause size={16} /> : <Play size={16} />}
        <span>{deck.playing ? "Pause & inspect" : "Play"}</span>
      </button>
      <button
        aria-label="Previous frame"
        title="Previous frame ( , )"
        disabled={off || deck.position <= 0}
        onClick={() => deck.seek(deck.position - deck.step)}
      >
        <ChevronLeft size={16} />
      </button>
      <button
        aria-label="Next frame"
        title="Next frame ( . )"
        disabled={off || deck.position >= deck.duration - deck.step}
        onClick={() => deck.seek(deck.position + deck.step)}
      >
        <ChevronRight size={16} />
      </button>
      <div className="ff-scrub">
        <input
          type="range"
          aria-label="Video moment"
          aria-valuetext={videoTime(deck.position)}
          min={0}
          max={deck.duration || 1}
          step={0.001}
          value={deck.position}
          disabled={!deck.ready}
          onChange={(e) => deck.seek(Number(e.target.value))}
        />
        {deck.duration
          ? moments.map((m) => (
              <button
                key={m.key}
                className="ff-moment"
                data-reviewed={m.reviewed}
                aria-current={
                  m.key === current && !deck.live ? "true" : undefined
                }
                aria-label={`Inspected moment ${videoTime(m.seconds)}${m.reviewed ? " · Reviewed" : ""}`}
                title={`Back to ${videoTime(m.seconds)}`}
                style={{ left: `${(m.seconds / deck.duration) * 100}%` }}
                onClick={() => onMoment(m)}
              />
            ))
          : null}
      </div>
      <label className="ff-seconds">
        <input
          type="number"
          aria-label="Video moment in seconds"
          min={0}
          max={deck.duration}
          step={0.01}
          value={draft ?? held ?? deck.position.toFixed(2)}
          disabled={!deck.ready}
          onFocus={(e) => {
            setHeld(e.currentTarget.value);
            deck.element.current?.pause();
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              cancelled.current = draft !== null;
              e.currentTarget.blur();
            }
          }}
        />
        <span>/ {videoTime(deck.duration)}</span>
      </label>
      <select
        aria-label="Video playback speed"
        value={deck.rate}
        disabled={!deck.ready}
        onChange={(e) => deck.setRate(Number(e.target.value))}
      >
        {[0.1, 0.25, 0.5, 1, 2].map((r) => (
          <option key={r} value={r}>
            {r}×
          </option>
        ))}
      </select>
      <button
        aria-label="Loop video"
        title="Loop video"
        aria-pressed={deck.loop}
        disabled={!deck.ready}
        onClick={() => deck.setLoop(!deck.loop)}
      >
        <Repeat size={14} />
      </button>
      <label
        className="ff-auto"
        title="Freeze and inspect the court every time the video stops"
      >
        <input
          type="checkbox"
          checked={deck.auto}
          onChange={(e) => deck.setAuto(e.target.checked)}
        />
        Auto-inspect
      </label>
      {!deck.auto ? (
        <button
          disabled={off || deck.seeking || !deck.live}
          onClick={deck.inspect}
        >
          <ScanLine size={15} /> Inspect this frame
        </button>
      ) : null}
      <button
        aria-label="Download frame JPEG"
        title="Download this frame as a JPEG"
        disabled={off || deck.seeking || deck.playing}
        onClick={deck.download}
      >
        <Download size={15} />
      </button>
      <button aria-label="Close video" title="Close video" onClick={onClose}>
        <X size={15} />
      </button>
    </div>
  );
}
