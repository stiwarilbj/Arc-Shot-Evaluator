# Accuracy and review protocol

ARCade Hoops reports four different things for a shot:

- `outcome` is the observed make, miss, or review state. The website shows it as
  **Actual**, apart from its **Predicted** result.
- `confidence` (also exported as `observation_confidence`) describes the
  evidence for that state: ball tracking, rim geometry, pose association, and
  whether the trajectory completed.
  A clearly tracked wide miss can therefore remain high-confidence even when
  its mechanics look poor.
- `evidence.shot_quality` describes visible mechanics and trajectory quality.
  It never changes observation confidence.
- `evidence.shooting_hand` is a sequence-level wrist association with its own
  confidence; ties are reported as `unknown`.
- `evidence.temporal_mechanics` contains release timing, elbow extension,
  follow-through duration, body alignment, and per-joint motion ranges when
  enough pose frames are visible.
- `prediction.status` is `unavailable_unvalidated` until a model has passed a
  held-out validation and calibration review. The observed make rate remains
  available as `summary.observed_ft_pct` (with `summary.fg_pct` retained for
  older exports).

Each analysis stores `analysis_version`, detector/pose `models`, `processing_mode`, source timing
metadata, and a separate `source_original` artifact. When cadence conversion is
required, near-identical inserted frames are retained for playback but excluded
from observed evidence. Scene cuts reset tracking
and incomplete or rim-less attempts remain `review` records when a release-like
trajectory was found. Metric values include `metric_availability` and
`metric_uncertainty`; a missing value is not replaced with an average.

User corrections are written to `sessions/<id>/corrections.json`. The original
model evidence is retained, and reads apply corrections as a separate
provenance layer. A correction can change an outcome or release frame without
rewriting the original video or detector trace. Jump-shot reviews can also
assign shooter, teammate, opponent, or official roles to persistent tracks so
a nearby referee or teammate is not counted as a defender.

## Website results on the supplied clips

The website reports `evidence.shot_prediction` (where the arc was heading) and
`outcome` with `evidence.outcome_assessment` (what the ball and net did). They
use different frames. The prediction stops when the ball reaches rim height and
the result starts there, so neither can copy the other.

A person watched each supplied clip to set the expected result. Every example
gives the results below in Normal and Deep, both as a supplied example and as
an upload. `npm run test:shot-outcomes` checks the prepared data against them.
`node scripts/test-shot-results-browser.mjs` checks what a built website shows for
every example and for sample uploads. Its header explains how to run it.

| Clip | Predicted | Actual | Watched result |
| --- | --- | --- | --- |
| Example 01 | Will go in | Made it | Make |
| Example 02 | Will miss | Missed | Miss off the back of the rim |
| Example 03 | Will go in | Missed | On target, bounced up, and fell in front of the net |
| Example 04 | Will go in | Made it | Make |
| Example 05 | Will miss | Missed | Miss off the back of the rim |
| Example 06 | Will go in | Made it | Make |
| Example 07 | Will go in | Made it | Make |
| Example 08 | Will miss | Missed | Miss |
| Example 09 | Will go in | Made it | Make |
| Example 10 | Will miss | Missed | Airball |
| Example 11 | Will go in | Made it | Make |
| Example 12, first shot | Will go in | Missed | On target, then rimmed out |
| Example 12, second shot | Will go in | Made it | Make, with a camera cut in mid-air |

`examples/20.0-26.0.mp4` is not in the hosted grid. Its first shot reads as a
make. Its second reads **Can’t tell** because the clip ends before the ball
comes down.

These clips also set the thresholds, so they show that the analyzer handles
them. They are not a held-out accuracy score. All of them are broadcast free
throws. Phone footage, three-pointers, layups, bank shots, and views from
straight behind the hoop have no measured accuracy yet. The prediction compares
the arc with the hoop in the picture and doesn’t model bounces off the rim or
backboard, so a shot that rattles in or banks in can show **Will miss** and
**Made it**.

## Jump-shot mode

The landing page defaults to `free_throw`; `jump_shot` is captured per queued
upload and can be selected for three-pointers or mid-range jump shots. ARCade Hoops
tracks gather, takeoff, release, follow-through, landing, all visible players,
and the hands of likely opponents. Defender distance and approach speed are
reported in projected image units until court calibration and player identity
are reviewed. A missing defender track is reported as unknown and never treated
as an open shot.

Shot distance is the horizontal court-plane distance from the shooter’s last
floor contact before release to the basket ground projection. A four-point
manual court calibration can be saved from the shot panel; NBA, WNBA, NCAA,
FIBA, high-school, custom, and unknown presets are supported. Marking the
basket ground projection gives a calibrated court-plane result; if it is not
marked, ARCade Hoops labels the rim-center projection as review-only. Measurements stay
unavailable when the court projection is underconstrained. Three-point
classification keeps a line-width uncertainty band and sends close calls to
review.

Jump-shot output contains two leakage-safe prediction records: `release` and
`release_plus_200ms`. Both remain `unavailable_unvalidated` until separate
models are trained and calibrated on the rights-cleared dataset described in
`training/jump_shots/`. The model registry starts empty by design. Mechanics
quality is descriptive until outcome-blinded coaching labels validate an
aggregate score; visible timing and motion components remain available when
their evidence supports them.

## Validation dataset

The pilot target is 1,000 free throws from 50 shooters and 10 venues. Store one
row per attempt with shooter, venue, recording session, source frame rate,
outcome, release frame, visibility/occlusion labels, and ball/rim coordinates
around release and rim interaction. Two reviewers adjudicate disagreements.

Splits are by shooter, venue, and recording session so a replay or another clip
of the same player cannot leak into evaluation. Report attempt precision/recall,
make/miss accuracy at automatic-decision coverage, release-frame error,
tracking error, metric availability, Brier score, log loss, and calibration by
recording condition. Compare regularized logistic regression and gradient
boosted trees against population-rate and player-history baselines before
shipping a future-make model.

The initial release gate is a target of at least 95% attempt precision and
recall, and 98% make/miss accuracy at at least 80% automatic-decision coverage
on visually resolvable adjudicated footage. Evaluate unresolved uploads too,
and publish condition-level uncertainty rather than filtering difficult clips.

The jump-shot pilot target is 6,000 attempts from at least 150 shooters and 20
venues, split across amateur, college, and professional cohorts. Keep games,
recording sessions, replays, and duplicate footage together in train,
selection, calibration, and final-test manifests. Required jump-shot gates
include distance MAE ≤0.30 m, defender separation MAE ≤0.30 m, defender speed
MAE ≤0.50 m/s, and calibrated release/early-flight probabilities that beat
population and eligible player-history baselines on held-out Brier score and
log loss. These are targets, not current results.

The temporal tracker is a basketball-specific implementation point for the
[TrackNet starting paper](https://arxiv.org/abs/1907.03698). Any camera
calibration upgrade should follow the constraints in the
[OpenCV calibration documentation](https://docs.opencv.org/4.13.0/d9/d0c/group__calib3d.html),
and future probability outputs should use held-out calibration methods such as
those discussed in [On Calibration of Modern Neural Networks](https://proceedings.mlr.press/v70/guo17a.html).
