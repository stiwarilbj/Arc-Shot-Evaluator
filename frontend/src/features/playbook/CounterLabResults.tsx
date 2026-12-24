import { Check, ShieldX, X } from "lucide-react";
import { compareDefenses, possessionsOf, type CounterLabMode, type CounterLabPossession, type CounterLabSample, type CounterLabSummary } from "./counterLabTypes.ts";
import { endingLabel, matchupHeadline, resultLabel } from "./counterLabText.ts";
import { MAKE_LINE_QUALITY } from "./offenseAI.ts";

const OutcomeIcon = ({ result }: { result: CounterLabPossession["result"] }) => result === "made" ? <Check size={13} aria-hidden="true" /> : result === "stolen" ? <ShieldX size={13} aria-hidden="true" /> : <X size={13} aria-hidden="true" />;

/** The answer first: who stops this play, and who can't. */
export function MatchupHeadline({ results, mode }: { results: CounterLabSummary[]; mode: CounterLabMode }) {
  const headline = matchupHeadline(results, mode);
  return <div className="counter-headline" role="status"><h2>{headline?.title}</h2><span>{headline?.detail}</span></div>;
}

/** Every defense, toughest to easiest. */
export function MatchupBoard({ results, mode, selectedId, onChoose }: { results: CounterLabSummary[]; mode: CounterLabMode; selectedId: string; onChoose: (profileId: string) => void }) {
  const ranked = results.filter((result) => result.mode === mode).map((result) => ({ result, sample: possessionsOf(result) })).sort((a, b) => compareDefenses(a.sample, b.sample));
  return <div className="counter-matchups" role="group" aria-label="Defenses, toughest first">{ranked.map(({ result, sample }) => {
      const several = sample.possessions.length > 1, look = Math.round(sample.look);
      return <button key={result.key} className={`counter-matchup ${selectedId === result.profile.id ? "is-selected" : ""}`} aria-pressed={selectedId === result.profile.id} onClick={() => onChoose(result.profile.id)}>
        <strong>{result.profile.label}</strong>
        <b>{several ? <>{sample.made}<small> of {sample.possessions.length} scored</small></> : <small>{endingLabel(result.ending)}</small>}</b>
        <span className="counter-look" title={`Average look ${look} of 100 · ${MAKE_LINE_QUALITY} goes in`}><i style={{ width: `${look}%` }} data-good={look >= MAKE_LINE_QUALITY || undefined} /><em style={{ left: `${MAKE_LINE_QUALITY}%` }} /></span>
        <span>{several ? `Average look ${look}${sample.stolen ? ` · ${sample.stolen} stolen` : ""}` : resultLabel(result)}</span>
      </button>;
    })}</div>;
}

/** One button per possession, so any of them can be watched. */
export function PossessionPicker({ sample, repaired, selected, onChoose }: { sample: CounterLabSample; repaired: CounterLabSample | null; selected: number; onChoose: (index: number) => void }) {
  return <div className="counter-possessions" role="group" aria-label={repaired ? "Possessions, original then repaired" : "Possessions"}>{sample.possessions.map((item) => {
    const after = repaired?.possessions.find((other) => other.index === item.index);
    const name = `Possession ${item.index + 1}: ${after ? `original ${endingLabel(item).toLowerCase()}, repaired ${endingLabel(after).toLowerCase()}` : endingLabel(item)}${item.index === 0 ? " · exact drawn spots" : ""}`;
    return <button key={item.index} type="button" aria-pressed={selected === item.index} aria-label={name} title={name} onClick={() => onChoose(item.index)}>
      <span>{item.index + 1}</span><i data-result={item.result}><OutcomeIcon result={item.result} /></i>{after ? <><small aria-hidden="true">→</small><i data-result={after.result}><OutcomeIcon result={after.result} /></i></> : null}
    </button>;
  })}</div>;
}
