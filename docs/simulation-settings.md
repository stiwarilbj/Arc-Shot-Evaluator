# Simulation settings boundaries

Playbook and Counter Lab use the same browser engine on both hosted and
downloaded builds. `createSimulationRun`, the factory returned by
`prepareSimulationRun`, and `setSimulationRunSettings` reject invalid runtime
settings with a field-specific `TypeError` before changing simulation state.
Advancing with explicit settings uses the same update boundary before the
fixed-step movement loop. No validator is added to individual movement steps.

Required values:

- `offenseOffBall`: `off`, `spacing`, `cuts`, or `read-react`.
- `defenseStrategy`: `off`, `contain`, `help`, `switch`, `trap-rotate`,
  `fight-over`, `go-under`, `drop`, `hedge`, `deny-lanes`, or `protect-paint`.
- `offBallIntensity`: a finite JavaScript number. Strings, booleans, boxed
  numbers, `NaN`, and infinities are rejected. Existing finite-value clamping in
  movement calculations is retained; fractional values and finite numbers
  outside the UI's 0–100 range keep their prior simulation behavior.
- `automaticActions`: an object containing boolean `screen`, `handoff`,
  `pickRoll`, and `offBallScreen` fields. Missing flags are not silently disabled.

Omitted/undefined `defenseScheme` keeps the `auto` default; otherwise it must be
`auto` or a scheme from the engine's `DEFENSE_SCHEME_ORDER`. Omitted/undefined
`offenseMode` keeps `adaptive`; otherwise it must be `adaptive` or `scripted`.
Omitted/undefined `offenseAI` and `defenseAI` mean `standard`; otherwise each must
be `standard`, `pro`, or `elite`. Standard is the engine's earlier behavior exactly,
so recordings without these fields still replay under the same engine version.
Normalized settings leave `standard` out. Scripted offense ignores `offenseAI`, and
`defenseStrategy: "off"` ignores `defenseAI`. Playbook starts from
`PLAYBOOK_DEFAULT_SETTINGS` (both `elite`). Counter Lab also starts at `elite` with
`aiVersion: 4` and steals on; with both sides on `standard` it uses
`DEFAULT_SIMULATION_SETTINGS`, which omits them, as tests and other callers do. Saved Read Coach and walkthrough
settings accept the same three values in the browser and the Python API.

`aiVersion` picks the generation of Pro and Elite play: omitted or `1` is the first,
`2` is the second, `3` is the third, and `4` is the current one. Recordings replay by
running the engine again, so each keeps the version it was saved with and still replays
step for step under the same engine version. Versions 3 and 4 also give threes their own
make line at every AI level, so they stay on the record even when both teams are
Standard; normalization drops version 2 there. `steals` (boolean, version 2 or later)
lets Pro and Elite defenders intercept passes and, in version 4, strip a dribble caught
between two of them near the rim. Playbook always sends version 4 with steals on by
default; any other value is rejected in the browser, the worker, and the API.

`avoidSchemes` (version 3 or later, Pro or Elite defense, `auto` scheme) lists up to all ten
schemes, each once and never `auto`, that Auto should leave for this possession. The
board fills it with the last three defenses you scored on. It is fixed when a run
starts, like the scheme itself, and ignored when it would leave nothing to choose.
Explicit null values are malformed, rather than omitted options. Existing
unrelated extra properties do not affect validation or movement.

Validate first, then enforce scripted mode's disabled off-ball improvisation
and automatic actions. This prevents those overrides from concealing bad input.
On updates, even the fixed defense scheme and overridden scripted fields must
be valid. A valid scheme change still cannot change a run's initial scheme.

Normalization compares effective values before allocating new settings or
rebuilding frames. Unchanged values retain both objects. Validation precedes
attribute refresh, assignment changes, route invalidation, and clock advancement,
so a rejected update preserves the active run. Caller settings remain unmodified
and nested automatic flags are copied; reusing a caller object after mutation
does not bypass validation. No UI controls or saved drawing format change.

Run `npm run test:simulation-settings` from `frontend/`. The regression rejects
malformed objects, enums, missing/non-boolean flags, and nonfinite intensity
across direct/prepared/update/advance boundaries, including scripted overrides.
It checks unchanged state on errors, retrying corrected inputs, caller isolation,
defaults, and the unchanged-settings fast path. The release-context fixture
compares exact hashes of every recorded display/diagnostic sample through
completion in 52 scenarios across all 24 starters, covering every
strategy, scheme, off-ball style, flag combination, and representative intensities.
The tests hold the random input for `auto` scheme selection fixed; ordinary
automatic selection retains its existing randomness. Historical pre-validation
hashes, dependency-engine hashes, ball-state-engine hashes, and coordinated-defense
hashes are retained for before/after audits. Dependency scheduling, authoritative
ball control, coordinated defensive duties, congestion planning, and release-time
shot evaluation intentionally change timing, possession diagnostics, and some
outcomes. See
[action dependencies](playbook-action-dependencies.md),
[ball state](playbook-ball-state.md),
[defensive responsibilities](playbook-defense.md),
[movement congestion](playbook-congestion.md), and
[shot release evaluation](playbook-shot-evaluation.md).

## Elapsed-time advancement

`advanceSimulationState` and `advanceSimulationRun` reject nonfinite elapsed
milliseconds with a `TypeError` before inspecting completion or changing settings,
attributes, frames, or the fixed-step accumulator. This includes `NaN` and both
infinities, even on completed runs. Runtime non-number values are not coerced.
The caller can resume with valid input against the unchanged run.

Finite zero and negative deltas remain no-ops. Positive deltas still contribute
at most 50 ms per call, and tiny fractional deltas accumulate with the existing
fixed-step tolerance. Run `npm run test:simulation-advancement` from `frontend/`
to check rejection, frame preservation, resumption, fractional accumulation,
completed runs, and the unchanged positive-delta cap through both entry points.
