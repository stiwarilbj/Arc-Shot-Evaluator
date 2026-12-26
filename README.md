# [ARCade Hoops](https://stiwarilbj.github.io/Arc-Shot-Evaluator/)

> 🌐 **Live Website:** [Open ARCade Hoops →](https://stiwarilbj.github.io/Arc-Shot-Evaluator/)

[![ARCade Hoops: See your game from every angle · Shot Analyzer, Playbook, Counter Lab, and Guess the Jumper](frontend/public/assets/arcade-hoops-social-card.png)](https://stiwarilbj.github.io/Arc-Shot-Evaluator/)

ARCade Hoops is a free basketball toolkit for reviewing shooting footage, designing plays, testing defenses, playing quick basketball games, and making private silhouette clips and quizzes · Use it in the browser or run the downloaded app for full local shot analysis and video processing

Open **Shot Analyzer** on the website or in the downloaded app to add basketball videos and run Normal or Deep analysis. Completed clips open in **Pose** when the analyzer can identify the shooter and track their motion.

On GitHub Pages, the browser runs the ball, rim, and pose models on the device. Use a browser-playable format such as H.264 MP4. Add personal clips again after reloading the page. The downloaded app uses the original Python pipeline for format normalization and annotated video exports. Videos stay on your device in both versions.

Every shot shows two answers side by side:

- **Predicted** is where the ball was heading in the air, before it reached the hoop: **Will go in** or **Will miss**.
- **Actual** is what happened: **Made it** or **Missed**. It says **Can’t tell** when the video doesn’t clearly show the ball and net at the hoop, or ends too soon.

They can disagree. A shot that’s on target and then rims out shows **Will go in** and **Missed**. If the actual result is wrong, set it under **What actually happened?** and your makes and misses update. The prediction stays as it was. Predictions come from the website’s analyzer, so shots from the downloaded app show **No prediction** beside their actual result.

On the website, **Normal** and **Deep** check the ball, rim, and net equally closely. Deep also searches the video more often and studies the shooter’s body up close through the release, so it takes longer. Keep the hoop in view for a make or miss. The supplied examples are broadcast free throws, so [other angles and shot types are less tested](docs/accuracy.md#website-results-on-the-supplied-clips).

Select a shot below the video to review **Coach Notes**, measurements, and **Form at release**. The **Analysis Queue** sits below the shot selector. Use the review controls to correct a result, release frame, or shooter label, add notes, or export shot data. Most reviews fit on one laptop screen. On smaller screens, scroll down for the full review. If your browser blocks site storage, notes last only while the review is open.

On GitHub Pages, **Coach Notes** picks three cues from [200 drills across ten shooting skills](docs/feature-guide.md#coach-notes). Try one at a time. Select **Why these tips?** to see the measurements, match scores and sources. A higher match means the drill fits what the camera saw. It doesn’t predict whether you’ll score. If tracking is incomplete, practice or recording checks fill the remaining spots.

Analyzing a clip again rotates the drills. Reopening a saved example keeps its selection. The browser stores recent drill IDs locally for this rotation. The downloaded Python analyzer continues to use its own shooting-guide retrieval.

Select the **ARC** logo for demos or choose another tool from the navigation.

## Find your tool

| **Workspace**                                                                        | **What you can do**                                                                                           |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| [Shot Analyzer](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#shot-analyzer)      | Analyze videos, compare each shot’s predicted and actual result, review the shooter’s pose and release timing, and export shot data |
| [Playbook](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#playbook)                | Draw plays and run them against an adjustable offense and defense AI that can call its own screens, work for a better shot, steal passes, strip a crowded dribble, and change defenses after you score, keep a finished possession as a new play, pause for the best reads, test a play against every defense, see each defender’s job, flip a play to the other side, choreograph timing, rehearse roles, teach reads, check spacing, connect bait to payoff, build walkthroughs, and exchange player responsibilities across endings · The editor fits a desktop or laptop window without page scrolling |
| [Counter Lab](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#counter-lab)          | Run a play up to 16 times against each defense with adjustable offense and defense AI, let the AI find the toughest defenses, watch any possession, try repairs and counters the AI writes, follow recorded openings, and replay a defender’s dilemma |
| [Others → Guess the Jumper](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#jumper) | Mask and edit jumpshots, keep a private library, and guess the shooter · Desktop and split-screen layouts fit without page scrolling |

**[Others → Freeze Floor](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#freeze-floor)** · Open a photo, or [play a video or one of eight example clips and pause it](docs/freeze-floor.md#pause-a-video-and-inspect-the-court) on any frame, and see the players on an overhead court · The app looks for the painted lines, picks the court type (NBA, college, high school, or FIBA), and marks the players’ feet · You then confirm the overlay, snap it to the lines, or [correct landmarks and contacts](docs/freeze-floor.md#use-the-editor), with labels for pixel mismatch, court shift, and limited coverage · A [label on each player](docs/freeze-floor.md#player-labels) names the spot, such as **Left wing** or **Paint**, and can be turned off · Players are told apart from referees, coaches, and spectators and [sorted into teams](docs/freeze-floor.md#teams) by uniform, with the home team in white and the other team in its own color on the picture and the court · A wrong guess is fixed with one swap button or player by player · [Overlapping players](docs/freeze-floor.md#players-who-overlap) are found separately, and one whose feet are hidden gets a question mark · Read the zone and distance to the hoop, measure approximate spacing, and step through a clip with separate corrections on every frame · [Private projects](docs/freeze-floor.md#private-projects) stay on your device, and [PNG downloads](docs/freeze-floor.md#use-the-editor) carry full photo credits · Fits desktop and split-screen windows without page scrolling · Automatic alignment [does not work on every picture](docs/freeze-floor.md#current-release-status) and always needs your review

**[Games → Shotform Jenga](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#games/shotform-jenga)** · Stabilize an animated shot one adjustment at a time, compare three repetitions, and take on two-area then three-area challenges as you advance · Fits desktop and split-screen windows without page scrolling

## More details

- [Feature and setup guide](docs/feature-guide.md)
- [Playbook AI levels, steals, best reads, defense tests, the possession report, and keeping a possession](docs/feature-guide.md#offense-and-defense-ai)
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

Open <http://127.0.0.1:7888/#shot-analyzer> and choose a video. The start script connects the original Python worker to ARCade Hoops through a private local socket.

To set up and run only the [original evaluator](shot-evaluator/README.md) from the repository root:

```sh
./shot-evaluator/scripts/setup.sh
ARC_PORT=7889 ./shot-evaluator/scripts/start.sh
```

See the [full setup guide](docs/feature-guide.md#run-the-downloaded-app) for details.
