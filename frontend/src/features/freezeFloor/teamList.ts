import {
  swapTeam,
  teamRank,
  type Team,
  type TeamColors,
} from "./teams.ts";
import type { Contact, FloorProject } from "./types.ts";

export const TEAM_NAMES: Record<Team, string> = {
  home: "Home",
  away: "Away",
  other: "Neither team",
};
export const teamCount = (contacts: readonly Contact[], team?: Team) =>
  contacts.filter((c) => c.team === team).length;
// Home first, then away, then everyone else
export function byTeam(contacts: readonly Contact[]) {
  const groups = new Map<Team | undefined, Contact[]>();
  for (const c of [...contacts].sort(
    (a, b) => teamRank(a.team) - teamRank(b.team),
  ))
    groups.set(c.team, [...(groups.get(c.team) ?? []), c]);
  return [...groups];
}
type Sides = Pick<FloorProject, "contacts" | "teamColors">;
export const swapSides = ({ contacts, teamColors }: Sides): Sides => ({
  contacts: contacts.map((c) =>
    c.team ? { ...c, team: swapTeam(c.team) } : c,
  ),
  ...(teamColors
    ? { teamColors: { home: teamColors.away, away: teamColors.home } }
    : {}),
});
/** Whether uniforms keep the sides they had before · Undefined when they cannot tell */
export function sidesAgainst(found?: TeamColors, earlier?: TeamColors | null) {
  if (!found || !earlier) return undefined;
  const same = (a?: string, b?: string) => Number(!!a && a === b),
    kept = same(found.home, earlier.home) + same(found.away, earlier.away),
    crossed = same(found.home, earlier.away) + same(found.away, earlier.home);
  return kept === crossed ? undefined : kept > crossed ? "same" : "swapped";
}
/** Colors already known stay · A side seen for the first time adds its own */
export const joinColors = (
  known?: TeamColors,
  found?: TeamColors,
): TeamColors => ({
  home: known?.home ?? found?.home,
  away: known?.away ?? found?.away,
});
// What the sorting found, for the message after a picture is read
export function teamSummary({ contacts, teamColors }: Sides) {
  const home = teamCount(contacts, "home"),
    away = teamCount(contacts, "away"),
    other = teamCount(contacts, "other");
  if (!home && !away)
    return contacts.length > 1
      ? "Teams not told apart · Pick them in the player list"
      : "";
  return [
    `${home} home and ${away} away`,
    other ? `${other} on neither team` : "",
    home && teamColors?.home && teamColors.home !== "white"
      ? `Nobody wears white, so the lighter ${teamColors.home} team is shown as home`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
