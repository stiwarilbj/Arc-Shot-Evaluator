import { ArrowLeftRight } from "lucide-react";
import { teamPaint, type Team, type TeamColors } from "./teams.ts";
import { TEAM_NAMES, teamCount } from "./teamList.ts";
import type { Contact } from "./types.ts";

export function TeamDot(p: { team?: Team; colors?: TeamColors }) {
  return (
    <i
      className="ff-team-dot"
      data-team={p.team}
      style={{ background: teamPaint(p.team, p.colors) ?? "transparent" }}
    />
  );
}
// What the player colors mean, with the correction for a wrong guess
export function TeamKey(p: {
  contacts: Contact[];
  colors?: TeamColors;
  onSwap: () => void;
}) {
  if (!teamCount(p.contacts, "home") && !teamCount(p.contacts, "away"))
    return null;
  return (
    <div className="ff-team-key" role="group" aria-label="Teams">
      {(["home", "away"] as const).map((team) => (
        <span key={team} data-team={team}>
          <TeamDot team={team} colors={p.colors} />
          {TEAM_NAMES[team]} {teamCount(p.contacts, team)}
        </span>
      ))}
      <button
        aria-label="Swap home and away"
        title="Swap home and away · The home team is drawn white"
        onClick={p.onSwap}
      >
        <ArrowLeftRight size={14} />
      </button>
    </div>
  );
}
