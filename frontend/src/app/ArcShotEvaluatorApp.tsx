import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { PlaybookBoard } from "../features/playbook/PlaybookBoard";
import type { PlaybookDocument, PlaybookDraft } from "../features/playbook/types";
import { AppHeader } from "../layout/AppHeader";
import { HomePage } from "../features/home/HomePage";
import type { ThemeMode } from "../domain/analysisTypes";
import { IS_GITHUB_PAGES } from "../runtime";
import { useWorkspaceNavigation } from "./useWorkspaceNavigation";

const ShotformJenga = lazy(() => import("../features/games/ShotformJenga"));
const FreezeFloor = lazy(() => import("../features/freezeFloor/FreezeFloor"));
const JumperLab = lazy(() => import("../features/jumper/JumperLab"));
const CounterLab = lazy(() => import("../features/playbook/CounterLab").then((module) => ({ default: module.CounterLab })));
const SHOT_EVALUATOR_URL = new URL("http://127.0.0.1:7889/");

function syncEvaluatorTheme(frame: HTMLIFrameElement | null, theme: ThemeMode) {
  frame?.contentWindow?.postMessage({ type: "arcade-hoops:theme", theme }, SHOT_EVALUATOR_URL.origin);
}

function createRequestId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function ArcShotEvaluatorApp() {
  const { workspace, changeWorkspace, jumperView, changeJumperView, playbookView, rolePlayerId, changePlaybookView } = useWorkspaceNavigation();
  const [analyzerHasOpened, setAnalyzerHasOpened] = useState(workspace === "analyzer");
  const [shotformHasOpened, setShotformHasOpened] = useState(workspace === "shotform");
  const [freezeFloorHasOpened, setFreezeFloorHasOpened] = useState(workspace === "freezefloor");
  const [jumperHasOpened, setJumperHasOpened] = useState(workspace === "jumper");
  const [counterLabHasOpened, setCounterLabHasOpened] = useState(workspace === "counterlab");
  useEffect(() => {
    if (workspace === "analyzer") setAnalyzerHasOpened(true);
    if (workspace === "shotform") setShotformHasOpened(true);
    if (workspace === "freezefloor") setFreezeFloorHasOpened(true);
    if (workspace === "jumper") setJumperHasOpened(true);
    if (workspace === "counterlab") setCounterLabHasOpened(true);
  }, [workspace]);
  const [counterLabPlay, setCounterLabPlay] = useState<PlaybookDraft | null>(null);
  const [counterLabRequest, setCounterLabRequest] = useState<{ requestId: string; play: PlaybookDraft } | null>(null);
  const [playbookRequest, setPlaybookRequest] = useState<{ requestId: string; play: PlaybookDocument } | null>(null);
  function testInCounterLab(play: PlaybookDraft) {
    setCounterLabRequest({ requestId: createRequestId("counter-import"), play });
    setCounterLabHasOpened(true);
    changeWorkspace("counterlab");
  }
  function openSavedPlayInEditor(play: PlaybookDocument) {
    setPlaybookRequest({ requestId: createRequestId("counter-copy"), play });
    changeWorkspace("playbook");
  }
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === "undefined") return "dark";
    try { return window.localStorage.getItem("arc-theme-v2") === "light" ? "light" : "dark"; } catch { return "dark"; }
  });

  const evaluatorFrame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    syncEvaluatorTheme(evaluatorFrame.current, theme);
    try { window.localStorage.setItem("arc-theme-v2", theme); } catch { /* Theme remains usable without storage. */ }

    function onEvaluatorReady(event: MessageEvent) {
      const frame = evaluatorFrame.current;
      if (event.source === frame?.contentWindow && event.origin === SHOT_EVALUATOR_URL.origin &&
          event.data?.type === "arcade-hoops:evaluator-ready") {
        syncEvaluatorTheme(frame, theme);
      }
    }

    window.addEventListener("message", onEvaluatorReady);
    return () => window.removeEventListener("message", onEvaluatorReady);
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    const controller = new AbortController();
    const listenerOptions = { capture: true, signal: controller.signal };
    let keyboardInput = true;

    document.addEventListener("pointerdown", () => {
      keyboardInput = false;
      root.toggleAttribute("data-pointer-focus", true);
    }, listenerOptions);
    document.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.key === "Shift") return;
      keyboardInput = true;
      const range = event.target instanceof HTMLInputElement && event.target.type === "range";
      if (event.key === "Tab" || (range && /^(Arrow|Home$|End$|Page)/.test(event.key))) {
        root.removeAttribute("data-pointer-focus");
      }
    }, listenerOptions);
    document.addEventListener("focusin", () => {
      // Roving focus and dialogs can move focus from a keyboard handler.
      if (keyboardInput) root.removeAttribute("data-pointer-focus");
    }, listenerOptions);

    return () => {
      controller.abort();
      root.removeAttribute("data-pointer-focus");
    };
  }, []);

  function openHome() {
    changeWorkspace("home");
    window.scrollTo(0, 0);
  }

  return (
    <div className={`app-shell ${workspace === "home" ? "home-app-shell" : workspace === "playbook" ? "playbook-app-shell" : workspace === "counterlab" ? "counter-lab-app-shell" : workspace === "shotform" ? "games-app-shell" : workspace === "freezefloor" ? "freeze-floor-app-shell" : workspace === "jumper" ? "jumper-app-shell" : "shot-evaluator-app-shell"}`}>
      <AppHeader complete={false} onReset={openHome} onHome={openHome} theme={theme} onThemeChange={setTheme} workspace={workspace} onWorkspaceChange={changeWorkspace} />
      {workspace === "home" ? <HomePage /> : null}
      {shotformHasOpened || workspace === "shotform" ? <div className={workspace === "shotform" ? "workspace-view workspace-view-active" : "workspace-view workspace-view-hidden"} aria-hidden={workspace !== "shotform"}><Suspense fallback={<p role="status">Opening Shotform Jenga…</p>}><ShotformJenga active={workspace === "shotform"} /></Suspense></div> : null}
      <div className={workspace === "playbook" ? "workspace-view workspace-view-active" : "workspace-view workspace-view-hidden"} aria-hidden={workspace !== "playbook"}>
        <PlaybookBoard active={workspace === "playbook"} view={playbookView} rolePlayerId={rolePlayerId} onViewChange={changePlaybookView} onTestInCounterLab={testInCounterLab} onDraftChange={setCounterLabPlay} requestedPlay={playbookRequest} />
      </div>
      {counterLabHasOpened || workspace === "counterlab" ? <div className={workspace === "counterlab" ? "workspace-view workspace-view-active" : "workspace-view workspace-view-hidden"} aria-hidden={workspace !== "counterlab"}><Suspense fallback={<div className="counter-lab-loading" role="status">Loading Counter Lab…</div>}><CounterLab active={workspace === "counterlab"} currentDraft={counterLabPlay} requestedPlay={counterLabRequest} onOpenEditor={() => changeWorkspace("playbook")} onOpenInPlaybook={openSavedPlayInEditor} /></Suspense></div> : null}
      {freezeFloorHasOpened || workspace === "freezefloor" ? <div className={workspace === "freezefloor" ? "workspace-view workspace-view-active" : "workspace-view workspace-view-hidden"} aria-hidden={workspace !== "freezefloor"}><Suspense fallback={<p role="status">Opening Freeze Floor…</p>}><FreezeFloor active={workspace === "freezefloor"} /></Suspense></div> : null}
      {jumperHasOpened || workspace === "jumper" ? <div className={workspace === "jumper" ? "workspace-view workspace-view-active" : "workspace-view workspace-view-hidden"} aria-hidden={workspace !== "jumper"}><Suspense fallback={<p role="status">Opening Guess the Jumper…</p>}><JumperLab active={workspace === "jumper"} tab={jumperView} onTabChange={changeJumperView} /></Suspense></div> : null}
      {analyzerHasOpened || workspace === "analyzer" ? (
        <div className={workspace === "analyzer" ? "workspace-view workspace-view-active shot-evaluator-view" : "workspace-view workspace-view-hidden"} aria-hidden={workspace !== "analyzer"}>
          {IS_GITHUB_PAGES ? (
            <main className="shot-evaluator-launch">
              <h1>Shot Analyzer</h1>
              <p>Python analysis · Videos stay local</p>
              <div>
                <a className="button button-outline" href={SHOT_EVALUATOR_URL.href} target="_blank" rel="noopener noreferrer">Open local Shot Evaluator</a>
                <a href="https://github.com/stiwarilbj/Arc-Shot-Evaluator#run-locally">Setup instructions</a>
              </div>
            </main>
          ) : (
            <iframe
              ref={evaluatorFrame}
              title="Shot Evaluator"
              src={`${SHOT_EVALUATOR_URL.href}?embedded=1`}
              onLoad={(event) => syncEvaluatorTheme(event.currentTarget, theme)}
              allowFullScreen
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
