# Shot release evaluation

Playbook and Counter Lab share engine version 8. Saved version-1 drawings and
the interface are unchanged. Release records are internal, in-memory simulation
evidence; neither build uses a server or external model for this calculation.

## Evidence and timing

`beginShot` creates provisional setup quality. `updateShot` evaluates the actual
release boundary after coordinated movement, using court-feet velocities and
current positions. `ballState.releaseContext` and `frame.shotRelease` carry the
same deeply frozen, value-only record. Counter Lab summaries retain it once per
trial, rather than repeating it in every replay sample.

The record includes the shooter, hoop, distance, rating for that shot location,
badges, spacing score, and recent executed movement IDs/sequences/timestamps.
An authored movement that never started cannot earn a movement badge bonus.
Confirmed passes and handoffs record the receiver's position, velocity, nearest
defender gap, and actual catch time. Failed transfers cannot supply catch evidence.
Catch evidence remains available even when defenders move away before release.

Each defender records position, velocity, a unit direction toward the shooter,
signed approach speed, relative closing speed, goal-side alignment, and badge
pressure. Positive approach speed means movement toward the shooter; lateral
and retreating motion contribute no additional closeout penalty. Relative
closing speed is diagnostic evidence, avoiding double-counting shooter motion
in the defender modifier. Coincident centers use a zero direction vector.

## Scoring rules

Existing range, defender-gap, defensive-badge, spacing, rating, offensive-badge,
rating-cap and rounding rules remain, with these explicit simulation heuristics:

- Closeout motion subtracts at most 6 points, weighted by approach speed up to
  15 feet/second and proximity inside 12 feet. Use the strongest closeout;
  defender-ID ordering breaks ties deterministically.
- Shooter motion above 2.5 feet/second subtracts up to 4 points (2 for finishes),
  reaching the cap at 19 feet/second.
- A catch is settled after 150 ms with shooter speed at most 2.5 feet/second.
  During the existing 1,150 ms recent-catch window, an unsettled catch subtracts
  2 points. Catch-and-shoot's existing 6-point bonus requires a settled catch.

Every applied contribution records its points and supporting inputs, including
caps and final clamping/rounding. Contributions sum to the final integer score.
The result is **not a calibrated probability**; it does not model hand height,
body orientation, balance, or biomechanics absent from the simulation.

After release, the record and score stay unchanged by marker/attribute edits,
settings, interpolation, and shot results. Checkpoint cloning restores deep
freezing, and worker response validation checks the record against the displayed
shooter, score, phase and session time. Frame rendering checks shot existence,
never score truthiness, so zero cannot trigger live recalculation.

## Regression checks

Run `npm run test:shot-release` from `frontend/` for signed closeouts at identical
positions, lateral movement, settled/hard-cut and contested catches, exact
150/1,150 ms boundaries, evidence accounting, nested immutability, pre/post-release
edits, checkpoint restoration, genuine zero releases, and corrupted worker data.
The full test command also covers all 24 starters, worker/direct parity,
deterministic sessions, and the existing verified switch/slip repair fixture.

The settings fixture retains previous congestion-planning hashes and adds
`releaseContextSha256`/`releaseContextSteps`. Before updating, the previous
engine's 52 traces were checked against their historical hashes. Outcomes may
change because evaluation now uses actual release positions and motion rather
than freezing during setup: 29 final scores changed by between −7 and +1 points,
and one adaptive possession changed its release time. The existing switch/slip
repair fixture still passes its simulation-evidence checks.
Engine-version changes invalidate in-memory trial
caches and older simulation sessions.

## Offense AI levels

The optional `offenseAI` setting changes how the offense chooses an action, never how
a release is scored. `offenseAI.ts` imagines each available shot, pass, and drive
against defenders that keep moving, prices the contact a driver would meet, and
ranks the resulting looks by expected return around the 68-quality make line. Pro
compares single actions. Elite also looks one action ahead for its five best ideas,
rereads more often, and may add up to six actions in seven seconds instead of four
in five. Omitting the setting, or choosing `standard`, keeps the original reads.

With `aiVersion: 2` the offense also keeps reading during its own dribble. A drive
that stops gaining real ground becomes a new direction, a pass, or a shot, and a
handler cut off twice on one touch must pass or shoot. Elite may take eight actions in
eight seconds, holds out for a better look while time allows, and waits up to 0.9
seconds for a covered drawn pass before trying something else. Moves pinned to that
pass in Timing wait with it, so they still start together. Small seeded
differences settle reads that are nearly even, so new possessions vary while a
recorded one repeats. `getOffenseReads` reports the ranking without changing the run.

Run `npm run test:playbook-ai` from `frontend/`. It checks that standard matches the
original behavior, that the smarter levels replay exactly from a recording, that
first-version recordings still match a stored fingerprint, that steals and paused
reads behave, and that better levels help their own team across all 24 starters.

Each cell below is 288 simulated possessions: 24 starters, three schemes, and four
coverages, with every player rated 3, one fixed seed, `aiVersion: 2`, and steals on. It
shows average shot quality, the share of possessions that ended in a make, then the
share that ended in a steal. These compare AI levels with each other; they do not
predict real games.

| Offense | Standard defense | Pro defense | Elite defense |
| --- | --- | --- | --- |
| Standard | 43.0 · 3% · 0% | 40.9 · 1% · 3% | 40.1 · 1% · 5% |
| Pro | 68.7 · 77% · 0% | 67.7 · 65% · 1% | 64.4 · 22% · 3% |
| Elite | 68.9 · 79% · 0% | 68.0 · 69% · 1% | 65.1 · 26% · 4% |
