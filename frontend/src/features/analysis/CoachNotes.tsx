import { ArrowRightCircle, CheckCircle2, ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { formatUiStatement } from "../../domain/formatUiStatement";
import type { ShotAnalysis, ShotCoaching } from "../../domain/analysisTypes";

interface CoachNotesProps {
  shot: ShotAnalysis;
}

const ICONS = {
  positive: CheckCircle2,
  action: ArrowRightCircle,
  consistency: ArrowRightCircle,
};

function evidenceText(evidence: ShotCoaching["tips"][number]["evidence"]) {
  if (!evidence) return "Coaching cue";
  if (evidence.metric === "session.attempts") {
    const count = Number.parseInt(evidence.value, 10);
    return `${Number.isFinite(count) ? count : evidence.value} analyzed ${count === 1 ? "shot" : "shots"}`;
  }
  const frames = evidence.frame_start !== undefined && evidence.frame_end !== undefined
    ? ` · frames ${evidence.frame_start}-${evidence.frame_end}`
    : "";
  return `${evidence.label} ${evidence.value}${frames}`;
}

export function CoachNotes({ shot }: CoachNotesProps) {
  const coaching = shot.coaching;
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const tips = useMemo(() => {
    if (!coaching) return [];
    const seen = new Set<string>();
    return coaching.tips.filter((tip) => {
      const key = formatUiStatement(tip.text).toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [coaching]);
  const sources = useMemo(() => new Map(coaching?.sources.map((source) => [source.id, source])), [coaching]);

  useEffect(() => setExpanded(false), [shot.id, coaching]);

  if (!coaching) return null;
  const matchedLabel = `${sources.size} ${sources.size === 1 ? "source" : "sources"}`;

  return (
    <section className={`coach-notes ${coaching.limited ? "coach-notes-limited" : ""}`} aria-label={`Coach Notes for Shot ${shot.id}`}>
      <div className="coach-notes-main">
        <h2>Coach Notes <span className="coach-rag-label">RAG</span></h2>
        <p className="coach-intro">{formatUiStatement(coaching.intro)}</p>
        <ul className="coach-tip-list">
          {tips.map((tip) => {
            const Icon = ICONS[tip.tone];
            return (
              <li className={`coach-tip coach-tip-${tip.tone}`} key={tip.id}>
                <Icon size={17} aria-hidden="true" />
                <span>{tip.text}</span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="coach-source-footer">
        <div className="coach-source-heading">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setExpanded((current) => !current)}
          >
            Why these tips? {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </button>
          <span>{matchedLabel}</span>
        </div>

        {expanded ? (
          <div className="coach-source-details" id={detailsId}>
            {tips.map((tip, index) => (
              <div className="coach-source-list" key={tip.id}>
                <strong>
                  <span>{index + 1}. {tip.topic ?? "Practice check"}</span>
                  {tip.similarity != null && <span>{Math.round(100 * tip.similarity)}% match</span>}
                </strong>
                {tip.evidence && <p>{evidenceText(tip.evidence)}{tip.supporting_measurement && ` · ${tip.supporting_measurement}`}</p>}
                {tip.comparison && <p>{tip.comparison}</p>}
                {tip.source_ids.map((id) => {
                  const source = sources.get(id);
                  if (!source) return null;
                  return source.url ? (
                    <a key={id} href={source.url} target="_blank" rel="noreferrer" title={source.publisher}>
                      {source.title}<ExternalLink size={12} aria-hidden="true" />
                    </a>
                  ) : <span key={id}>{source.title}</span>;
                })}
              </div>
            ))}
            {tips.some((tip) => tip.similarity != null) && (
              <p>Match shows how closely your measurements fit a drill. It doesn’t predict a make. Camera estimates can vary.</p>
            )}
            <button className="coach-hide-details" type="button" onClick={() => setExpanded(false)}>Hide details</button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
