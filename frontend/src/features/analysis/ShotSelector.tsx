import { useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { AnalysisSession, ShotAnalysis } from "../../domain/analysisTypes";
import { ACTUAL_LABELS, PREDICTED_LABELS, shotCalls } from "../../domain/shotReview";

interface ShotSelectorProps {
  session: AnalysisSession;
  selected: number;
  onSelect: (index: number) => void;
}

export function ShotSelector({ session, selected, onSelect }: ShotSelectorProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const selectedId = session.shots[selected]?.id;

  useEffect(() => {
    const list = listRef.current;
    const card = selectedRef.current;
    if (!list || !card) return;
    // The first callback comes right away, and later ones when the strip changes width.
    const reveal = new ResizeObserver(() => {
      const strip = list.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      if (bounds.left < strip.left || bounds.width > strip.width) list.scrollBy({ left: bounds.left - strip.left });
      else if (bounds.right > strip.right) list.scrollBy({ left: bounds.right - strip.right });
    });
    reveal.observe(list);
    return () => reveal.disconnect();
  }, [selected, selectedId]);

  if (!session.shots.length) return null;
  return (
    <section className="shot-selector" aria-label="Shot attempts">
      <button className="icon-button" type="button" disabled={selected === 0} onClick={() => onSelect(Math.max(0, selected - 1))} aria-label="Previous shot"><ChevronLeft size={20} /></button>
      <div className="shot-selector-list" ref={listRef}>
        {session.shots.map((shot: ShotAnalysis, index) => {
          const { predicted, actual } = shotCalls(shot);
          return <button
            key={shot.id}
            ref={selected === index ? selectedRef : undefined}
            type="button"
            className={`shot-option ${selected === index ? "is-selected" : ""}`}
            onClick={() => onSelect(index)}
          >
            {session.artifacts.thumbnails[index] ? (
              <img src={session.artifacts.thumbnails[index]} alt="" />
            ) : (
              <span className="shot-option-placeholder" aria-hidden="true">Manual</span>
            )}
            <span className="shot-option-number">{String(shot.id).padStart(2, "0")}</span>
            <span>Predicted <strong className={`text-${predicted.outcome}`}>{PREDICTED_LABELS[predicted.outcome]}</strong></span>
            <span>Actual <strong className={`text-${actual.outcome}`}>{ACTUAL_LABELS[actual.outcome]}</strong></span>
          </button>;
        })}
      </div>
      <button className="icon-button" type="button" disabled={selected >= session.shots.length - 1} onClick={() => onSelect(Math.min(session.shots.length - 1, selected + 1))} aria-label="Next shot"><ChevronRight size={20} /></button>
    </section>
  );
}
