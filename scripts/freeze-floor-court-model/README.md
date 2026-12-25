# Freeze Floor court model

The network that finds painted court lines for [Freeze Floor](../../docs/freeze-floor.md) · This folder is a record of how it was made and a way to make it again · The app, its builds, and its deployment never run it

The network looks at a picture and answers three things for every small patch: is this court floor, which of nine painted lines runs through it, and where on the court is it · The app turns those answers into one camera view in `frontend/src/features/freezeFloor/courtFit.ts`

## What it learned from

- **Drawn courts** · `synth.py` paints the six court types with random floors, colors, logos, extra sports lines, players, crowds, light, and cameras, so every line is labelled exactly
- **Real photographs** · `photos.json` lists Open Images photographs with a court view that was placed or checked by eye on the painted lines, plus photographs that show no court · Each is seen through random crops, turns, and light

Photographs come from [Open Images V7](https://storage.googleapis.com/openimages/web/index.html) under [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) · `credits.csv` names the author, title, and source page of every one used · None is stored in this repository

About a third of the collected basketball photographs were set aside by a hash of their name before training and never used for it · The sample photographs and clips supplied with Freeze Floor were never used either

## Make it again

Use a private folder outside the repository, with Python 3.12, PyTorch, timm, OpenCV, NumPy, ONNX, and ONNX Runtime

```sh
CODE=/path/to/Arc-Shot-Evaluator/scripts/freeze-floor-court-model
python $CODE/prepare.py pick
```

`prepare.py` explains which Open Images files belong in `masks/` · Download the pictures it lists into `raw/`, and the ones named in `photos.json` into `photos/` · Then

```sh
python $CODE/prepare.py pack
python $CODE/generate.py 22 1000
python $CODE/train.py out=weights/first.pt steps=1500
python $CODE/train.py out=weights/second.pt steps=2800 until=1500 init=weights/first.pt real=.35 lr=1.2e-3
python $CODE/train.py out=weights/final.pt steps=2300 init=weights/second.pt real=.35 lr=1e-3 seed=3
python $CODE/export.py weights/final.pt court-view.onnx
```

`weights/regnetx.pt` holds the timm `regnetx_004` ImageNet weights, SHA-256 beginning `7d0e9424`, saved as a plain state dictionary · timm is Apache-2.0

The export prints a SHA-256 · Put it in `frontend/src/features/freezeFloor/model.ts` with the new file, or the app refuses to load the model

Training is seeded but not bit-for-bit repeatable, so a new run gives a similar model, not the same file
