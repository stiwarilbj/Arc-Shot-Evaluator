import { FlaskConical, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { DEFENSE_TEST_POSSESSIONS, DEFENSE_TEST_SCHEMES, rankDefenseTest, type DefenseTestMessage, type DefenseTestRow } from "./defenseTest.ts";
import { DEFENSE_SCHEME_LABELS } from "./simulation.ts";
import type { DefenseScheme, PlaybookDraft, SimulationSettings } from "./types.ts";

const WORKERS = 2;

/** Runs the drawn play against every defense in the background. The board and
 * any live possession are left alone. */
export function DefenseTestPanel({ play, settings, onPick }: { play: PlaybookDraft; settings: SimulationSettings; onPick: (scheme: DefenseScheme) => void }) {
  const [rows, setRows] = useState<DefenseTestRow[]>([]);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [testedKey, setTestedKey] = useState("");
  const workers = useRef<Worker[]>([]);
  // The same lineup rules the engine uses: zones need five defenders, and a
  // play drawn without any gets one per player.
  const defenders = play.defenders.length || play.players.length;
  const schemes = DEFENSE_TEST_SCHEMES.filter((scheme) => scheme === "man-to-man" || scheme === "pack-line"
    || defenders >= 5 && (scheme !== "triangle-and-two" || play.players.length >= 2));
  const playKey = useMemo(() => JSON.stringify([play.players, play.defenders, play.arrows, play.ball]), [play]);
  const { defenseScheme: _scheme, ...conditions } = settings;
  const key = `${playKey}|${JSON.stringify(conditions)}`;

  function stop() { workers.current.forEach((worker) => worker.terminate()); workers.current = []; }
  useEffect(() => stop, []);

  function run() {
    stop();
    setRows([]); setError(null); setStatus("running"); setTestedKey(key);
    let finished = 0;
    const fail = (message: string) => { stop(); setStatus("error"); setError(message); };
    try {
      workers.current = Array.from({ length: Math.min(WORKERS, schemes.length) }, (_, lane) => {
        const worker = new Worker(new URL("./defenseTest.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = (event: MessageEvent<DefenseTestMessage>) => {
          if (!workers.current.includes(worker)) return;
          const message = event.data;
          if ("row" in message) setRows((current) => [...current, message.row]);
          else if ("error" in message) fail(message.error);
          else if (++finished === workers.current.length) { stop(); setStatus("done"); }
        };
        worker.onerror = () => fail("The defense test was interrupted · Try again");
        worker.postMessage({ play, settings, schemes: schemes.filter((_, index) => index % WORKERS === lane) });
        return worker;
      });
    } catch { fail("The defense test could not start · Try again"); }
  }

  const ranked = rankDefenseTest(rows), stale = status !== "idle" && testedKey !== key;
  return <div className="defense-test">
    {status === "running"
      ? <button type="button" className="button button-outline" onClick={() => { stop(); setStatus(rows.length ? "done" : "idle"); }}><X size={13} />Stop · {rows.length}/{schemes.length}</button>
      : <button type="button" className="button button-outline" disabled={!play.players.length} title="Run this play against each defense in the background" onClick={run}><FlaskConical size={13} />{rows.length ? "Test again" : "Test every defense"}</button>}
    {error ? <small className="defense-scheme-notice" role="alert">{error}</small> : null}
    {ranked.length ? <>
      <table>
        <caption>{stale ? "The play or settings changed since this test" : `${DEFENSE_TEST_POSSESSIONS} possessions each · toughest first`}</caption>
        <thead><tr><th scope="col">Defense</th><th scope="col">Made</th><th scope="col">Shot</th></tr></thead>
        <tbody>{ranked.map((row) => <tr key={row.scheme} className={settings.defenseScheme === row.scheme ? "is-current" : ""}>
          <th scope="row"><button type="button" title={`Use ${DEFENSE_SCHEME_LABELS[row.scheme]} for the next run`} onClick={() => onPick(row.scheme)}>{DEFENSE_SCHEME_LABELS[row.scheme]}</button></th>
          <td>{row.made}/{row.made + row.missed + row.steals}</td>
          <td title={row.steals ? `${row.steals} stolen` : undefined}>{row.quality === null ? "Steal" : `${row.quality}%`}{row.quality !== null && row.steals ? "*" : ""}</td>
        </tr>)}</tbody>
      </table>
      {ranked.some((row) => row.steals && row.quality !== null) ? <small>* At least one possession ended in a steal</small> : null}
    </> : null}
  </div>;
}
