# Freeze Floor player model

The networks that tell players from everyone else, and one uniform from another, for [Freeze Floor](../../docs/freeze-floor.md) · This folder is a record of how it was made and a way to make it again · The app, its builds, and its deployment never run it

They see one person at a time, cut out of the picture, and answer with 17 numbers · The first says how much that person is dressed to play, against referees, coaches, cheerleaders, and spectators · The other sixteen describe the uniform, so that teammates get similar numbers and opponents do not · A large and a small network share the work, because the large one is better at finding players and the small one is steadier at comparing uniforms · Both sit in one file · `frontend/src/features/freezeFloor/teams.ts` adds the colors of the shirt and shorts and how much court floor shows at the feet, then sorts the two teams

## What it learned from

`people.json` lists 2,697 people in 461 pictures, each found by the app itself and labeled by eye

- `h` and `a` play in the two uniforms of a picture · Which of the two is `h` has no meaning when neither is white
- `p` plays in a uniform that belongs to no clear team, such as pickup games
- `o` is anyone else

People who could not be judged are left out · After the letter come the left, top, right, and bottom of the person as fractions of the picture

- **436 photographs** from [Open Images V7](https://storage.googleapis.com/openimages/web/index.html) under [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) · `credits.csv` names the author, title, and source page of every one
- **25 pictures supplied with Freeze Floor** · The `game` photograph and frames of the Kobe Bryant and Mad Ants example clips, named after the clip and the tenths of a second · Their credits are in `frontend/public/freeze-floor/NOTICE.txt`

None of the pictures is stored in this folder · Before training, a third of the newly collected photographs were set aside by a hash of their name and never used for it

## Make it again

Use a private folder outside the repository, with Python 3.12, PyTorch, timm, OpenCV, NumPy, ONNX, and ONNX Runtime · Put the pictures into `photos/` as `<name>.jpg`

```sh
CODE=/path/to/Arc-Shot-Evaluator/scripts/freeze-floor-player-model
python $CODE/prepare.py photos raw
node --experimental-strip-types $CODE/crops.mjs $CODE/people.json raw crops.bin
python $CODE/train.py crops.bin large start-large.pt large.pt 12
python $CODE/train.py crops.bin small start-small.pt small.pt 14
python $CODE/export.py large.pt small.pt player-look.onnx
```

`start-large.pt` and `start-small.pt` hold the timm `mobilenetv3_large_100` and `mobilenetv3_small_100` ImageNet weights, SHA-256 beginning `f55367f5` and `266a294c`, saved as plain state dictionaries · timm is Apache-2.0

`train.py crops.bin small start-small.pt check.pt 14 0` keeps a fifth of the pictures aside and reports how well the network does on them · The last number, from 0 to 4, picks the fifth

The export prints a SHA-256 · Put it in `frontend/src/features/freezeFloor/model.ts` with the new file, or the app refuses to load the model

Training is seeded but not bit-for-bit repeatable, so a new run gives a similar model, not the same file
