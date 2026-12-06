# [ARCade Hoops](https://stiwarilbj.github.io/Arc-Shot-Evaluator/)

> 🌐 **Live Website:** [Open ARCade Hoops →](https://stiwarilbj.github.io/Arc-Shot-Evaluator/)

[![ARCade Hoops: See your game from every angle · Shot Analyzer, Playbook, Counter Lab, and Guess the Jumper](frontend/public/assets/arcade-hoops-social-card.png)](https://stiwarilbj.github.io/Arc-Shot-Evaluator/)

ARCade Hoops is a free basketball toolkit for reviewing shooting footage, designing plays, testing defenses, playing quick basketball games, and making private silhouette clips and quizzes · Use it in the browser or run the downloaded app for full local shot analysis and video processing

The hosted Shot Analyzer uses ball flight and prepared player tracks to find the shooter in supplied examples · Open **Tracking** to jump to the estimated motion start or release · Normal is the default, and Deep samples the most frames · The overlay stays hidden when the shooter is ambiguous · Examples recheck the rim when possible and estimate entry angle, release speed and height, and arc peak · The tracked shooting arm supports elbow extension at release and follow-through duration · Hosted uploads scan for the ball and rim around possible releases to estimate entry angle

When the ball disappears near the rim, the analyzer can estimate the angle from its visible descent. Measurement rows show a single value. If the footage provides too little evidence, the row explains why an angle is unavailable.

The app opens in **Shot Analyzer** · Use **Try other tools** above the upload controls or select the **ARC** logo for demos

The hosted analyzer shows **Make** or **Miss** when it tracks the ball through the net or clearly past it. A consistent partial trajectory can yield **Likely Make** or **Likely Miss**. **Review** means the footage gives too little evidence to favor either outcome. The **Tracking** view explains the decision.

**Observed FT%** uses observed makes and misses. The session overview lists trajectory predictions separately. **Future FT%** requires a validated forecasting model and is currently unavailable.

The shot evidence panel lets you correct an outcome, release frame, or shooter label, and add a missed attempt at a frame. These review corrections stay in the browser or downloaded app; exports retain the original model evidence.

Drag the Shot Analyzer’s playback bar to scrub through a clip. The bar follows the video smoothly during playback. Press **Tab** to move between controls and see which one has keyboard focus.

For hosted uploads, use a video your browser can decode, preferably H.264 MP4 · The downloaded app normalizes orientation and playback formats where supported

**Clear queue** keeps the running analysis · New results leave the open review in place · Shot thumbnails and evidence buttons can return to the same moment as often as needed

On GitHub Pages, add personal videos again after a reload · The downloaded app reconnects to analyses already sent to the local worker

## Find your tool

| **Workspace**                                                                        | **What you can do**                                                                                           |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| [Shot Analyzer](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#shot-analyzer)      | Upload footage, review detected poses and shot evidence, and export shot data |
| [Playbook](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#playbook)                | Draw and simulate plays, choreograph timing, rehearse roles, teach reads, check spacing, connect bait to payoff, build walkthroughs, and exchange player responsibilities across endings |
| [Counter Lab](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#counter-lab)          | Test defenses, follow recorded openings through a possession, compare repairs, and replay a defender’s dilemma |
| [Others → Guess the Jumper](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#jumper) | Mask and edit jumpshots, keep a private library, and guess the shooter · Desktop and split-screen layouts fit without page scrolling |

**[Others → Freeze Floor](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#freeze-floor)** · Choose photos or video stills, link one to an NBA half-court, correct landmarks with [pixel mismatch, leave-one-out court-shift, and coordinate range labels](docs/freeze-floor.md#use-the-editor), review [pixel-matched player suggestions, ankle evidence, box-margin and photo-edge labels, and confidence warnings](docs/freeze-floor.md#use-the-editor), including clear manual-contact guidance when no person box or usable ankle passes review, flag sensitivity ranges that extend beyond landmark coverage, show measurement coverage, measure approximate spacing with repeat-endpoint and duplicate-distance protection, save privately, and download [PNGs with wrapped titles and full photo credits](docs/freeze-floor.md#use-the-editor) · Fits desktop and split-screen windows without page scrolling · Save labels and **Save / Discard / Cancel** prompts follow actual edits, including undo/redo · [Private projects](docs/freeze-floor.md#private-projects) keep stable card ordering, open with a single-record lookup, and reject stale image loads after another tab saves or deletes a project · [Model downloads](docs/freeze-floor.md#models-and-privacy) offer retry after stalls · Automatic alignment remains experimental

**[Games → Shotform Jenga](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#games/shotform-jenga)** · Stabilize an animated shot one adjustment at a time, compare three repetitions, and take on two-area then three-area challenges as you advance · Fits desktop and split-screen windows without page scrolling

## More details

- [Feature and setup guide](docs/feature-guide.md)
- [Playbook and Counter Lab replay exports](docs/simulation-export.md)
- [Accuracy and evidence protocol](docs/accuracy.md)
- [ARCade Hoops architecture](docs/architecture.md)
- [Guess the Jumper editor guide](docs/jumper-editor.md)
- [Freeze Floor use and accuracy guide](docs/freeze-floor.md)

## Run locally

Install Node.js 22.18+, `uv`, Git, and zsh · From the project folder, run:

```sh
./scripts/setup.sh
./scripts/start.sh
```

Open <http://127.0.0.1:7888> · See the [full setup guide](docs/feature-guide.md#run-the-downloaded-app) for details
