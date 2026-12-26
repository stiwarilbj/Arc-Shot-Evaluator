import { swapTeam } from "./teams.ts";
import { nextContactLabel, type Contact, type FloorProject } from "./types.ts";

type ImageSize = Pick<FloorProject, "width" | "height">;
function evidence(a: Contact, b: Contact, image: ImageSize) {
  // Use an isotropic pixel radius that scales with the shorter image edge
  // Equal horizontal/vertical distances must agree on wide and portrait photos
  const distance = Math.hypot(
    (a.image.x - b.image.x) * image.width,
    (a.image.y - b.image.y) * image.height,
  );
  const near = distance < 0.035 * Math.min(image.width, image.height);
  if (!a.box || !b.box)
    return { possible: near, strong: false, overlap: undefined };
  const x = a.box,
    y = b.box;
  const intersection =
    Math.max(0, Math.min(x[2], y[2]) - Math.max(x[0], y[0])) *
    Math.max(0, Math.min(x[3], y[3]) - Math.max(x[1], y[1]));
  const overlap =
    intersection /
    ((x[2] - x[0]) * (x[3] - x[1]) +
      (y[2] - y[0]) * (y[3] - y[1]) - intersection);
  const withinBox = (c: Contact) =>
    c.image.x >= c.box![0] &&
    c.image.x <= c.box![2] &&
    c.image.y >= c.box![1] &&
    c.image.y <= c.box![3];
  return {
    possible: (near && overlap >= 0.25) || overlap >= 0.85,
    strong: near && overlap >= 0.85 && withinBox(a) && withinBox(b),
    overlap,
  };
}

export function mergeContactProposals(
  existing: Contact[],
  proposals: Contact[],
  image: ImageSize,
  // Uniform colors already settled which side is which
  sidesKnown = false,
) {
  if (
    !Number.isFinite(image.width) ||
    !Number.isFinite(image.height) ||
    image.width <= 0 ||
    image.height <= 0
  )
    throw Error("Cannot match player proposals · Invalid image dimensions");
  // Compare against the original contacts, never against an earlier addition
  // from the same detection batch · Box agreement is a heuristic, not identity
  const pairs = proposals.map((p) => existing.map((c) => evidence(p, c, image)));
  const candidates = pairs.map((row) =>
    row.flatMap((e, i) => (e.strong ? [i] : [])),
  );
  const claims = existing.map(
    (_, i) => candidates.filter((c) => c.includes(i)).length,
  );
  const competes = (
    winner: ReturnType<typeof evidence>,
    other: ReturnType<typeof evidence>,
  ) =>
    other.possible &&
    (other.overlap === undefined || winner.overlap! - other.overlap < 0.15);
  const matched = proposals.map((_, i) => {
    const [match, ...more] = candidates[i];
    return match !== undefined &&
      !more.length &&
      claims[match] === 1 &&
      !pairs[i].some((e, j) => j !== match && competes(pairs[i][match], e)) &&
      !pairs.some((row, k) => k !== i && competes(pairs[i][match], row[match]))
      ? match
      : undefined;
  });
  // Without colors to go by, teams swapped by hand show in the matched players
  const agreement = matched.reduce((sum: number, match, i) => {
    const mine = match === undefined ? undefined : existing[match].team,
      theirs = proposals[i].team;
    if (!mine || !theirs || mine === "other" || theirs === "other") return sum;
    return sum + (mine === theirs ? 1 : -1);
  }, 0);
  const swapped = !sidesKnown && agreement < 0;
  if (swapped)
    proposals = proposals.map((c) =>
      c.team ? { ...c, team: swapTeam(c.team) } : c,
    );
  const contacts = [...existing];
  const resolved: (Contact | undefined)[] = [];
  const review = new Set<string>();
  let omitted = 0;
  for (const [i, proposal] of proposals.entries()) {
    const match = matched[i];
    if (match !== undefined) {
      // Keep the original identity, corrected location, and grounding status
      // while preserving the first source ankle evidence for the retained contact
      const previous = existing[match];
      const addAnkles = proposal.proposalAnkles && !previous.proposalAnkles;
      const addEdges = proposal.boxImageEdges?.length && !previous.boxImageEdges;
      const addTeam = !!proposal.team && !previous.team;
      const addAnkleMarginReview =
        proposal.proposalAnkleOutsideBoxWithinMargin === true &&
        previous.proposalAnkleOutsideBoxWithinMargin !== true;
      if (addAnkles || addEdges || addAnkleMarginReview || addTeam) {
        const updated = {
          ...previous,
          ...(addTeam ? { team: proposal.team } : {}),
          ...(addAnkles
            ? {
                proposalAnkles: proposal.proposalAnkles,
                proposalAnkleKeypointCount:
                  proposal.proposalAnkleKeypointCount ??
                  (proposal.proposalAnkles!.length as 1 | 2),
              }
            : {}),
          ...(addAnkleMarginReview
            ? { proposalAnkleOutsideBoxWithinMargin: true }
            : {}),
          ...(addEdges
            ? {
                boxImageEdges: proposal.boxImageEdges,
                boxTouchesImageEdge: true,
              }
            : {}),
        };
        contacts[match] = updated;
        resolved[i] = updated;
      } else resolved[i] = previous;
      continue;
    }
    let addition: Contact | undefined;
    if (contacts.length < 40) {
      addition = {
        ...proposal,
        label: nextContactLabel(contacts),
        // Feet behind someone stay marked as hidden · Nothing else is settled yet
        status: proposal.status === "hidden" ? "hidden" : "uncertain",
      };
      contacts.push(addition);
    } else omitted++;
    resolved[i] = addition;
    const possible = pairs[i].flatMap((e, j) =>
      e.possible ? [existing[j]] : [],
    );
    if (possible.length) {
      possible.forEach((c) => review.add(c.id));
      if (addition) review.add(addition.id);
    }
  }
  // A batch can contain separate overlapping people · Keep both and identify
  // uncertain associations for review instead of arbitrarily choosing one
  for (let i = 0; i < proposals.length; i++) {
    for (let j = i + 1; j < proposals.length; j++) {
      if (evidence(proposals[i], proposals[j], image).possible) {
        if (resolved[i]) review.add(resolved[i]!.id);
        if (resolved[j]) review.add(resolved[j]!.id);
      }
    }
  }
  const warnings: string[] = [];
  if (review.size) {
    const labels = contacts
      .filter((c) => review.has(c.id))
      .map((c) => c.label)
      .join(", ");
    const outcome = review.size === 1
      ? `Player ${labels} has an uncertain match`
      : `Players ${labels} remain separate`;
    warnings.push(
      `Player proposals need review · ${outcome} · Check nearby person boxes and remove any duplicate contacts`,
    );
  }
  if (omitted)
    warnings.push(
      `${omitted} player proposal${omitted === 1 ? "" : "s"} could not be added · 40-contact limit reached · Existing contacts and corrections kept · Remove spectators, then retry automatic proposals or add missing players manually`,
    );
  return { contacts, warnings, swapped };
}
