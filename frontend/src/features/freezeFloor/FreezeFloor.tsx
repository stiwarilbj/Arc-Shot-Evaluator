import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowLeftRight,
  Camera,
  Video,
  Upload,
  Crosshair,
  Ruler,
  ScanLine,
  Undo2,
  Redo2,
  Save,
  Download,
  Plus,
  Trash2,
  X,
  LoaderCircle,
  Check,
  Magnet,
  Sparkles,
} from "lucide-react";
import { FloorScene } from "./FloorScene";
import { TeamDot, TeamKey } from "./TeamKey";
import {
  byTeam,
  joinColors,
  sidesAgainst,
  swapSides,
  TEAM_NAMES,
  teamSummary,
} from "./teamList.ts";
import type { Team, TeamColors } from "./teams.ts";
import { loadPlayerLabels, savePlayerLabels } from "./playerLabels.ts";
import {
  alignProject,
  anchorLabel,
  landmarksFor,
  measure,
  project,
  readFloor,
  supported,
  inCourt,
  findContactAt,
  sameMeasurementLocation,
  findExistingMeasurement,
  measurementPointSupport,
} from "./geometry.ts";
import {
  id,
  nextContactLabel,
  newProject,
  type FloorProject,
  type Point,
  type StoredProject,
  type Anchor,
  type Contact,
  FLOOR_POINT,
  validResponse,
} from "./types.ts";
import { COURTS, COURT_TYPES, isCourtType, type CourtType } from "./courts.ts";
import { snapAnchors } from "./autoAnchors.ts";
import { normalizeImage } from "./images.ts";
import {
  deleteProject,
  getProject,
  listProjects,
  ProjectConflictError,
  projectRevision,
  saveProject,
  type UnavailableProject,
} from "./storage.ts";
import { analyzePhoto, releaseAnalysis } from "./inference.ts";
import { mergeContactProposals } from "./contactProposals.ts";
import { hasProjectChanges } from "./projectChanges.ts";
import { UnsavedPhotoDialog } from "./UnsavedPhotoDialog";
import { SAMPLES, type Sample } from "./samples.ts";
import {
  VIDEO_SAMPLES,
  readSampleVideo,
  type VideoSample,
} from "./videoSamples.ts";
import { useVideoDeck, VideoTransport, type DeckMoment } from "./VideoDeck";
import { validateVideoFile, videoTime, type CapturedFrame } from "./video.ts";
import "./freeze-floor.css";
type Mode = "inspect" | "measure" | "anchor" | "contact";
type History = {
  past: FloorProject[];
  present: FloorProject;
  future: FloorProject[];
};
type PhotoReplacement = { run: () => void | Promise<void>; name: string };
type Baseline = { revision: string | null; project: FloorProject | null };
type BaselineKind = "sample" | "unsaved" | "saved";
// One paused picture of the open video with everything done to it so far
type Moment = {
  seconds: number;
  history: History;
  image: Blob;
  stored: Baseline;
  kind: BaselineKind;
  notice: string;
};
type HalfPair = { court: CourtType; sets: [Anchor[], Anchor[]] };
const MAX_MOMENTS = 40;
const momentKey = (seconds: number) => String(Math.round(seconds * 1000));
const LEVELS = {
  strong: "Strong match",
  fair: "Fair match",
  weak: "Weak match",
} as const;
function Numeric({
  label,
  value,
  min,
  max,
  step = 1,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value)),
    cancelled = useRef(false);
  const errorId = useId(),
    n = Number(draft),
    invalid = !draft.trim() || !Number.isFinite(n) || n < min || n > max;
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label>
      {label}
      <input
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (cancelled.current) {
            cancelled.current = false;
            setDraft(String(value));
            return;
          }
          if (!invalid && n !== value) onCommit(n);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            cancelled.current = true;
            setDraft(String(value));
            e.currentTarget.blur();
          }
        }}
      />
      {invalid ? (
        <span id={errorId} className="ff-coordinate-error" aria-live="polite">
          Enter a value from {min} to {max} px
        </span>
      ) : null}
    </label>
  );
}
function renamed(anchor: Anchor, landmark: string): Anchor {
  const next: Anchor = { ...anchor, landmark, origin: "manual" };
  delete next.floor;
  delete next.error;
  return next;
}
const message = (e: unknown) =>
  e instanceof Error
    ? e.message
    : "Operation could not finish · Your current photo remains available";
const clamp = (v: number) => Math.max(0, Math.min(1, v));
// A landmark moved by hand is no longer a model result
function moved<T extends Anchor | Contact>(value: T, image: Point): T {
  const next = { ...value, image };
  if ("origin" in next) {
    next.origin = "manual";
    delete next.error;
  }
  return next;
}
export default function FreezeFloor({ active }: { active: boolean }) {
  const [history, setHistory] = useState<History | null>(null),
    [image, setImage] = useState<Blob | null>(null),
    [imageUrl, setImageUrl] = useState("");
  const [mode, setMode] = useState<Mode>("inspect"),
    [check, setCheck] = useState(false),
    [coverage, setCoverage] = useState(false),
    [playerLabels, setPlayerLabels] = useState(loadPlayerLabels),
    [photoBox, setPhotoBox] = useState({ w: 0, h: 0 }),
    [chooser, setChooser] = useState(false),
    [videoChooser, setVideoChooser] = useState(false),
    [selected, setSelected] = useState<string | null>(null),
    [hovered, setHovered] = useState<string | null>(null),
    [cursor, setCursor] = useState<Point | null>(null),
    [pending, setPending] = useState<{
      image: Point;
      contactId?: string;
    } | null>(null),
    [measurementFeedback, setMeasurementFeedback] = useState<
      { kind: "same" } | { kind: "existing"; id: string } | null
    >(null),
    [landmark, setLandmark] = useState("lane-left-base");
  const [library, setLibrary] = useState<StoredProject[]>([]),
    [unavailableProjects, setUnavailableProjects] = useState<UnavailableProject[]>(
      [],
    ),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [baselineKind, setBaselineKind] = useState<BaselineKind>("unsaved"),
    [saving, setSaving] = useState(false),
    [exporting, setExporting] = useState(false),
    [inspector, setInspector] = useState(false);
  const [replacement, setReplacement] = useState<PhotoReplacement | null>(null);
  const replacementRef = useRef<PhotoReplacement | null>(null);
  const [videoSource, setVideoSource] = useState<{
    file: File;
    key: string;
    sample?: VideoSample;
  } | null>(null);
  const videoSourceRef = useRef(videoSource),
    videoInput = useRef<HTMLInputElement>(null);
  videoSourceRef.current = videoSource;
  const current = useRef<FloorProject | null>(null),
    revision = useRef(0),
    storedVersion = useRef<Baseline>({ revision: null, project: null }),
    controller = useRef<AbortController | null>(null),
    loadToken = useRef(0),
    libraryRequest = useRef(0),
    activeRef = useRef(active),
    fileInput = useRef<HTMLInputElement>(null),
    chooserButton = useRef<HTMLButtonElement>(null),
    videoChooserButton = useRef<HTMLButtonElement>(null),
    mounted = useRef(true);
  const libraryChannel = useRef<BroadcastChannel | null>(null);
  // Inspected moments live only while their video stays open
  const moments = useRef(new Map<string, Moment>()),
    openMoment = useRef<string | null>(null),
    // Which side each uniform was on in the last inspected frame
    clipTeams = useRef<TeamColors | null>(null),
    [momentList, setMomentList] = useState<DeckMoment[]>([]),
    // A court type picked by hand applies to retries and later video frames
    [courtChoice, setCourtChoice] = useState<CourtType | null>(null),
    courtChoiceRef = useRef<CourtType | null>(null),
    // Landmark sets for both baskets of a full-court picture, by picture
    [halves, setHalves] = useState<Record<string, HalfPair>>({}),
    historyRef = useRef<History | null>(null),
    imageRef = useRef<Blob | null>(null),
    kindRef = useRef<BaselineKind>("unsaved"),
    noticeRef = useRef("");
  historyRef.current = history;
  imageRef.current = image;
  kindRef.current = baselineKind;
  noticeRef.current = notice;
  courtChoiceRef.current = courtChoice;
  const gesture = useRef<{
    before: FloorProject;
    kind: "anchor" | "contact";
    id: string;
    moved: boolean;
    latest?: FloorProject;
    start: Point;
    view: "photo" | "court";
  } | null>(null);
  const p = history?.present ?? null;
  const changed = hasProjectChanges(p, storedVersion.current.project);
  const saved = baselineKind === "saved" && !changed;
  const saveStatus = saved
    ? "Saved on this device"
    : baselineKind === "sample" && !changed
      ? "Sample unchanged"
      : "Unsaved project";
  useEffect(() => {
    if (!changed && !momentList.length) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!changed && !unsavedMoments().length) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [changed, momentList]);
  current.current = p;
  activeRef.current = active;
  const alignment = useMemo(
    () => (p ? alignProject(p) : null),
    [p?.anchors, p?.reviewed, p?.width, p?.height, p?.court],
  );
  const [dragProject, setDragProject] = useState<FloorProject | null>(null),
    display = dragProject ?? p;
  const displayAlignment = useMemo(
    () => (display ? alignProject(display) : null),
    [
      display?.anchors,
      display?.reviewed,
      display?.width,
      display?.height,
      display?.court,
    ],
  );
  const deck = useVideoDeck({
    file: videoSource?.file ?? null,
    active: active && !videoChooser && !chooser && !replacement,
    onLive: leaveMoment,
    onFrame: (frame) => {
      const source = videoSourceRef.current;
      if (source) inspectFrame(frame, source.key);
    },
  });
  // The moving picture covers the last still, so nothing on it can be edited
  const live = !!videoSource && deck.live;
  function stop() {
    controller.current?.abort();
    controller.current = null;
    setBusy("");
  }
  function cancelReplacement() {
    replacementRef.current = null;
    setReplacement(null);
  }
  // Every unsaved correction that opening something else would drop
  function unsavedMoments() {
    keepMoment();
    return [...moments.current].filter(
      ([key, m]) =>
        key !== openMoment.current &&
        hasProjectChanges(m.history.present, m.stored.project),
    );
  }
  function requestReplacement(name: string, run: PhotoReplacement["run"]) {
    if (!activeRef.current || replacementRef.current) return;
    if (
      !hasProjectChanges(current.current, storedVersion.current.project) &&
      !unsavedMoments().length
    ) {
      void run();
      return;
    }
    stop();
    setError("");
    const request = { name, run };
    replacementRef.current = request;
    setReplacement(request);
  }
  async function confirmReplacement(saveFirst: boolean) {
    const request = replacementRef.current;
    if (!request || (saveFirst && saving)) return;
    if (saveFirst) {
      if (
        hasProjectChanges(current.current, storedVersion.current.project) &&
        !(await save())
      )
        return;
      if (!(await saveMoments())) return;
    }
    if (replacementRef.current !== request || !mounted.current || !activeRef.current)
      return;
    cancelReplacement();
    void request.run();
  }
  async function saveMoments() {
    setSaving(true);
    try {
      for (const [, m] of unsavedMoments()) {
        const value = {
          ...m.history.present,
          updatedAt: new Date().toISOString(),
        };
        m.stored = {
          revision: await saveProject(
            { project: value, image: m.image },
            m.stored.revision,
          ),
          project: value,
        };
        m.kind = "saved";
        announceLibraryChange();
      }
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setSaving(false);
      void refresh();
    }
  }
  function listMoments() {
    setMomentList(
      [...moments.current]
        .map(([key, m]) => ({
          key,
          seconds: m.seconds,
          reviewed: m.history.present.reviewed,
        }))
        .sort((a, b) => a.seconds - b.seconds),
    );
  }
  function keepMoment() {
    const key = openMoment.current,
      value = historyRef.current,
      picture = imageRef.current;
    if (!key || !value || !picture || !value.present.videoFrame) return;
    clipTeams.current = value.present.teamColors ?? clipTeams.current;
    moments.current.set(key, {
      seconds: value.present.videoFrame.seconds,
      history: value,
      image: picture,
      stored: storedVersion.current,
      kind: kindRef.current,
      notice: noticeRef.current,
    });
    // Forget the oldest untouched stills first · Corrections are never dropped
    for (const [old, m] of moments.current) {
      if (moments.current.size <= MAX_MOMENTS) break;
      if (old !== key && !hasProjectChanges(m.history.present, m.stored.project))
        moments.current.delete(old);
    }
    listMoments();
  }
  function forgetMoments() {
    moments.current.clear();
    openMoment.current = null;
    clipTeams.current = null;
    setMomentList([]);
  }
  function leaveMoment() {
    stop();
    keepMoment();
    openMoment.current = null;
    setPending(null);
    setMeasurementFeedback(null);
    setCursor(null);
    setHovered(null);
    setDragProject(null);
    gesture.current = null;
  }
  function closeVideo() {
    const others = unsavedMoments().length;
    if (
      others &&
      !window.confirm(
        `${others} other inspected frame${others === 1 ? " has" : "s have"} unsaved corrections · Close the video and discard ${others === 1 ? "it" : "them"}?`,
      )
    )
      return;
    setVideoSource(null);
    forgetMoments();
  }
  function beginImageLoad() {
    stop();
    const token = ++loadToken.current;
    const c = new AbortController();
    controller.current = c;
    return {
      c,
      isCurrent: () =>
        !c.signal.aborted &&
        controller.current === c &&
        token === loadToken.current &&
        mounted.current,
    };
  }
  function commit(next: FloorProject) {
    const before = current.current;
    if (before && !hasProjectChanges(next, before)) return;
    stop();
    setMeasurementFeedback(null);
    revision.current++;
    if (
      pending?.contactId &&
      !next.contacts.some((c) => c.id === pending.contactId)
    )
      setPending(null);
    if (
      selected &&
      ![...next.anchors, ...next.contacts].some((v) => v.id === selected)
    )
      setSelected(null);
    setHistory((h) =>
      h
        ? { past: [...h.past, h.present].slice(-50), present: next, future: [] }
        : null,
    );
  }
  function update(fn: (p: FloorProject) => FloorProject) {
    if (current.current) commit(fn(current.current));
  }
  function swapTeams() {
    update((p) => ({ ...p, ...swapSides(p) }));
  }
  function undo() {
    stop();
    setMeasurementFeedback(null);
    setDragProject(null);
    gesture.current = null;
    revision.current++;
    setHistory((h) =>
      h && h.past.length
        ? {
            past: h.past.slice(0, -1),
            present: h.past.at(-1)!,
            future: [h.present, ...h.future].slice(0, 50),
          }
        : h,
    );
    setPending(null);
  }
  function redo() {
    stop();
    setMeasurementFeedback(null);
    setDragProject(null);
    gesture.current = null;
    revision.current++;
    setHistory((h) =>
      h && h.future.length
        ? {
            past: [...h.past, h.present].slice(-50),
            present: h.future[0],
            future: h.future.slice(1),
          }
        : h,
    );
    setPending(null);
  }
  useEffect(() => {
    if (
      p &&
      selected &&
      ![...p.anchors, ...p.contacts].some((v) => v.id === selected)
    )
      setSelected(null);
  }, [p, selected]);
  async function refresh() {
    const request = ++libraryRequest.current;
    try {
      const v = await listProjects();
      if (mounted.current && request === libraryRequest.current) {
        setLibrary(v.projects);
        setUnavailableProjects(v.unavailable);
      }
    } catch (e) {
      if (mounted.current && request === libraryRequest.current)
        setNotice(message(e));
    }
  }
  function announceLibraryChange() {
    try {
      libraryChannel.current?.postMessage({ type: "library-changed", version: 1 });
    } catch {
      // The completed storage transaction remains authoritative if broadcasting is unavailable
    }
  }
  useEffect(() => {
    mounted.current = true;
    void refresh();
    let channel: BroadcastChannel | null = null,
      receive: ((event: MessageEvent<unknown>) => void) | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel("arc-freeze-floor-library-v1");
        libraryChannel.current = channel;
        receive = (event) => {
          const data = event.data;
          if (
            data &&
            typeof data === "object" &&
            (data as { type?: unknown }).type === "library-changed" &&
            (data as { version?: unknown }).version === 1
          )
            void refresh();
        };
        channel.addEventListener("message", receive);
      }
    } catch {
      if (channel && receive) channel.removeEventListener("message", receive);
      channel?.close();
      channel = null;
      receive = null;
      libraryChannel.current = null;
    }
    return () => {
      mounted.current = false;
      replacementRef.current = null;
      if (channel && receive) channel.removeEventListener("message", receive);
      channel?.close();
      if (libraryChannel.current === channel) libraryChannel.current = null;
      libraryRequest.current++;
      controller.current?.abort();
      controller.current = null;
      releaseAnalysis();
      loadToken.current++;
    };
  }, []);
  useEffect(() => {
    if (!image) {
      setImageUrl("");
      return;
    }
    const url = URL.createObjectURL(image);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  useEffect(() => {
    if (!active) {
      stop();
      releaseAnalysis();
      cancelReplacement();
      setPending(null);
      setMeasurementFeedback(null);
      setCursor(null);
      setDragProject(null);
      gesture.current = null;
    }
    const hidden = () => {
      if (document.hidden) {
        stop();
        cancelReplacement();
        setDragProject(null);
        gesture.current = null;
      }
    };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, [active]);
  useEffect(() => {
    void loadSample(SAMPLES[0], true);
    return () => {
      loadToken.current++;
    };
  }, []);
  function install(
    project: FloorProject,
    blob: Blob,
    savedRevision: string | null = null,
    sample = false,
    first = false,
  ) {
    stop();
    revision.current++;
    const opened = { past: [], present: project, future: [] };
    setHistory(opened);
    historyRef.current = opened;
    imageRef.current = blob;
    current.current = project;
    storedVersion.current = { revision: savedRevision, project };
    setImage(blob);
    setSelected(null);
    setPending(null);
    setMeasurementFeedback(null);
    setCursor(null);
    setDragProject(null);
    gesture.current = null;
    setMode("inspect");
    setBaselineKind(savedRevision !== null ? "saved" : sample ? "sample" : "unsaved");
    // The starting photo arrives by itself · A panel opened meanwhile stays open
    if (!first) {
      setChooser(false);
      setVideoChooser(false);
    }
    setError("");
    setCheck(false);
  }
  async function loadSample(sample: Sample, first = false) {
    setVideoChooser(false);
    setVideoSource(null);
    forgetMoments();
    setCourtChoice(null);
    const { c, isCurrent } = beginImageLoad();
    setBusy("Opening photograph");
    setError("");
    try {
      const r = await fetch(
        `${import.meta.env.BASE_URL}freeze-floor/${sample.file}`,
        { signal: c.signal },
      );
      if (!isCurrent()) return;
      if (!r.ok)
        throw Error("Sample photograph could not load · Upload your own image");
      const blob = await r.blob();
      if (!isCurrent()) return;
      const normalized = await normalizeImage(blob, {
        signal: c.signal,
        isCurrent,
      });
      if (!isCurrent()) return;
      const next = {
        ...newProject(normalized.width, normalized.height, sample.name),
        anchors: structuredClone(sample.anchors),
        contacts: structuredClone(sample.contacts),
        ...(sample.court ? { court: sample.court } : {}),
        attribution: sample.attribution,
        reviewed: sample.anchors.length >= 4,
      };
      controller.current = null;
      install(next, normalized.blob, null, true, first);
      setNotice(sample.note);
    } catch (e) {
      if (isCurrent()) setError(message(e));
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setBusy("");
      }
    }
  }
  async function openSaved(selected: StoredProject) {
    setVideoChooser(false);
    setVideoSource(null);
    forgetMoments();
    setCourtChoice(null);
    const { c, isCurrent } = beginImageLoad();
    setBusy("Checking saved image");
    try {
      // Save-before-open may have just replaced this library card's revision
      const s = await getProject(selected.project.id);
      if (!isCurrent()) return;
      if (!s)
        throw Error("Saved project is unavailable · Your current photograph remains open");
      controller.current = null;
      install(s.project, s.image, projectRevision(s));
      setNotice("Opened private saved project");
    } catch (e) {
      if (isCurrent()) setError(message(e));
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setBusy("");
      }
    }
  }
  async function upload(file: File) {
    setVideoChooser(false);
    setVideoSource(null);
    forgetMoments();
    setCourtChoice(null);
    const { c, isCurrent } = beginImageLoad();
    setBusy("Checking image dimensions and orientation");
    setError("");
    try {
      const n = await normalizeImage(file, { signal: c.signal, isCurrent });
      if (!isCurrent()) return;
      const next = newProject(
        n.width,
        n.height,
        file.name.replace(/\.[^.]+$/, "") || "My photo",
      );
      controller.current = null;
      install(next, n.blob);
      setNotice(
        "Your image stays on this device · Looking for the court and players",
      );
      if (activeRef.current && !document.hidden)
        void runInference(next, n.blob);
    } catch (e) {
      if (isCurrent()) setError(message(e));
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setBusy("");
      }
    }
  }
  async function loadVideoSample(sample: VideoSample) {
    stop();
    const token = ++loadToken.current;
    const c = new AbortController();
    controller.current = c;
    setBusy("Opening example video");
    setError("");
    try {
      const file = await readSampleVideo(
        sample,
        import.meta.env.BASE_URL,
        c.signal,
      );
      if (
        c.signal.aborted ||
        token !== loadToken.current ||
        !mounted.current ||
        !activeRef.current ||
        document.hidden
      )
        return;
      requestReplacement(sample.name, () => chooseVideo(file, sample));
    } catch (e) {
      if (
        !c.signal.aborted &&
        controller.current === c &&
        token === loadToken.current
      )
        setError(message(e));
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setBusy("");
      }
    }
  }
  function chooseVideo(file: File, sample?: VideoSample) {
    try {
      validateVideoFile(file);
      stop();
      loadToken.current++;
      setError("");
      forgetMoments();
      setCourtChoice(null);
      setPending(null);
      setMode("inspect");
      // The stage needs a project even when no photograph has loaded yet
      if (!current.current)
        setHistory({
          past: [],
          present: newProject(1280, 720, "Video"),
          future: [],
        });
      setVideoSource({ file, key: id(), sample });
      setVideoChooser(false);
      setChooser(false);
      setNotice(
        `${sample ? `${sample.note} · ` : ""}Play the video and pause anywhere to inspect that frame · Your video stays on this device`,
      );
    } catch (e) {
      setError(message(e));
    }
  }
  function inspectFrame(frame: CapturedFrame, sourceKey: string) {
    const source = videoSourceRef.current;
    if (
      !source ||
      source.key !== sourceKey ||
      !activeRef.current ||
      document.hidden
    )
      return;
    const key = momentKey(frame.seconds),
      known = moments.current.get(key),
      last = current.current;
    loadToken.current++;
    if (known) {
      stop();
      revision.current++;
      setHistory(known.history);
      historyRef.current = known.history;
      current.current = known.history.present;
      storedVersion.current = known.stored;
      setImage(known.image);
      imageRef.current = known.image;
      setBaselineKind(known.kind);
      setNotice(known.notice);
      setSelected(null);
      setError("");
      openMoment.current = key;
      return;
    }
    const next: FloorProject = {
      ...newProject(
        frame.width,
        frame.height,
        `${source.sample?.name ?? source.file.name.replace(/\.[^.]+$/, "")} · ${videoTime(frame.seconds)}`,
      ),
      videoFrame: { seconds: frame.seconds, duration: frame.duration },
      ...(source.sample ? { attribution: source.sample.attribution } : {}),
      // Display choices carry across frames · Landmarks and players never do
      ...(last
        ? { units: last.units, regions: { ...last.regions } }
        : {}),
      ...(courtChoiceRef.current ? { court: courtChoiceRef.current } : {}),
    };
    const keepMode = mode;
    install(next, frame.blob);
    setMode(keepMode === "measure" ? "measure" : "inspect");
    openMoment.current = key;
    setCheck(true);
    keepMoment();
    setNotice("Inspecting this frame");
    void runInference(next, frame.blob);
  }
  // One clip shows one court · Its other inspected frames settle close calls
  function clipCourt(): CourtType | undefined {
    const votes = new Map<CourtType, number>();
    for (const [key, m] of moments.current) {
      const { court, recognition, reviewed } = m.history.present;
      if (key === openMoment.current || !court || (!recognition && !reviewed))
        continue;
      const weight = reviewed ? 3 : recognition!.level === "weak" ? 0 : 1;
      if (weight) votes.set(court, (votes.get(court) ?? 0) + weight);
    }
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
  }
  async function runInference(
    projectValue = current.current,
    blob = imageRef.current,
    choice = courtChoiceRef.current,
  ) {
    if (!projectValue || !blob || !activeRef.current || document.hidden) return;
    stop();
    setError("");
    const c = new AbortController();
    controller.current = c;
    const rev = revision.current;
    setBusy("Starting private image analysis");
    try {
      const result = await analyzePhoto(
        blob,
        projectValue.imageId,
        rev,
        c.signal,
        (s) => {
          if (controller.current === c) setBusy(s);
        },
        choice ?? undefined,
        projectValue.videoFrame && !choice ? clipCourt() : undefined,
      );
      if (
        c.signal.aborted ||
        current.current?.imageId !== projectValue.imageId ||
        revision.current !== rev
      )
        return;
      if (
        !validResponse(result) ||
        result.type !== "result" ||
        result.imageId !== projectValue.imageId ||
        result.revision !== rev
      )
        throw new Error(
          "Image worker returned invalid predictions · No project changes were applied",
        );
      // Landmarks placed or moved by hand always win · Enough of them means the
      // person has already aligned this photo, so the search only adds players
      const kept = projectValue.anchors.filter((a) => a.origin !== "model"),
        mine = kept.filter((a) => a.enabled).length >= 4,
        taken = new Set(kept.map((a) => a.landmark)),
        found = mine
          ? []
          : result.anchors
              .filter(
                (a) => a.landmark === FLOOR_POINT || !taken.has(a.landmark),
              )
              .slice(0, 64 - kept.length),
        anchors = mine ? projectValue.anchors : [...kept, ...found];
      // A swap by hand holds for later searches and the clip's next frames
      const earlier =
          projectValue.teamColors ??
          (projectValue.videoFrame ? clipTeams.current : null),
        facing = sidesAgainst(result.teamColors, earlier),
        sides = facing === "swapped" ? swapSides(result) : result,
        merged = mergeContactProposals(
          projectValue.contacts,
          sides.contacts,
          projectValue,
          !!facing,
        );
      const next: FloorProject = {
        ...projectValue,
        anchors,
        contacts: merged.contacts,
        reviewed: mine ? projectValue.reviewed : false,
      };
      if (sides.teamColors)
        next.teamColors = joinColors(
          projectValue.teamColors,
          (merged.swapped ? swapSides(sides) : sides).teamColors,
        );
      if (!mine) {
        if (result.court) next.court = result.court;
        if (found.length && result.recognition)
          next.recognition = result.recognition;
        else delete next.recognition;
      }
      setHalves(({ [projectValue.imageId]: _, ...rest }) =>
        found.length && !kept.length && result.court && result.otherHalf
          ? {
              ...rest,
              [projectValue.imageId]: {
                court: result.court,
                sets: [found, result.otherHalf],
              },
            }
          : rest,
      );
      controller.current = null;
      setBusy("");
      // A saved frame keeps its stored revision, or its next save would conflict
      const fresh =
        !!projectValue.videoFrame &&
        openMoment.current !== null &&
        storedVersion.current.revision === null &&
        !hasProjectChanges(projectValue, storedVersion.current.project);
      commit(next);
      // Untouched automatic results can be made again, so they need no warning
      if (fresh)
        storedVersion.current = { revision: null, project: next };
      setCheck(true);
      if (!found.length && !mine) setInspector(true);
      const players = result.contacts.length;
      setNotice(
        [
          mine
            ? "Your landmarks were kept"
            : found.length && result.court
              ? `${COURTS[result.court].short} court lines found`
              : "",
          `${players} player${players === 1 ? "" : "s"} found`,
          teamSummary(next),
          ...result.warnings,
          ...merged.warnings,
          result.provider === "wasm" ? "CPU processing" : "WebGPU processing",
        ]
          .filter(Boolean)
          .join(" · "),
      );
    } catch (e) {
      if (!c.signal.aborted && controller.current === c) setError(message(e));
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setBusy("");
      }
    }
  }
  // Pull roughly placed landmarks onto the paint next to them
  async function snap() {
    const value = current.current,
      blob = imageRef.current,
      fit = alignment;
    if (!value || !blob || !fit?.h) return;
    stop();
    setError("");
    const c = new AbortController();
    controller.current = c;
    const rev = revision.current;
    setBusy("Matching the painted lines");
    try {
      const snapped = await snapAnchors(value, fit.h, blob);
      if (c.signal.aborted || revision.current !== rev) return;
      controller.current = null;
      setBusy("");
      if (!snapped) {
        setNotice(
          "No clear painted lines near this alignment · Move the landmarks closer or keep them as placed",
        );
        return;
      }
      commit({ ...value, anchors: snapped.anchors, reviewed: false });
      setCheck(true);
      setNotice(
        `Snapped to the painted lines · Typical gap ${snapped.residual.toFixed(1)} px · Check the overlay again`,
      );
    } catch (e) {
      if (!c.signal.aborted && controller.current === c) setError(message(e));
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setBusy("");
      }
    }
  }
  // Either basket of a full-court picture can be the one under inspection
  const pair = p ? halves[p.imageId] : undefined,
    otherHalf =
      p &&
      pair &&
      pair.court === (p.court ?? "nba") &&
      p.anchors.every((a) => a.origin === "model")
        ? pair.sets.find(
            (set) => !set.some((a) => p.anchors.some((q) => q.id === a.id)),
          )
        : undefined;
  function showOtherHalf() {
    if (!otherHalf) return;
    update((v) => ({ ...v, anchors: otherHalf, reviewed: false }));
    setCheck(true);
    setNotice("Showing the other half of the court · Check the overlay again");
  }
  function confirmOverlay() {
    update((p) => ({ ...p, reviewed: true }));
    setNotice(
      "Overlay review recorded · Measurements are estimates within the anchored area",
    );
  }
  function pickCourt(value: string) {
    const type = isCourtType(value) ? value : null,
      before = current.current;
    setCourtChoice(type);
    courtChoiceRef.current = type;
    if (!before || live) return;
    const manual = before.anchors.filter(
      (a) => a.origin !== "model" && a.enabled,
    ).length;
    if (type && type !== (before.court ?? "nba"))
      update((p) => {
        const next = { ...p, court: type, reviewed: false };
        delete next.recognition;
        return next;
      });
    // Automatic landmarks belong to the court they were found with
    if (manual < 4) void runInference(current.current, imageRef.current, type);
  }
  function pointFrom(
    e: PointerEvent<SVGSVGElement>,
    view: "photo" | "court",
  ): Point | null {
    const svg = e.currentTarget,
      ctm = svg.getScreenCTM();
    if (!ctm || !p) return null;
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    if (view === "photo") {
      const v = { x: q.x / p.width, y: q.y / p.height };
      return v.x >= 0 && v.x <= 1 && v.y >= 0 && v.y <= 1 ? v : null;
    }
    const v = { x: q.x - 2, y: q.y - 2 };
    if (!inCourt(v, p.court) || !alignment?.h) return null;
    const r = project(alignment.h, v);
    return r && r.x >= 0 && r.x <= 1 && r.y >= 0 && r.y <= 1 ? r : null;
  }
  function hitAt(v: Point, view: "photo" | "court") {
    return p && alignment ? findContactAt(p, alignment, v, view) : null;
  }
  function placePoint(v: Point, view: "photo" | "court") {
    if (!p) return;
    if (mode === "anchor") {
      if (view !== "photo") return;
      if (p.anchors.length >= 64) {
        setError("A photo supports up to 64 anchors");
        return;
      }
      if (p.anchors.some((a) => a.landmark === landmark && a.enabled)) {
        setError(
          "That landmark already has an active anchor · Move it or choose another landmark",
        );
        return;
      }
      const anchor: Anchor = {
        id: id(),
        landmark,
        image: v,
        enabled: true,
        origin: "manual",
        confidence: 1,
      };
      update((p) => ({
        ...p,
        anchors: [...p.anchors, anchor],
        reviewed: false,
      }));
      setSelected(anchor.id);
      setMode("inspect");
      return;
    }
    if (mode === "contact") {
      if (p.contacts.length >= 40) {
        setError("Remove a contact before adding another · Limit 40");
        return;
      }
      const c: Contact = {
        id: id(),
        label: nextContactLabel(p.contacts),
        image: v,
        status: "uncertain",
      };
      update((p) => ({ ...p, contacts: [...p.contacts, c] }));
      setSelected(c.id);
      setMode("inspect");
      setInspector(true);
      return;
    }
    if (mode === "measure") {
      setError("");
      setMeasurementFeedback(null);
      const contact = hitAt(v, view);
      const endpoint = contact
        ? { image: contact.image, contactId: contact.id }
        : { image: v };
      if (!pending) {
        setPending(endpoint);
        return;
      }
      if (sameMeasurementLocation(p, pending, endpoint)) {
        setMeasurementFeedback({ kind: "same" });
        return;
      }
      const existing = findExistingMeasurement(p, pending, endpoint);
      if (existing) {
        setMeasurementFeedback({ kind: "existing", id: existing.id });
        setPending(null);
        return;
      }
      if (p.measurements.length >= 20) {
        setError("Remove a distance before adding another · Limit 20");
        return;
      }
      update((p) => ({
        ...p,
        measurements: [
          ...p.measurements,
          { id: id(), a: pending, b: endpoint },
        ],
      }));
      setPending(null);
      return;
    }
  }
  function down(e: PointerEvent<SVGSVGElement>, view: "photo" | "court") {
    if (e.button !== 0 || !p || live) return;
    const v = pointFrom(e, view);
    if (!v) return;
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    setCursor(v);
    if (mode !== "inspect") {
      placePoint(v, view);
      return;
    }
    const anchor =
      check && view === "photo"
        ? p.anchors.find(
            (a) =>
              Math.hypot(
                (a.image.x - v.x) * p.width,
                (a.image.y - v.y) * p.height,
              ) <
              Math.max(p.width, p.height) * 0.016,
          )
        : undefined;
    const contact = anchor ? null : hitAt(v, view);
    if (anchor || contact) {
      stop();
      revision.current++;
      const target = anchor ?? contact!;
      setSelected(target.id);
      setInspector(true);
      gesture.current = {
        before: p,
        kind: anchor ? "anchor" : "contact",
        id: target.id,
        moved: false,
        start: v,
        view,
      };
    } else setSelected(null);
  }
  function move(e: PointerEvent<SVGSVGElement>, view: "photo" | "court") {
    const v = pointFrom(e, view);
    if (!v) return;
    const hit = hitAt(v, view);
    setCursor(hit?.image ?? v);
    setHovered(hit?.id ?? null);
    const g = gesture.current;
    if (!g || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = v.x - g.start.x,
      dy = v.y - g.start.y;
    if (!g.moved && Math.hypot(dx * p!.width, dy * p!.height) < 3) return;
    g.moved = true;
    const list = g.kind === "anchor" ? "anchors" : "contacts",
      next = {
        ...g.before,
        [list]: g.before[list].map((a) =>
          a.id === g.id
            ? moved(a, { x: clamp(a.image.x + dx), y: clamp(a.image.y + dy) })
            : a,
        ),
        reviewed: g.kind === "anchor" ? false : g.before.reviewed,
      };
    g.latest = next;
    setDragProject(next);
  }
  function up() {
    const g = gesture.current;
    if (g?.moved && g.latest) commit(g.latest);
    gesture.current = null;
    setDragProject(null);
  }
  function cancelGesture() {
    gesture.current = null;
    setDragProject(null);
    setPending(null);
    setMeasurementFeedback(null);
    if (mode === "contact" || mode === "anchor") setMode("inspect");
  }
  function key(e: KeyboardEvent<SVGSVGElement>, view: "photo" | "court") {
    if (e.key === "Escape") {
      cancelGesture();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
      return;
    }
    if (!p) return;
    const selectedAnchor = p.anchors.find((a) => a.id === selected);
    const selectedContact = p.contacts.find((c) => c.id === selected);
    // Overhead interaction needs a usable projection, just like pointer input.
    if (view === "court" && (!alignment?.h || !alignment.inverse)) return;
    if ((e.key === "Enter" || e.key === " ") && mode !== "inspect") {
      e.preventDefault();
      const v =
        cursor ??
        selectedContact?.image ??
        (view === "court"
          ? project(alignment!.h!, { x: 25, y: 23.5 })
          : { x: 0.5, y: 0.5 });
      if (!v || v.x < 0 || v.x > 1 || v.y < 0 || v.y > 1) return;
      if (view === "court") {
        const floor = project(alignment!.inverse!, v);
        if (!floor || !inCourt(floor, p.court)) return;
      }
      setCursor(v);
      placePoint(v, view);
      return;
    }
    const delta: { [key: string]: Point } = {
      ArrowLeft: { x: -1, y: 0 },
      ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 },
      ArrowDown: { x: 0, y: 1 },
    };
    if (!delta[e.key]) return;
    e.preventDefault();
    if (
      view === "court" &&
      (mode === "anchor" || (mode === "inspect" && selectedAnchor))
    )
      return;
    const d = delta[e.key],
      factor = e.shiftKey ? 10 : 1;
    const target =
      mode === "inspect" ? (selectedAnchor ?? selectedContact) : undefined;
    const v =
      target?.image ??
      cursor ??
      (view === "court"
        ? project(alignment!.h!, { x: 25, y: 23.5 })
        : { x: 0.5, y: 0.5 });
    if (!v) return;
    let next: Point | null;
    if (view === "court") {
      const floor = project(alignment!.inverse!, v);
      if (!floor) return;
      next = project(alignment!.h!, {
        x: Math.max(
          25 - COURTS[alignment!.court].width / 2,
          Math.min(
            25 + COURTS[alignment!.court].width / 2,
            floor.x + d.x * factor * 0.1,
          ),
        ),
        y: Math.max(
          0,
          Math.min(
            COURTS[alignment!.court].length,
            floor.y + d.y * factor * 0.1,
          ),
        ),
      });
      if (!next || next.x < 0 || next.x > 1 || next.y < 0 || next.y > 1) return;
    } else {
      next = {
        x: clamp(v.x + (d.x * factor) / p.width),
        y: clamp(v.y + (d.y * factor) / p.height),
      };
    }
    setCursor(next);
    if (!target) return;
    const point = next;
    update((p) => ({
      ...p,
      anchors: p.anchors.map((a) =>
        a.id === target.id ? moved(a, point) : a,
      ),
      contacts: p.contacts.map((c) =>
        c.id === target.id ? { ...c, image: point } : c,
      ),
      reviewed: selectedAnchor ? false : p.reviewed,
    }));
  }
  async function save() {
    if (!p || !image || saving) return false;
    setSaving(true);
    setError("");
    const value = { ...p, updatedAt: new Date().toISOString() },
      rev = revision.current,
      baseline = storedVersion.current;
    try {
      const nextRevision = await saveProject(
        { project: value, image },
        baseline.revision,
      );
      announceLibraryChange();
      // Later edits still descend from this save, but reopening a source does not
      if (storedVersion.current === baseline) {
        baseline.revision = nextRevision;
        baseline.project = value;
        setBaselineKind("saved");
      }
      if (current.current?.id === value.id && revision.current === rev) {
        setNotice("Saved on this device");
      }
      await refresh();
      return storedVersion.current === baseline && revision.current === rev;
    } catch (e) {
      if (
        current.current?.id === value.id &&
        storedVersion.current === baseline &&
        (revision.current === rev || e instanceof ProjectConflictError)
      ) {
        setError(message(e));
        if (e instanceof ProjectConflictError) setBaselineKind("unsaved");
      }
      if (e instanceof ProjectConflictError) await refresh();
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function download() {
    if (!p || !image) return;
    const imageId = p.imageId;
    setExporting(true);
    setError("");
    try {
      const { exportPng } = await import("./export.tsx");
      await exportPng(p, image, check, coverage, playerLabels);
    } catch (e) {
      if (current.current?.imageId === imageId) setError(message(e));
    } finally {
      setExporting(false);
    }
  }
  const selectedAnchor = display?.anchors.find((a) => a.id === selected),
    selectedContact = display?.contacts.find((c) => c.id === selected);
  const aiming = cursor ?? selectedAnchor?.image ?? selectedContact?.image;
  const largestMismatch = displayAlignment?.mismatches[0];
  const pendingImage = pending?.contactId
    ? display?.contacts.find((c) => c.id === pending.contactId)?.image
    : pending?.image;
  const pendingSupport =
    display && displayAlignment && pending
      ? measurementPointSupport(display, displayAlignment, pending)
      : null;
  const pendingOutside = pendingSupport === "outside",
    pendingLimited = pendingSupport === "limited";
  const existingDistance =
    mode === "measure" && measurementFeedback?.kind === "existing"
      ? p?.measurements.findIndex((m) => m.id === measurementFeedback.id) ?? -1
      : -1;
  const highlightedMeasurement =
    existingDistance >= 0 ? p!.measurements[existingDistance].id : null;
  const court = COURTS[display?.court ?? "nba"],
    // While the video moves, the overhead court waits empty for the next pause
    shown =
      display && live
        ? { ...display, anchors: [], contacts: [], measurements: [] }
        : display;
  // Where the cursor or the selected player stands, in basketball terms
  const reading = (() => {
    const at = live ? null : (cursor ?? selectedContact?.image);
    if (!at || !displayAlignment?.inverse) return null;
    const floor = project(displayAlignment.inverse, at);
    if (!floor || !inCourt(floor, displayAlignment.court)) return null;
    const { hoop, zone } = readFloor(floor, displayAlignment.court),
      units = display?.units ?? "ft",
      distance = `${(units === "m" ? hoop * 0.3048 : hoop).toFixed(1)} ${units}`;
    if (!supported(floor, displayAlignment)) return `${zone} · Outside the matched floor`;
    return displayAlignment.status === "ready"
      ? `${zone} · ≈ ${distance} from the hoop`
      : `${zone} · Confirm the overlay for distances`;
  })();
  // Labels are sized for the screen, whatever the resolution of the picture
  const watchPhoto = useCallback((svg: SVGSVGElement | null) => {
    if (!svg) return;
    const observer = new ResizeObserver(() => {
      const w = svg.clientWidth,
        h = svg.clientHeight;
      if (w && h)
        setPhotoBox((box) => (box.w === w && box.h === h ? box : { w, h }));
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const scene = (view: "photo" | "court") =>
    shown && displayAlignment ? (
      <FloorScene
        ref={view === "photo" ? watchPhoto : undefined}
        project={shown}
        alignment={displayAlignment}
        imageUrl={imageUrl}
        view={view}
        check={check}
        measurementCoverage={coverage}
        playerLabels={playerLabels}
        shownWidth={
          photoBox.w && photoBox.h
            ? Math.min(photoBox.w, (photoBox.h * shown.width) / shown.height)
            : undefined
        }
        selected={selected}
        hovered={hovered}
        cursor={cursor}
        pending={pendingImage}
        highlightedMeasurement={highlightedMeasurement}
        editing={!live}
        overVideo={!!videoSource}
        onPointerDown={(e) => down(e, view)}
        onPointerMove={(e) => move(e, view)}
        onPointerUp={up}
        onPointerCancel={cancelGesture}
        onPointerLeave={() => {
          if (!gesture.current) {
            setCursor(null);
            setHovered(null);
          }
        }}
        onKeyDown={(e) => key(e, view)}
      />
    ) : null;
  return (
    <main
      className="freeze-floor"
      aria-labelledby="freeze-floor-title"
      data-video={videoSource ? "" : undefined}
    >
      <header className="ff-heading">
        <div>
          <span className="ff-eyebrow">A different perspective</span>
          <h1 id="freeze-floor-title">Freeze Floor</h1>
          <p>See court spacing beyond the camera angle</p>
        </div>
        <span className="ff-local">Private · On your device</span>
      </header>
      <div className="ff-toolbar">
        <button
          ref={chooserButton}
          aria-expanded={chooser}
          aria-controls="ff-chooser"
          onClick={() => {
            if (videoChooser) stop();
            setChooser((v) => !v);
            setVideoChooser(false);
            void refresh();
          }}
        >
          <Camera size={17} />
          Choose photo
        </button>
        <button
          className="ff-primary"
          onClick={() => fileInput.current?.click()}
        >
          <Upload size={17} />
          Upload image
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) requestReplacement(f.name, () => upload(f));
          }}
          aria-label="Upload basketball image"
        />
        <button
          ref={videoChooserButton}
          aria-expanded={videoChooser}
          aria-controls="ff-video-chooser"
          onClick={() => {
            if (videoChooser) stop();
            setVideoChooser((v) => !v);
            setChooser(false);
          }}
        >
          <Video size={17} /> Example videos
        </button>
        <button onClick={() => videoInput.current?.click()}>
          <Video size={17} />
          Upload video
        </button>
        <input
          ref={videoInput}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.m4v,.mov,.webm"
          hidden
          aria-label="Upload basketball video"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) requestReplacement(file.name, () => chooseVideo(file));
          }}
        />
        <button
          aria-pressed={check}
          disabled={!p || live}
          onClick={() => {
            setCheck((v) => !v);
            setInspector(true);
          }}
        >
          <Crosshair size={17} />
          Check the alignment
        </button>
        <div className="ff-units" role="group" aria-label="Distance units">
          <span>Units</span>
          {(["ft", "m"] as const).map((u) => (
            <button
              key={u}
              aria-pressed={p?.units === u}
              disabled={!p || live}
              onClick={() => update((p) => ({ ...p, units: u }))}
            >
              {u}
            </button>
          ))}
        </div>
        <div className="ff-actions">
          <button
            disabled={!p || saving || !!dragProject || live}
            onClick={() => void save()}
          >
            <Save size={16} />
            {saving ? "Saving…" : saved ? "Saved" : "Save project"}
          </button>
          <button
            disabled={!p || exporting || !!dragProject || live}
            onClick={() => void download()}
          >
            <Download size={16} />
            {exporting ? "Preparing…" : "Download PNG"}
          </button>
        </div>
      </div>
      {videoChooser || chooser ? (
        <div className="ff-media-panels">
          {videoChooser ? (
            <section
              className="ff-chooser"
              id="ff-video-chooser"
              aria-label="Choose an example video"
            >
              <div className="ff-section-head">
                <h2>Example videos</h2>
                <button
                  aria-label="Close video examples"
                  onClick={() => {
                    stop();
                    setVideoChooser(false);
                    videoChooserButton.current?.focus();
                  }}
                >
                  <X size={17} />
                </button>
              </div>
              <p className="ff-help">
                Choose a clip, play it, and pause anywhere to inspect the court
                on that frame · Step frame by frame, or jump back to a moment
                you already inspected
              </p>
              <div className="ff-samples ff-video-samples">
                {VIDEO_SAMPLES.map((sample) => (
                  <button
                    key={sample.id}
                    onClick={() => void loadVideoSample(sample)}
                  >
                    <img
                      src={`${import.meta.env.BASE_URL}freeze-floor/videos/${sample.poster}`}
                      alt=""
                      loading="lazy"
                    />
                    <strong>{sample.name}</strong>
                    <small>{sample.summary}</small>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          {chooser ? (
            <section
              className="ff-chooser"
              id="ff-chooser"
              aria-label="Choose a photograph or saved project"
            >
              <div className="ff-section-head">
                <h2>Choose photo</h2>
                <button
                  aria-label="Close photo chooser"
                  onClick={() => {
                    setChooser(false);
                    chooserButton.current?.focus();
                  }}
                >
                  <X size={17} />
                </button>
              </div>
              <div className="ff-samples">
                {SAMPLES.map((s) => (
                  <button key={s.id} onClick={() => requestReplacement(s.name, () => loadSample(s))}>
                    <img
                      src={`${import.meta.env.BASE_URL}freeze-floor/${s.file}`}
                      alt=""
                    />
                    <strong>{s.name}</strong>
                    <small>
                      {s.id === "closeup"
                        ? "Insufficient floor evidence"
                        : "Reviewed manual alignment"}
                    </small>
                  </button>
                ))}
              </div>
              <h3>
                Saved on this browser origin ·{" "}
                {library.length + unavailableProjects.length}/20
              </h3>
              <p className="ff-help">
                Hosted and downloaded libraries are separate · No image is uploaded
              </p>
              {unavailableProjects.length ? (
                <div
                  className="ff-library-warning"
                  role="status"
                  aria-label="Unavailable saved projects"
                >
                  <strong>
                    {unavailableProjects.length} saved project
                    {unavailableProjects.length === 1 ? "" : "s"} unavailable
                  </strong>
                  <p>
                    These entries could not be validated · Their stored data is
                    preserved for recovery
                  </p>
                  <ul>
                    {unavailableProjects.map((entry, index) => (
                      <li key={index}>
                        {entry.name || "Unnamed project"} · Storage key{" "}
                        <code>{String(entry.key)}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {library.length ? (
                <div className="ff-library">
                  {library.map((s) => (
                    <div key={s.project.id}>
                      <button onClick={() => requestReplacement(s.project.name, () => openSaved(s))}>
                        {s.project.name}
                      </button>
                      <button
                        onClick={async () => {
                          const name = window.prompt(
                            "Rename saved project",
                            s.project.name,
                          );
                          if (!name?.trim()) return;
                          const rev = revision.current,
                            baseline = storedVersion.current,
                            expected = projectRevision(s);
                          try {
                            const nextRevision = await saveProject(
                              {
                                ...s,
                                project: {
                                  ...s.project,
                                  name: name.trim().slice(0, 80),
                                  updatedAt: new Date().toISOString(),
                                },
                              },
                              expected,
                            );
                            announceLibraryChange();
                            if (
                              current.current?.id === s.project.id &&
                              storedVersion.current === baseline &&
                              baseline.revision === expected
                            ) {
                              baseline.revision = nextRevision;
                              baseline.project = { ...s.project, name: name.trim().slice(0, 80) };
                              setBaselineKind("saved");
                              if (revision.current === rev) {
                                update((p) => ({
                                  ...p,
                                  name: name.trim().slice(0, 80),
                                }));
                              }
                            }
                            await refresh();
                          } catch (e) {
                            setError(message(e));
                            if (e instanceof ProjectConflictError) await refresh();
                          }
                        }}
                      >
                        Rename
                      </button>
                      <button
                        aria-label={`Delete ${s.project.name}`}
                        onClick={async () => {
                          if (
                            !window.confirm(
                              `Delete “${s.project.name}” from this device?`,
                            )
                          )
                            return;
                          setError("");
                          try {
                            await deleteProject(s.project.id, projectRevision(s));
                            announceLibraryChange();
                            if (current.current?.id === s.project.id)
                              setBaselineKind("unsaved");
                            await refresh();
                          } catch (e) {
                            setError(message(e));
                            if (e instanceof ProjectConflictError) await refresh();
                          }
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="ff-help">
                  {unavailableProjects.length
                    ? "No saved projects are currently available · Unavailable entries remain stored"
                    : "Save your first project to keep its image, contacts, and measurements together"}
                </p>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
      {replacement ? (
        <UnsavedPhotoDialog
          target={replacement.name}
          saving={saving}
          error={error}
          onSave={() => void confirmReplacement(true)}
          onDiscard={() => void confirmReplacement(false)}
          onCancel={cancelReplacement}
        />
      ) : null}
      {error && !replacement ? (
        <div className="ff-error" role="alert">
          {error}
          <button aria-label="Dismiss error" onClick={() => setError("")}>
            <X size={14} />
          </button>
        </div>
      ) : null}
      {busy ? (
        <div className="ff-progress" role="status">
          <LoaderCircle size={16} className="ff-spin" />
          {busy}
          {controller.current ? (
            <button
              onClick={() => {
                stop();
                setNotice(
                  "Automatic processing cancelled · Manual correction is available",
                );
              }}
            >
              Cancel
            </button>
          ) : null}
        </div>
      ) : null}
      {p && alignment ? (
        <>
          <div className="ff-status">
            <div role="status">
              {live ? (
                <>
                  <span className="ff-status-label">
                    {deck.playing ? "▶ Playing" : "❚❚ Paused"}
                  </span>
                  <span>
                    {deck.playing
                      ? "Pause on any frame to inspect the court"
                      : deck.auto
                        ? "Freezing this frame"
                        : "Choose Inspect this frame to freeze it"}
                  </span>
                </>
              ) : (
                <>
                  <span className={`ff-status-label ff-${alignment.status}`}>
                    {alignment.status === "ready"
                      ? "✓ Alignment ready"
                      : alignment.status === "review"
                        ? "△ Check alignment"
                        : "○ Insufficient court evidence"}
                  </span>
                  {alignment.status === "review" && p.recognition ? (
                    <span
                      className="ff-level"
                      data-level={p.recognition.level}
                      title="How much of the visible court paint this automatic fit explains · It is not a probability of being right"
                    >
                      {LEVELS[p.recognition.level]}
                    </span>
                  ) : null}
                  <span>{alignment.reason}</span>
                </>
              )}
            </div>
            <div className="ff-align-actions">
              <label className="ff-court-type">
                Court
                <select
                  aria-label="Court type"
                  value={courtChoice ?? "auto"}
                  disabled={live}
                  onChange={(e) => pickCourt(e.target.value)}
                >
                  <option value="auto">Auto · {court.short}</option>
                  {COURT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {COURTS[type].label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={!!busy || live}
                onClick={() => void runInference()}
                title="Search this picture for court lines and players"
              >
                <Sparkles size={15} /> Find court & players
              </button>
              {otherHalf ? (
                <button
                  disabled={!!busy || live}
                  onClick={showOtherHalf}
                  title="Inspect the half of the court around the other basket"
                >
                  <ArrowLeftRight size={15} /> Other half
                </button>
              ) : null}
              <button
                disabled={!!busy || live || !alignment.h}
                onClick={() => void snap()}
                title="Pull the current alignment onto the painted lines in the picture"
              >
                <Magnet size={15} /> Snap to lines
              </button>
              {alignment.status !== "ready" ? (
                <button
                  className="ff-confirm"
                  disabled={
                    live || !alignment.h || alignment.rejected.length > 0 || !check
                  }
                  title="The green lines sit on the painted lines"
                  onClick={confirmOverlay}
                >
                  <Check size={15} /> Overlay looks right
                </button>
              ) : null}
            </div>
          </div>
          <div className="ff-split">
            <section className="ff-panel">
              <h2>
                {videoSource ? "Video" : "Photograph"}{" "}
                <span>
                  {live
                    ? (videoSource?.sample?.name ?? videoSource?.file.name)
                    : `${p.width} × ${p.height}${
                        p.videoFrame
                          ? ` · ${videoSource ? "Inspecting frame" : "Video still"} ${videoTime(p.videoFrame.seconds)}`
                          : ""
                      }`}
                </span>
              </h2>
              <div
                className="ff-stage ff-photo"
                data-video={videoSource ? (live ? "live" : "frozen") : undefined}
              >
                {videoSource ? (
                  <video
                    key={videoSource.key}
                    ref={deck.element}
                    muted
                    playsInline
                    preload="auto"
                    aria-label="Local video preview"
                    onClick={deck.toggle}
                    {...deck.handlers}
                  />
                ) : null}
                {live ? null : scene("photo")}
                {aiming && imageUrl && active && !live ? (
                  <div
                    className="ff-magnifier"
                    aria-label="Magnified aiming view"
                  >
                    <svg
                      viewBox={`${aiming.x * p.width - p.width * 0.065} ${aiming.y * p.height - p.width * 0.065} ${p.width * 0.13} ${p.width * 0.13}`}
                    >
                      <image
                        href={imageUrl}
                        width={p.width}
                        height={p.height}
                      />
                      <path
                        d={`M${aiming.x * p.width - 10} ${aiming.y * p.height}h20M${aiming.x * p.width} ${aiming.y * p.height - 10}v20`}
                        stroke="#f27b43"
                        strokeWidth={2}
                      />
                    </svg>
                  </div>
                ) : null}
              </div>
              {videoSource ? (
                <>
                  <VideoTransport
                    deck={deck}
                    moments={momentList}
                    current={
                      p.videoFrame ? momentKey(p.videoFrame.seconds) : null
                    }
                    onMoment={(m) => deck.open(m.seconds)}
                    onClose={closeVideo}
                  />
                  {deck.error ? (
                    <p role="alert" className="ff-error">
                      {deck.error}
                    </p>
                  ) : null}
                </>
              ) : null}
            </section>
            <section className="ff-panel">
              <h2>
                Overhead court{" "}
                <span className="ff-reading" data-reading={reading ? "" : undefined}>
                  {reading ??
                    `${court.short} · ${Math.round(court.width * 10) / 10} × ${Math.round(court.length * 10) / 10} ft`}
                </span>
              </h2>
              <div className="ff-stage">
                {scene("court")}
                {live ? (
                  <p className="ff-stage-note">
                    Pause the video to see this frame from above
                  </p>
                ) : null}
              </div>
            </section>
          </div>
          <div className="ff-controls">
            <div role="group" aria-label="Interaction mode">
              <button
                aria-pressed={mode === "inspect"}
                disabled={live}
                onClick={() => {
                  setMode("inspect");
                  setPending(null);
                  setMeasurementFeedback(null);
                }}
              >
                <ScanLine size={16} />
                Inspect
              </button>
              <button
                aria-pressed={mode === "measure"}
                disabled={live}
                onClick={() => {
                  setMode("measure");
                  setPending(null);
                  setMeasurementFeedback(null);
                }}
              >
                <Ruler size={16} />
                Measure distance
              </button>
            </div>
            <div className="ff-region-toggles">
              <label title="Shows each player’s spot on the frozen picture, with the distance to the hoop once the overlay is confirmed">
                <input
                  type="checkbox"
                  checked={playerLabels}
                  onChange={(e) => {
                    setPlayerLabels(e.target.checked);
                    savePlayerLabels(e.target.checked);
                  }}
                />
                Player labels
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={coverage}
                  onChange={(e) => setCoverage(e.target.checked)}
                />
                Measurement coverage
              </label>
              {(
                [
                  ["paint", "Paint"],
                  ["corners", "Corner areas"],
                  ["restricted", "Restricted area"],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={p.regions[key]}
                    disabled={live || (key === "restricted" && !court.restricted)}
                    onChange={(e) =>
                      update((p) => ({
                        ...p,
                        regions: { ...p.regions, [key]: e.target.checked },
                      }))
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
            <div className="ff-history">
              {live ? null : (
                <TeamKey
                  contacts={p.contacts}
                  colors={p.teamColors}
                  onSwap={swapTeams}
                />
              )}
              <button
                aria-label="Undo floor edit"
                disabled={live || !history?.past.length}
                onClick={undo}
              >
                <Undo2 size={17} />
              </button>
              <button
                aria-label="Redo floor edit"
                disabled={live || !history?.future.length}
                onClick={redo}
              >
                <Redo2 size={17} />
              </button>
            </div>
          </div>
          <div
            className="ff-details"
            role="region"
            aria-label="Project details and corrections"
            tabIndex={0}
          >
            {coverage ? (
              <p className="ff-coverage-key" role="status">
                {displayAlignment?.h &&
                displayAlignment.inverse &&
                displayAlignment.hull.length >= 3
                  ? "Dashed blue outline · Region supported by accepted landmarks"
                  : "Measurement coverage unavailable · Add well-spread floor landmarks"}
              </p>
            ) : null}
            <div className="ff-caption">
              <p>
                {live
                  ? "Play, pause, or step through the video · Each paused frame gets its own court, players, and measurements"
                  : mode === "measure"
                  ? pending
                    ? "Select the second grounded floor point · Escape cancels"
                    : "Select two grounded floor points in either view"
                  : mode === "anchor"
                    ? "Click the named landmark on the photograph · Escape cancels"
                    : mode === "contact"
                      ? "Click a visible floor-contact point · Confirm grounding in the inspector"
                      : "Inspect a player or a floor point · Free-space cursors are floor projections"}
                <br />
                <span>
                  Hidden or airborne feet remain uncertain · Arrow keys move 1
                  photo pixel or 0.1 ft on the court · Shift moves 10× · Enter
                  places a point
                </span>
              </p>
              {live ? null : (
                <span role="status" aria-label="Project save status">
                  {saveStatus}
                </span>
              )}
            </div>
            {mode === "measure" && pendingOutside ? (
              <p className="ff-measurement-feedback" role="status">
                Outside supported region · Escape cancels the first endpoint
              </p>
            ) : null}
            {mode === "measure" && pendingLimited ? (
              <p className="ff-measurement-feedback" role="status">
                Limited support · Pixel perturbations around this endpoint leave
                the accepted landmark area · Its central estimate is inside
              </p>
            ) : null}
            {mode === "measure" &&
            (measurementFeedback?.kind === "same" || existingDistance >= 0) ? (
              <p className="ff-measurement-feedback" role="status">
                {measurementFeedback?.kind === "same"
                  ? "Choose a different player or floor point for the second endpoint"
                  : `Distance ${existingDistance + 1} already exists · Highlighted in both views`}
              </p>
            ) : null}
            {p.measurements.length ? (
              <section className="ff-measurements" aria-label="Distances">
                {p.measurements.map((m, i) => {
                  const r = measure(p, alignment, m.a, m.b);
                  const support = [m.a, m.b].map((v) =>
                      measurementPointSupport(p, alignment, v),
                    ),
                    outside = support.includes("outside"),
                    limitedNames = (
                      r.limitedSupportEndpoints ??
                      support.flatMap((state, index) =>
                        state === "limited"
                          ? [index === 0 ? "first endpoint" : "second endpoint"]
                          : [],
                      )
                    ),
                    limitedMessage = limitedNames.length
                      ? `Limited support · sensitivity samples for ${limitedNames.join(" and ")} leave the accepted landmark area`
                      : null;
                  return (
                    <div
                      key={m.id}
                      data-highlighted={m.id === highlightedMeasurement}
                    >
                      <Ruler size={16} />
                      <span>
                        <strong>
                          Distance {i + 1} ·{" "}
                          {r.value !== undefined
                            ? `Approx ${r.value.toFixed(1)} ${p.units}`
                            : "Withheld"}
                        </strong>
                        <small>
                          {r.value !== undefined
                            ? `Estimated range ${r.low!.toFixed(1)}–${r.high!.toFixed(1)} ${p.units} · ${limitedMessage ?? "Sensitivity estimate, not a confidence interval"}`
                            : limitedMessage
                              ? `${limitedMessage} · ${r.reason}`
                              : outside && r.reason !== "Outside supported region"
                              ? `Outside supported region · ${r.reason}`
                              : r.reason}
                        </small>
                      </span>
                      <button
                        aria-label={`Delete distance ${i + 1}`}
                        onClick={() =>
                          update((p) => ({
                            ...p,
                            measurements: p.measurements.filter(
                              (x) => x.id !== m.id,
                            ),
                          }))
                        }
                      >
                        <X size={15} />
                      </button>
                    </div>
                  );
                })}
              </section>
            ) : null}
            <details
              className="ff-inspector"
              hidden={live}
              open={inspector}
              onToggle={(e) => setInspector(e.currentTarget.open)}
            >
              <summary>
                Correct alignment & player contacts{" "}
                <span>
                  {p.anchors.length} landmarks · {p.contacts.length} contacts
                </span>
              </summary>
              <div className="ff-inspector-grid">
                <section>
                  <h3>Floor landmarks</h3>
                  <p className="ff-help">
                    Use floor-line intersections, never the raised hoop or
                    backboard · Spread anchors around the area you want to measure
                  </p>
                  <div className="ff-row">
                    <button disabled={!!busy} onClick={() => void runInference()}>
                      Retry automatic proposals
                    </button>
                    <span className="ff-help">
                      Experimental · Review required
                    </span>
                    <button
                      disabled={!p.anchors.length}
                      onClick={() =>
                        update((p) => {
                          const next = { ...p, anchors: [], reviewed: false };
                          delete next.recognition;
                          return next;
                        })
                      }
                    >
                      Clear landmarks
                    </button>
                  </div>
                  <div className="ff-row">
                    <select
                      aria-label="Landmark to add"
                      value={landmark}
                      onChange={(e) => setLandmark(e.target.value)}
                    >
                      {landmarksFor(p.court).map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => {
                        setCheck(true);
                        setMode("anchor");
                      }}
                    >
                      <Plus size={15} />
                      Add anchor
                    </button>
                  </div>
                  <button
                    className="ff-largest-mismatch"
                    disabled={!largestMismatch}
                    onClick={() => {
                      if (!largestMismatch) return;
                      setSelected(largestMismatch.id);
                      setCheck(true);
                      setMode("inspect");
                      setPending(null);
                      setMeasurementFeedback(null);
                      setCursor(
                        p.anchors.find((a) => a.id === largestMismatch.id)?.image ??
                          null,
                      );
                    }}
                  >
                    Select largest mismatch
                    {largestMismatch
                      ? ` · L${p.anchors.findIndex((a) => a.id === largestMismatch.id) + 1} · ${Math.round(largestMismatch.pixels)} px`
                      : " · Unavailable"}
                  </button>
                  <p className="ff-help">
                    Mismatch compares each landmark with this fit · It does not
                    confirm correct court placement
                  </p>
                  <p className="ff-help">
                    Leave-one-out shift refits without each accepted anchor and
                    reports the RMS pixel movement across the supported court
                    area · A large shift means the fit depends heavily on that
                    anchor, not that the anchor is necessarily wrong · With only
                    four accepted anchors, each is essential and a one-anchor-out
                    homography cannot be fit
                  </p>
                  <div className="ff-items">
                    {p.anchors.map((a, i) => {
                      const mismatch = displayAlignment?.mismatches.find(
                        (m) => m.id === a.id,
                      ),
                        accepted = displayAlignment?.inliers.includes(a.id) ?? false,
                        leaveOneOutShift = displayAlignment?.leaveOneOutShifts.find(
                          (entry) => entry.id === a.id,
                        );
                      return (
                        <div
                          key={a.id}
                          className={selected === a.id ? "ff-item-selected" : ""}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Include landmark ${i + 1}`}
                            checked={a.enabled}
                            onChange={(e) =>
                              update((p) => ({
                                ...p,
                                anchors: p.anchors.map((x) =>
                                  x.id === a.id
                                    ? { ...x, enabled: e.target.checked }
                                    : x,
                                ),
                                reviewed: false,
                              }))
                            }
                          />
                          <button
                            onClick={() => {
                              setSelected(a.id);
                              setCheck(true);
                            }}
                            title={anchorLabel(a, p.court)}
                          >
                            <span className="ff-landmark-label">
                              <span>
                                L{i + 1} ·{" "}
                                {anchorLabel(a, p.court)}
                              </span>
                              <small>
                                Fit mismatch:{" "}
                                {mismatch
                                  ? `${Math.round(mismatch.pixels)} px`
                                  : "unavailable"}
                              </small>
                              <small>
                                Leave-one-out court shift:{" "}
                                {!accepted
                                  ? "not used in fit"
                                  : displayAlignment?.inliers.length === 4
                                    ? "essential · only four accepted anchors"
                                    : leaveOneOutShift?.pixels !== null &&
                                        leaveOneOutShift?.pixels !== undefined
                                      ? `${Math.round(leaveOneOutShift.pixels)} px RMS`
                                      : "unavailable · refit is unstable"}
                              </small>
                            </span>
                          </button>
                          <button
                            aria-label={`Delete landmark ${i + 1}`}
                            onClick={() =>
                              update((p) => ({
                                ...p,
                                anchors: p.anchors.filter((x) => x.id !== a.id),
                                reviewed: false,
                              }))
                            }
                          >
                            <X size={14} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {selectedAnchor ? (
                    <>
                      <label>
                        Selected landmark
                        <select
                          aria-label="Reassign landmark"
                          value={selectedAnchor.landmark}
                          onChange={(e) =>
                            update((p) => ({
                              ...p,
                              anchors: p.anchors.map((a) =>
                                a.id === selectedAnchor.id
                                  ? renamed(a, e.target.value)
                                  : a,
                              ),
                              reviewed: false,
                            }))
                          }
                        >
                          {selectedAnchor.landmark === FLOOR_POINT ? (
                            <option value={FLOOR_POINT} disabled>
                              Automatic court line point
                            </option>
                          ) : null}
                          {landmarksFor(p.court).map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="ff-coordinate-fields">
                        {(["x", "y"] as const).map((key) => (
                          <Numeric
                            key={`${selectedAnchor.id}-${key}`}
                            label={`Landmark ${key.toUpperCase()} (px)`}
                            value={
                              Math.round(
                                selectedAnchor.image[key] *
                                  (key === "x" ? p.width : p.height) *
                                  10,
                              ) / 10
                            }
                            min={0}
                            max={key === "x" ? p.width : p.height}
                            step={0.1}
                            onCommit={(n) =>
                              update((p) => ({
                                ...p,
                                anchors: p.anchors.map((a) =>
                                  a.id === selectedAnchor.id
                                    ? moved(a, {
                                        ...a.image,
                                        [key]:
                                          n /
                                          (key === "x" ? p.width : p.height),
                                      })
                                    : a,
                                ),
                                reviewed: false,
                              }))
                            }
                          />
                        ))}
                      </div>
                    </>
                  ) : null}
                  <button
                    className="ff-review"
                    disabled={
                      !alignment.h || alignment.rejected.length > 0 || !check
                    }
                    onClick={confirmOverlay}
                  >
                    I checked the floor-line overlay
                  </button>
                </section>
                <section>
                  <h3>Player contacts</h3>
                  <p className="ff-help">
                    Ankles are proposals, not proof of grounding · Drag contacts
                    to visible shoe-floor positions and remove spectators
                  </p>
                  <div className="ff-row">
                    <button onClick={() => setMode("contact")}>
                      <Plus size={15} />
                      Add player contact
                    </button>
                    <button
                      disabled={
                        !p.contacts.some((c) => c.status === "uncertain")
                      }
                      title="Use after checking that every marker sits where a shoe touches the floor"
                      onClick={() =>
                        update((p) => ({
                          ...p,
                          contacts: p.contacts.map((c) =>
                            c.status === "uncertain"
                              ? { ...c, status: "grounded" }
                              : c,
                          ),
                        }))
                      }
                    >
                      <Check size={15} />
                      Mark uncertain feet as grounded
                    </button>
                  </div>
                  <div className="ff-items">
                    {byTeam(p.contacts).map(([team, group]) => (
                      <section
                        key={team ?? "unsorted"}
                        className="ff-team-group"
                        aria-label={
                          team ? `${TEAM_NAMES[team]} players` : "Players"
                        }
                      >
                        {team || group.length < p.contacts.length ? (
                          <h4>
                            <TeamDot team={team} colors={p.teamColors} />
                            {team ? TEAM_NAMES[team] : "Not sorted"}{" "}
                            <span>{group.length}</span>
                          </h4>
                        ) : null}
                        {group.map((c) => (
                          <div
                            key={c.id}
                            className={selected === c.id ? "ff-item-selected" : ""}
                          >
                            <button
                              onClick={() => {
                                setSelected(c.id);
                                setCursor(c.image);
                              }}
                            >
                              Player {c.label}
                            </button>
                            {c.status === "uncertain" &&
                            c.proposalAnkleKeypointCount ? (
                              <span className="ff-contact-evidence" role="note">
                                Model · {c.proposalAnkleKeypointCount} ankle keypoint
                                {c.proposalAnkleKeypointCount === 1 ? "" : "s"}
                              </span>
                            ) : null}
                            {c.status === "uncertain" &&
                            c.proposalAnkleOutsideBoxWithinMargin ? (
                              <span
                                className="ff-contact-edge"
                                role="note"
                                title="At least one ankle point landed just outside the detected person box but within the 5% allowance · Check the contact position"
                              >
                                Ankle just outside box · review position
                              </span>
                            ) : null}
                            {c.boxImageEdges?.length || c.boxTouchesImageEdge ? (
                              <span
                                className="ff-contact-edge"
                                role="note"
                                title={
                                  c.boxImageEdges?.includes("bottom")
                                    ? "The detected box reaches the bottom photo edge · Check whether the shoes are cropped"
                                    : "The detected box reaches a photo edge · Check whether the feet are visible"
                                }
                              >
                                Photo edge{c.boxImageEdges?.length === 1 ? "" : "s"} · {c.boxImageEdges?.length
                                  ? c.boxImageEdges.join(", ")
                                  : "side unavailable"}
                                {c.boxImageEdges?.includes("bottom")
                                  ? " · shoes may be cropped"
                                  : " · review feet"}
                              </span>
                            ) : null}
                            <select
                              aria-label={`Player ${c.label} team`}
                              value={c.team ?? ""}
                              onChange={(e) =>
                                update((p) => ({
                                  ...p,
                                  contacts: p.contacts.map((x) =>
                                    x.id === c.id
                                      ? { ...x, team: e.target.value as Team }
                                      : x,
                                  ),
                                }))
                              }
                            >
                              {c.team ? null : (
                                <option value="" disabled>
                                  Team
                                </option>
                              )}
                              {(["home", "away", "other"] as const).map((team) => (
                                <option key={team} value={team}>
                                  {TEAM_NAMES[team]}
                                </option>
                              ))}
                            </select>
                            <select
                              aria-label={`Player ${c.label} contact status`}
                              value={c.status}
                              onChange={(e) =>
                                update((p) => ({
                                  ...p,
                                  contacts: p.contacts.map((x) =>
                                    x.id === c.id
                                      ? {
                                          ...x,
                                          status: e.target.value as Contact["status"],
                                        }
                                      : x,
                                  ),
                                }))
                              }
                            >
                              {["uncertain", "grounded", "hidden", "airborne"].map(
                                (s) => (
                                  <option key={s}>{s}</option>
                                ),
                              )}
                            </select>
                            <button
                              aria-label={`Remove player ${c.label}`}
                              onClick={() =>
                                update((p) => ({
                                  ...p,
                                  contacts: p.contacts.filter((x) => x.id !== c.id),
                                  measurements: p.measurements.filter(
                                    (m) =>
                                      m.a.contactId !== c.id &&
                                      m.b.contactId !== c.id,
                                  ),
                                }))
                              }
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ))}
                      </section>
                    ))}
                  </div>
                  {selectedContact ? (
                    <>
                      {selectedContact.proposalAnkles?.length ? (
                        <p className="ff-contact-evidence-note" role="note">
                          {selectedContact.proposalAnkles.length === 2
                            ? "Cyan rings show the detected ankles · The player’s marker estimates the floor between two planted feet, or under the lower foot mid-stride"
                            : "The cyan ring shows the detected ankle · The player’s marker estimates the floor just below it"}
                        </p>
                      ) : null}
                      <div className="ff-coordinate-fields">
                        {(["x", "y"] as const).map((key) => (
                          <Numeric
                            key={`${selectedContact.id}-${key}`}
                            label={`Contact ${key.toUpperCase()} (px)`}
                            value={
                              Math.round(
                                selectedContact.image[key] *
                                  (key === "x" ? p.width : p.height) *
                                  10,
                              ) / 10
                            }
                            min={0}
                            max={key === "x" ? p.width : p.height}
                            step={0.1}
                            onCommit={(n) =>
                              update((p) => ({
                                ...p,
                                contacts: p.contacts.map((c) =>
                                  c.id === selectedContact.id
                                    ? {
                                        ...c,
                                        image: {
                                          ...c.image,
                                          [key]:
                                            n / (key === "x" ? p.width : p.height),
                                        },
                                      }
                                    : c,
                                ),
                              }))
                            }
                          />
                        ))}
                      </div>
                    </>
                  ) : null}
                  <label>
                    Project name
                    <input
                      aria-label="Project name"
                      value={p.name}
                      maxLength={80}
                      onChange={(e) => {
                        if (e.target.value.trim())
                          update((p) => ({ ...p, name: e.target.value }));
                      }}
                    />
                  </label>
                </section>
              </div>
            </details>
            {notice ? (
              <p className="ff-notice" role="status">
                {notice}
              </p>
            ) : null}
            {p.attribution ? (
              <p className="ff-attribution">
                Photo:{" "}
                <a href={p.attribution.url} target="_blank" rel="noreferrer">
                  {p.attribution.title}
                </a>{" "}
                · {p.attribution.creator} · {p.attribution.license}
              </p>
            ) : null}
            <details className="ff-help-box">
              <summary>How to read Freeze Floor</summary>
              <p>
                Upload any basketball photo, or open a video and pause it on the
                frame you want · Freeze Floor looks for the painted lines, the
                court type, and the players · Check that the green overlay sits
                on the paint, then choose Overlay looks right · When the whole
                court is in view, Other half switches baskets
              </p>
              <p>
                Player labels name each player’s spot, left and right as seen
                facing the basket · The distance to the hoop appears once the
                overlay is confirmed · A question mark means a rough guess,
                because the feet are hidden or outside the matched floor
              </p>
              <p>
                Teams are sorted by uniform · Home wears white and is drawn
                white, and away is drawn in its own color · When nobody wears
                white, the lighter team is home · The arrows beside the team key
                swap the sides, and the player list changes one player at a time ·
                Gray means neither team, such as a referee or coach · Clear
                spectators are left out
              </p>
              <p>
                Confirm visible feet in the contact inspector · Numeric distances
                are limited to the area enclosed by your accepted anchors · The
                range estimates sensitivity to image-point placement, not full
                camera or lens error
              </p>
              <p>
                If the overlay is close but not exact, use Snap to lines · If it is
                wrong, pick the court type yourself or place at least four floor
                landmarks · Automatic alignment is experimental and can be wrong ·
                Close-ups and hidden floor markings may not support measurement
              </p>
              <p>
                Images stay on your device · Save commits the normalized image and
                corrections together in this browser origin · Download PNG remains
                available when storage fails
              </p>
            </details>
          </div>
        </>
      ) : !busy ? (
        <button onClick={() => void loadSample(SAMPLES[0])}>
          Open sample photograph
        </button>
      ) : null}
    </main>
  );
}
