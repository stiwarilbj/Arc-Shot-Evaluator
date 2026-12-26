# Freeze Floor · Use and accuracy guide

[Open Freeze Floor](https://stiwarilbj.github.io/Arc-Shot-Evaluator/#freeze-floor) · [Feature guide](feature-guide.md)

## Current release status

The linked editor, pause-and-inspect video player, manual alignment, contact correction, sensitivity-based distances, private project storage, and image downloads work on both frontend targets

The court search, the player search, and the team sorting run locally with bundled neural models · **Automatic alignment is experimental, requires your review of the overlay, and is not a validated measuring instrument**

Checked on 157 pictures that were kept out of training and judged by eye on 25 December 2026:

| Pictures | Court matched | Lines on the paint |
| --- | --- | --- |
| 57 basketball and 63 everyday photographs, many with little or no court in view | 25 | Strong 9 of 9 · Fair 8 of 12 · Weak 1 of 4 |
| 37 frames and photographs supplied with Freeze Floor | 26 | Strong 13 of 13 · Fair 13 of 13 |

The previous recognition gave a usable alignment on 1 of the same 157 · “On the paint” means the drawn lines follow the visible ones, not that distances were measured against a surveyed court

- **Works best** when the lane and part of the three-point line or a sideline are in view, from the stands, a broadcast camera, or beside an outdoor court
- **Often finds nothing** in close-ups, low shots from the baseline, and gyms with the lines of several sports on one floor · The app then says so, and you can place landmarks by hand
- **Can name the wrong court type** · Among 36 pictures of a known type it named the right one in 27 · NBA, college, and FIBA courts differ by only a foot or two, so pick the type under **Court** when you know it

Three licensed real photographs are supplied · Two wide images open with manually inspected lane overlays, while the close-up deliberately shows insufficient floor evidence · They are examples, not independent accuracy ground truth

## Use the editor

1. Open **Others → Freeze Floor** · The Garden sample opens immediately
2. Choose another photograph or upload JPEG, PNG, or WebP · Limits are 20 MiB and 24 megapixels · Header dimensions are checked before decoding · EXIF orientation is applied and the working image is reduced to a maximum 2048-pixel edge
3. Let the search finish · It looks for the painted lines, picks the court type, places landmarks where the lines are visible, and marks the players · **Strong match**, **Fair match**, or **Weak match** says how much of the visible paint the result explains, not how likely it is to be right · Green projected lines should sit on the painted lines of one half · A photo of the whole court opens on the half with more players, and **Other half** switches to the other basket until you move a landmark
4. If the lines sit on the paint, choose **Overlay looks right** beside the status · If they are close but not exact, choose **Snap to lines** to pull the current alignment onto the paint in the picture · If the court type is wrong, pick it under **Court** and the search runs again for that type only · Otherwise correct the landmarks yourself: drag, nudge, enter pixel coordinates, reassign, exclude, delete, or add at least four well-spread ones · Avoid points on raised equipment, shadows, and advertisements
5. Inspect each landmark’s **Fit mismatch** in working-image pixels and its **Leave-one-out court shift**, the RMS pixel movement across the supported court area after refitting without that accepted anchor · A large shift means the fit depends heavily on that point, not that it is necessarily wrong · With only four accepted landmarks, each is essential and omitting one cannot define a homography · **Select largest mismatch** highlights that anchor in the photograph without changing it · Then confirm the overlay · Conflicting enabled anchors prevent numeric measurements until corrected or excluded · **Alignment ready** records this manual review, not independent accuracy certification
6. Expand **Player contacts** · Uncertain model contacts show whether the proposal used one or both ankle keypoints · Selecting a contact shows the detected ankles as cyan rings behind the player’s marker in both views · The marker sits between two planted feet, or under the lower foot when one is raised, and slightly below the ankle where the shoe meets the floor · Once a strong or fair court match exists, people more than about two feet outside the court are left out · People who are neither dressed to play nor standing on court floor are left out of any picture as spectators · The notice says how many · **Mark uncertain feet as grounded** confirms every remaining marker at once after you have checked them · A contact row flags an ankle point that fell just outside its detected box but within the 5% allowance, and lists the photo edges the person touches · Older projects that stored only a yes/no edge warning remain readable
7. Use **Measure distance** to choose two different floor points in either view · Selecting the same player or floor location twice keeps the first endpoint and asks for a different second endpoint · Selecting an existing pair in either order highlights that distance in both views and the list without adding another entry, even at the 20-distance limit · Hovering a person highlights the corresponding contact · A free-space cursor represents a floor-plane projection, not a position above the floor
8. Point at the court, or select a player, to read the zone and the distance to the hoop above the overhead view · Distances appear once the overlay is confirmed and only inside the matched floor · Toggle **Measurement coverage** to show that boundary in both views · Toggle Paint, Corner areas, or Restricted area independently · Select feet or meters
9. Save explicitly, or download the combined photograph/overhead PNG · Project titles and complete photo attribution wrap to measured lines, including long unspaced names and source URLs · Export height grows to fit the text without covering the views or measurement notes · No photo is uploaded

PNG exports clear their temporary text and drawing canvases and decoded image source after success or failure · The temporary SVG URL is revoked immediately, while the finished PNG download keeps its existing 30-second URL lifetime · Failed exports leave the current photograph and corrections available for retry

Fit mismatches compare observed landmark positions with projections from the final fitted alignment, with width and height scaled separately · Excluded anchors also show their mismatch but do not influence the fit · Labels update after corrections and during landmark drags · An unavailable or unstable fit shows **Fit mismatch: unavailable** and disables largest-mismatch selection · A small mismatch is not proof that court labels or geometry are correct, especially with only four anchors

Landmark and contact coordinate fields show the allowed pixel range for blank or out-of-range entries · The input is marked invalid and keeps your entry after Enter or moving focus away, while the last valid position stays unchanged · Correct the value and press Enter or leave the field to apply it · Escape restores the last valid value without adding an undo step · Selecting another landmark or player starts with that selection’s own coordinates

Before replacing an edited photograph with a sample, uploaded image, saved project, or video, choose **Save**, **Discard**, or **Cancel** · Save finishes successfully before the replacement opens · Storage failures and revision conflicts keep your photograph, corrections, and replacement choice available for retry · Cancel or Escape keeps editing the current photograph · Untouched samples switch immediately, and undoing back to the loaded or last saved state removes the prompt · When a video is open, the prompt covers corrections on every inspected frame

The save label uses that same comparison · Untouched samples show **Sample unchanged**, edited projects show **Unsaved project**, and unchanged saved projects show **Saved on this device** · Undo, redo, or manually restoring the saved contents restores the saved label without another write · Undoing past the last save creates unsaved changes again · New uploads and video stills remain unsaved until explicitly saved

The downloaded server serves the bundled Freeze Floor photographs, video examples, and models from `/freeze-floor` · These asset requests return the files rather than the application’s HTML fallback

Switching photographs or opening a saved project cancels the previous load and aborts its sample download · The latest image identity is checked before decoding, before JPEG conversion, and before installation · Browser decoding and conversion already in progress cannot be interrupted, but obsolete results are discarded, decoded bitmaps close promptly, and conversion canvases are released · Only the latest uploaded image can start analysis · Leaving the workspace or hiding the tab also cancels pending loads without replacing the current project or showing a cancellation error

Automatic retries compare foot-point distances in image pixels, using the same radius horizontally and vertically · The radius is 3.5% of the shorter image edge, so proportional resizing and portrait/wide orientation do not stretch the matching area · Retries reuse an existing contact only when nearby foot points and strong person-box agreement provide a clear match in both directions · Similar competing boxes prevent automatic matching · Different people returned in the same batch are kept separate · Missing boxes, ambiguous overlaps, and competing matches produce a review warning listing the affected player numbers, while new contacts remain uncertain · Existing identities, corrected locations, and grounding choices stay unchanged · Check the boxes in the contact inspector, remove duplicates or spectators, and add anyone the detector missed

At the 40-contact limit, the notice reports the exact number of new suggestions that could not be added and confirms that existing contacts and corrections were kept · Clear matches to existing contacts do not count as omissions · Remove spectators to free slots, then retry automatic proposals or add the missing players manually

An unchanged automatic retry clears processing status and leaves Undo, Redo, and saved status unchanged · You can retry again without creating an editing step

Overhead selection uses a small court-space area around each player marker rather than photograph proximity · Empty court points remain floor endpoints instead of snapping to a distant person · On the photograph, selecting a person’s body still highlights their foot contact

Keyboard selection uses the same player-contact checks as pointer selection · Hidden, airborne, and uncertain contacts keep measurements withheld after save/reopen · Arrow keys nudge by one photograph pixel or 0.1 foot along overhead court axes, with Shift for ten times the step · Place and adjust floor landmarks on the photograph; overhead interaction requires an available alignment

Undo and Redo cancel an unfinished landmark or contact drag before restoring history · Moving or releasing the pointer afterward cannot replace that restored edit · Completed drags remain single undoable edits

Numeric distances are restricted to the convex floor region enclosed by the accepted anchors · **Measurement coverage** outlines that region with a dashed blue boundary on the photograph and overhead court without filling it or hiding players and markings · Rejected and excluded anchors do not expand the boundary · The outline updates with alignment corrections and undo/redo, and is unavailable when there is no usable fit · It describes geometric coverage, not certified accuracy or approval of the alignment

An endpoint beyond the boundary shows **Outside supported region**, even when alignment review or unconfirmed feet also prevent measurement · Its marker is highlighted and its scene label says **Outside** · If the center is inside but any image-pixel perturbation used for the sensitivity range projects beyond the accepted landmark hull, show **Limited support** for that endpoint · Keep the central distance and range visible while identifying which endpoint’s sensitivity samples exceed coverage · A pending first endpoint shows the corresponding outside or limited-support warning and can be cancelled with Escape · Boundary points count as supported · Outside this region, on unstable projections, or with unconfirmed feet, the editor keeps the endpoints but withholds the number

Measurement coverage starts off and remains a view preference during the visit · Toggling it does not edit the project, mark it unsaved, or add an undo step · PNG downloads include the boundary when enabled and retain explanations for withheld distances

The indicated range estimates sensitivity to point placement and residual landmark error · It is **not a calibrated confidence interval** and does not fully account for lens distortion, nonplanar floors, mistaken landmark meaning, or hidden feet

## Player labels

Every player on a photograph or paused frame carries a small label that says where they stand · Labels start on · Clear **Player labels** under the picture to hide them, and this browser remembers the choice until you turn them back on or clear its site data

- **The number** matches the player’s marker, the overhead court, and the player list
- **The spot** is one of Restricted area, Paint, Free-throw line, High post, Left or Right elbow, baseline, mid-range, corner, or wing, Top of the key, or Near half court · Left and right are seen facing the basket · People just past a line read Baseline or Left or Right sideline, and those farther away Other half or Off the court
- **The distance** from the hoop, in feet or meters, appears once you confirm the overlay
- **A question mark**, on a label with a dashed outline, means that the spot is a rough guess: the feet are hidden behind someone or marked airborne, or the player stands outside the floor enclosed by the landmarks · No distance is shown
- **A number alone** means that no court is matched yet, so the spot is unknown

A label can only be as good as the alignment and the foot marker behind it · Moving either one updates it at once · Labels sit above the head, move aside when players bunch up, and turn see-through while you point at them, so you can still reach what is underneath · They never count as an edit · The PNG download includes them while they are on, but moving video never does

## Players who overlap

Players bunched under the basket or set for a screen are looked at again, larger, in up to five places in the picture, busiest first · Each body counts once, so a closer look can add a player and never moves anyone already found

- **When a player hides another player’s feet**, the spot is worked out from the shoulders, hips, and any visible knees · The marker is a hollow ring in the team’s color, the label gets a question mark without a distance, and a notice names the players · Drag the marker to correct the spot, then set the contact to grounded if you are sure
- **Only a player of about the same size counts as standing in front** · Someone seated behind the court, or anyone who is not clearly dressed to play, is not placed this way
- **A player seen late or half covered joins a team** without changing what the app thinks each team wears

Compared with a slower and more accurate person detector on 67 frames from seven game and practice clips on 26 December 2026, the search now finds 126 of 136 overlapping players · The previous version found 120 · The rules were developed on these frames, so new footage may do worse · By eye, nearly all of the added players were placed sensibly and put on the right team

- **Someone almost completely covered** can still be missed · Try the frame just before or after
- **When the player in front covers most of a shirt**, the hidden player can be put on that player’s team · Change it in **Player contacts**
- **Players whose feet are outside the picture** are left out, because there is no floor spot to mark
- **Someone on the bench right behind the play** can be counted as a player

## Teams

Players found on a photograph or paused frame are sorted into two teams by their uniforms

- **Home** wears white and is always drawn in white
- **Away** is drawn in a color close to its uniform · Black, gray, and blue uniforms are all drawn in blue, so they show on the dark court
- **Neither team**, in gray, is for people who are not dressed to play, such as referees, coaches, and photographers, and for anyone whose uniform matches neither side

The colors appear on the player labels, on the foot markers in both views, and in the PNG download · A key beside Undo counts each side · Numbers run through the home team first, then the away team, and the player list is grouped the same way

When nobody wears white, the team in lighter uniforms is shown as home and a notice says so · White means the uniform, not who is hosting the game

**When the guess is wrong**

- The arrows beside the key swap home and away · In a video, frames you inspect afterwards keep that choice, while frames already inspected keep theirs
- The team menu beside each name in **Player contacts** moves one player
- Both can be undone, are saved with the project, and are kept when you search the picture again

The search first judges who is dressed to play · The players standing on the court floor then show what each team wears, by the colors of their shirts and shorts and by a comparison of the whole uniform · Everyone else dressed to play joins the closer team, if it is close enough

Players are left unsorted, without team colors, when fewer than two people are dressed to play, when nobody clearly is, or when the team model could not be loaded, which a notice reports · Players you add by hand, and projects saved before teams existed, also start unsorted

Checked by eye on 26 December 2026 on 111 basketball photographs that were set aside from training and labeled before any sorting result was seen · The same photographs have been used for earlier checks, and one mistake they showed was corrected before this count:

| Version | Players on the right team | Others put on a team by mistake | Pictures without a mistake |
| --- | --- | --- | --- |
| Current | 326 of 345 | 30 of 200 | 84 of 111 |
| Previous, by clothing colors alone | 297 of 345 | 135 of 200 | 45 of 111 |

The counts cover people the previous version already found · The current one left out 94 of the 200 others as spectators and one of the players, and found 55 more people, a little over half of them players · Where neither team wears white, only the split between the teams was judged · People who could not be judged by eye, players in unclear uniforms, and substitutes on the bench are not counted

- **Cheerleaders, photographers in bibs, and children in gym clothes** can look dressed to play · They are the most common mistake now
- **Players in warm-ups or T-shirts, and dark or blurred players**, can be taken for bystanders
- **Two teams in similar colors** and colored light still cause mistakes

Sorting runs on your device as part of the same search · It asks whether someone is dressed to play and in which uniform, and never who they are

## Pause a video and inspect the court

Open **Example videos** for eight short, locally hosted clips, or **Upload video** for your own · The video plays in the photograph panel, beside the overhead court

| Example | Length | Source |
| --- | --- | --- |
| Kobe Bryant · Warmup | 3.8 seconds | randychiu · [CC BY 2.0](https://commons.wikimedia.org/wiki/File:Kobe_Bryant.ogv) |
| Mad Ants vs Drive · Possession | 4.5 seconds | Tamara Chaos-Events · [CC BY 3.0](https://commons.wikimedia.org/wiki/File:Mad_Ants_VS_Drive.webm) · source 16.5–21 seconds |
| Mad Ants vs Drive · Free throw | 3.5 seconds | Same source · 30.5–34 seconds |
| Mad Ants vs Drive · Wide view | 5 seconds | Same source · 105–110 seconds |
| USA vs France · Half-court set | 4.5 seconds | acme · [CC BY 2.0](https://www.flickr.com/photos/35034350386@N01/7914134908/) · source 0–4.5 seconds |
| USA vs France · Crowded paint | 4.5 seconds | Same source · 12–16.5 seconds |
| USA vs France · Fast break | 4.5 seconds | Same source · 17.3–21.8 seconds |
| USA vs France · Ball screen | 4.5 seconds | Same source · 22.8–27.3 seconds |

The Mad Ants–Drive footage is a G League game, with NBA-sized court markings · The USA–France footage is a 2012 Olympic game on a FIBA court, with the USA in white, and **Crowded paint** and **Ball screen** show how overlapping players are handled · Examples are trimmed, muted H264 copies of three source videos, totaling approximately 8.4 MiB · They are playback examples, not reviewed calibrations or independent benchmark samples · The source pages, license evidence, modifications, source intervals, and pinned file checksums are recorded in `frontend/public/freeze-floor/provenance.json` and `NOTICE.txt`

Only the selected clip downloads · Downloads are size-bounded and checksum-verified · Interrupted or invalid downloads leave the current project intact and can be retried · Source credits carry into inspected frames and combined PNG exports

**Upload video** accepts local MP4, WebM, M4V, or MOV files when the browser can decode their video codec · Limits are 100 MiB, 10 minutes, and 24 megapixels per frame · Unsupported files leave the current photo and project intact

1. Press **Play**, then **Pause & inspect**, or click the picture · Scrubbing, stepping, or typing a time also stops on a frame
2. The paused frame freezes in place and the court and player search runs on that frame · Confirm the overlay, move landmarks and players, read zones, and measure exactly as on a photograph · Playing again brings the moving picture back
3. Every inspected frame leaves a dot above the timeline, green once confirmed · Select a dot, or stop on the same frame again, to return to it with its corrections and measurements and without another search
4. **Save project** stores the frame on screen as a still that remembers its time · **Download frame JPEG** saves the plain frame

The arrow buttons, or the comma and period keys inside the video controls, step one frame · The step starts at 1/30 second and adjusts to the clip’s own frame spacing once it has played briefly, in browsers that report it · Playback speed offers 0.1×, 0.25×, 0.5×, 1×, and 2×, plus looping · Audio stays muted

Every frame gets its own landmarks, contacts, and review, because a moving camera invalidates an earlier alignment · Only a court type you picked by hand, a home and away swap, the units, and the region toggles carry over · When two court types fit a frame almost equally, the type found on the clip’s other inspected frames decides · Turn **Auto-inspect** off to pause without searching, then choose **Inspect this frame** when you want it · The search runs on paused frames only, never during playback

Up to 40 inspected frames stay in memory while the video is open · The oldest untouched ones are dropped first, and corrected ones are never dropped · Closing the video asks before discarding corrections on other frames · The original video is not stored in the project library · Navigation and hidden tabs pause playback, and returning never resumes it automatically

## Mouse, touch, and keyboard

- Click or tap a contact or landmark, then drag to correct it · Each completed drag is one undo step · Escape cancels a pending placement, first measurement endpoint, or unfinished drag
- Arrow keys aim on a focused view, or nudge its selected point by one image pixel · Shift changes that to ten pixels · Enter places an anchor, contact, or measurement endpoint in the chosen mode
- Numeric pixel fields allow precise keyboard correction · Both views expose visible focus · Undo and redo retain the last 50 completed edits for the current photograph
- The magnified aiming inset follows the image-space cursor · Desktop and split-screen windows at least 640 × 600 keep both views side by side and fit the window without page scrolling · Corrections, distances, credits, and help scroll inside the lower details area, which also supports keyboard focus · Photo and example libraries open in bounded panels with their own scrolling · The picture keeps its size between playing and paused · Smaller windows retain normal page scrolling, with stacked views on phones

## Geometry

Coordinates use feet, with the lane centred at 25 and the baseline at 0 · Each project records its court type, and projects saved before court types existed remain NBA

| Court type | Half court | Three-point radius | Lane |
| --- | --- | --- | --- |
| NBA / WNBA | 50 × 47 ft | 23 ft 9 in, 22 ft in the corners | 16 ft |
| College | 50 × 47 ft | 22 ft 1¾ in | 12 ft |
| College before the longer arc | 50 × 47 ft | 20 ft 9 in | 12 ft |
| High school | 50 × 42 ft | 19 ft 9 in | 12 ft |
| FIBA / international | 15 × 14 m | 6.75 m, 6.6 m in the corners | 4.9 m |
| FIBA before 2010 | 15 × 14 m | 6.25 m | Trapezoid, 3.6 to 6 m |

Courts painted to other sizes, half-size gyms, and driveways can look aligned while their distances are wrong

Reference: [NBA Rule 1 · Court dimensions and equipment](https://official.nba.com/rule-no-1-court-dimensions-equipment/)

Court-to-image fitting uses normalized DLT and SVD through pinned `ml-matrix` 6.15.1 · Seeded RANSAC rejects inconsistent evidence and refits accepted inliers · Inverse, spread, conditioning, finite values, and projection sensitivity are checked · A conflicting included anchor is never silently approved

## Models and privacy

- Court model: a compact network trained for this app, about 6 million parameters and 12 MB · For every small patch of the picture it answers whether that is court floor, which painted line runs through it, and where on the court it lies · Input is RGB with a 512-pixel long side
- The app then looks for the one camera view of the six court types that explains those answers, pulls it onto the detected lines, and sharpens it on the paint in the picture itself · When the court fills only part of a photograph, a second closer look follows · With too little agreement the app reports that no reliable lines were found instead of guessing · NBA and FIBA courts differ by about 2%, so when another type fits nearly as well the notice names it
- Person model: the existing local YOLO11n pose ONNX asset at 640 pixels square, with neutral 114 letterbox padding · A matched court says how tall a player should look, so distant players get up to six closer looks, and overlapping players up to five more · Ankles suggest contacts and never establish grounding · Feet hidden behind another player are placed about 1.2 torso lengths plus half the thigh below the hips, and saved as hidden
- Player model: two compact networks trained for this app and joined in one file, about 6 million parameters and 12 MB · It sees each person found, cut out at 96 by 160 pixels, says how much they are dressed to play, and describes the uniform in sixteen numbers that are close for teammates and far apart for opponents · Outside a matched court, a faint detection counts only when this model finds someone dressed to play · If it cannot be loaded, players and court still appear, without teams
- The court model learned from courts drawn by a program and photographs from [Open Images V7](https://storage.googleapis.com/openimages/web/index.html) · None of the supplied sample photographs, clips, or test photographs were used for its training · The code, the reviewed court views, and every photo credit are in [`scripts/freeze-floor-court-model`](../scripts/freeze-floor-court-model/README.md)
- The player model learned from 2,697 people labeled by eye in 436 Open Images photographs and 25 pictures supplied with Freeze Floor · The code, the labels, and every photo credit are in [`scripts/freeze-floor-player-model`](../scripts/freeze-floor-player-model/README.md)
- Person scores and used ankle keypoint confidences must lie in 0–1 · Out-of-range values are skipped and counted by category in a review warning, while valid proposals remain available · An invalid ankle is excluded before the contact midpoint is calculated; a remaining valid ankle can still produce an uncertain one-ankle proposal · Structural or nonfinite tensor failures retain the existing recoverable-error behavior
- Downloads are bounded by actual received bytes and SHA-256 checked · Valid cache hits are reused without rewriting · A corrupt, oversized, or interrupted cached model is removed and triggers one fresh download that bypasses the HTTP cache · The fresh copy must pass the same byte limit and checksum checks before caching · A failed fresh copy stops without another automatic attempt, and cancellation never triggers recovery
- A model request stops after 30 seconds without received data, including while waiting for response headers · Each nonempty chunk restarts that deadline, so a steady slow download can continue · A stalled stream is released with a download-specific retry message · Checksum work and inference do not use this inactivity deadline, and completed or cancelled requests leave no active download timer
- A dedicated worker prefers WebGPU and falls back to WebAssembly CPU execution · Models load only for requested automatic proposals, not for pointer movement, measurement, region toggles, or manual anchor correction
- Each operation carries image, job, and edit identities · Source changes, edits, navigation away, and hidden tabs cancel inference · Late responses cannot replace current edits
- Raw upload metadata is stripped when creating the normalized JPEG · Model assets are served by the same website · No paid inference service or backend endpoint is used

Asset licenses, model digests, and sample sources are recorded in [`frontend/public/freeze-floor/provenance.json`](../frontend/public/freeze-floor/provenance.json)

## Private projects

The normalized JPEG and versioned metadata are committed together in one IndexedDB transaction · Saved status appears only after completion · A failed write leaves the current project and PNG export available · If a save, rename, or deletion finishes after another project is opened, it cannot overwrite that project’s name or saved status · Cancelling a replacement during its save keeps the current photograph open even if that save subsequently succeeds · Leaving the workspace or hiding the tab also cancels queued replacement choices

Opening a saved card reads only that project’s current record by ID, without retrieving other library images · Its decoded image dimensions must match the stored project dimensions before anchors and contacts are restored · A mismatch or decode failure leaves the record in private storage and explains that its image and coordinates may not match · After decoding, the app reads the current revision again before returning the record · If another tab saved or deleted the project during decoding, the stale project/image pair is rejected and you are asked to reopen the latest saved version · The latest revision becomes the save baseline even if the card was older · A missing, damaged, or interrupted read keeps the current photograph and corrections available

Saves and library renames compare the originally loaded revision with the stored revision inside the same write transaction · If another tab saved first, the write is rejected and your draft stays editable and downloadable · Download a PNG before reopening the latest saved project from **Choose photo** · A stale tab also cannot recreate a project deleted elsewhere · Existing projects without a revision remain readable and acquire a fresh token on their next successful save, without changing their image or editing history

Deletion checks the library card’s revision inside the delete transaction · If another tab saved a newer version, the deletion is rejected and the entire saved project is preserved · The library refreshes so you can review the latest entry and confirm deletion again · Refresh never retries deletion automatically · A missing or damaged record also rejects deletion and refreshes the listing, preserving damaged data for recovery · Rejected deletions leave your open project and corrections intact

The library is limited to 20 projects and 200 MiB, including images and metadata · Save updates the current project identity rather than duplicating it · Choose photo exposes saved projects, rename, and deletion · No automatic deletion frees capacity · Removing a player also cancels any unfinished measurement that refers to that contact

If a saved record fails validation, **Choose photo** still lists healthy projects in newest-first order · Equal timestamps use ascending project IDs as a stable tie-breaker, without changing dates or names · A persistent warning identifies unavailable entries by their stored name, when available, and storage key · Damaged records remain unchanged for recovery and still count toward storage limits, and they no longer stop other projects from being saved · Only a project whose own saved copy is damaged refuses to save over it · An entirely unavailable library is distinguished from an empty one · A failed or interrupted storage read retains the previously displayed library rather than reporting a complete empty result

Landmark and player-contact IDs must be unique across both collections, including disabled landmarks · Conflicting identities are rejected in projects and inference results so selection cannot address the wrong object · Saved records with these collisions remain unavailable and preserved for recovery

Only the latest requested library refresh may update project cards, unavailable-entry warnings, or storage-error notices · An older read finishing after a save, rename, deletion, or newer refresh cannot replace those results · Leaving the workspace mounted preserves its library state, while unmounting invalidates pending refreshes

Hosted and downloaded libraries belong to different browser origins · Browser data clearing removes this library · Projects are not uploaded or shared and do not change saved Playbook formats

## Reproduce and finish validation

The training and export code lives in [`scripts/freeze-floor-court-model`](../scripts/freeze-floor-court-model/README.md) and [`scripts/freeze-floor-player-model`](../scripts/freeze-floor-player-model/README.md) · It is never called at startup, build, or deployment

```sh
pnpm --dir frontend test:freeze-floor
pnpm --dir frontend test:navigation
node scripts/test-freeze-floor-browser.mjs
node scripts/test-freeze-floor-video.mjs
node scripts/test-freeze-floor-interactions.mjs
node scripts/test-freeze-floor-measurements.mjs
node scripts/test-freeze-floor-library.mjs
node scripts/test-freeze-floor-unsaved.mjs
node scripts/test-freeze-floor-conflicts.mjs
node scripts/test-freeze-floor-proposals.mjs
node scripts/test-freeze-floor-image-loading.mjs
node scripts/test-freeze-floor-upload.mjs
FREEZE_FLOOR_CPU=1 node scripts/test-freeze-floor-upload.mjs
node scripts/test-freeze-floor-failures.mjs
pnpm --dir frontend build
VITE_DEPLOY_TARGET=github-pages pnpm --dir frontend build
```

The team checks, part of `test:freeze-floor`, sort painted figures in known uniforms, with referees, benches, and a missing model · The overlap checks place hidden feet, reject doubles and stray legs, and keep the bench out · The proposal and video browser tests cover the team colors, swaps, and corrections in the app

The video test pauses, scrubs, steps, and replays a real clip, and checks that each inspected frame keeps its own corrections and never searches twice

The browser tests use installed Chrome and accept `FREEZE_FLOOR_URL` for a local, preview, or deployed target · They check real WebGPU and CPU model execution, correction, exact selected-time and video-pixel preservation across unchanged focus/blur, numeric time edits and cancellation, frame JPEG download, undo/redo during contact and landmark drags, perspective-safe overhead selection, keyboard/pointer measurement parity, axis-correct court nudging, private save/reopen, damaged-record isolation and preservation, interrupted library reads, out-of-order refreshes after saves and deletions including stale warnings and errors, two-tab conflicts and simultaneous saves, stale-card deletion protection at identical timestamps, cancelled and aborted deletions, explicit reconfirmation and already-deleted records, legacy revision upgrades, failed-write retries, delayed storage-operation isolation, PNG download, EXIF rotation, PNG/WebP decoding, narrow-screen overflow, cancellation, corrupt models, unavailable storage, and source-upload privacy

The interaction browser test also checks pixel mismatch labels, keyboard selection of the largest mismatch without changing saved status or history, live drag diagnostics with Escape cancellation, correction/undo, excluded anchors, and unavailable fits

The measurement browser test exercises repeated player and floor-point selections, reversed and cross-view duplicate pairs, moved contacts, full-capacity reuse, exact undo, Escape, save/reopen, deletion, both themes, and mobile layout · Rejected selections leave saved contents and history unchanged

The unsaved-corrections browser test uses a worker fixture to isolate replacement decisions from inference · It exercises real image/video decoding and IndexedDB for Save/Discard/Cancel, undo-to-baseline switching, fresh same-project reopening, failed and conflicting saves, cancellation during a save, workspace changes, keyboard focus, and mobile layouts · The separate upload test checks actual model execution

For the real-photo acceptance gate, supply independent licensed images and annotations with disjoint training/camera groups · Use at least 40 supported and 20 unsuitable photographs across independent groups · Every accepted photograph needs four or more independent floor checks that were not used for fitting

```sh
node --experimental-strip-types scripts/evaluate-freeze-floor.mjs benchmark.json report.json
```

The gate requires acceptance of at least 70% of supported images, median independent floor-point error at most 0.3 m, 95th-percentile error at most 0.6 m, and at most one false acceptance among unsuitable images · It fails on insufficient data · Passing synthetic geometry tests or successfully running the checkpoint does not satisfy this gate

Before automatic acceptance can be enabled, measure the court search against independently surveyed floor points on those groups, calibrate its match levels on correct and incorrect real fits, and review motion-free contacts and exports · No synthetic benchmark result substitutes for those requirements
