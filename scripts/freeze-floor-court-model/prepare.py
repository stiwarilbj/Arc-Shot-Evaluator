"""Pick and pack the people and backgrounds that drawn courts are filled with

prepare.py pick   writes images.txt, the Open Images files to download into raw/
prepare.py pack   writes assets.pkl once they are there

Needs masks/validation.csv, masks/test.csv and the matching segmentation mask
archives from the Open Images V7 download page
"""

import csv
import json
import os
import pickle
import random
import sys
import zipfile
import cv2
import numpy as np

PEOPLE = {"/m/01g317", "/m/04yx4", "/m/03bt1vf", "/m/01bl7v", "/m/05r655"}


def pick():
    random.seed(1)
    archive = {
        n: f
        for f in os.listdir("masks")
        if f.endswith(".zip")
        for n in zipfile.ZipFile("masks/" + f).namelist()
    }
    rows, ids = [], {"validation": set(), "test": set()}
    for split in ids:
        for r in csv.DictReader(open(f"masks/{split}.csv")):
            ids[split].add(r["ImageID"])
            if r["LabelName"] not in PEOPLE or r["MaskPath"] not in archive:
                continue
            x0, x1, y0, y1 = [float(r[k]) for k in ("BoxXMin", "BoxXMax", "BoxYMin", "BoxYMax")]
            # Whole, upright, and large enough to be worth cutting out
            if y1 - y0 > 0.3 and (y1 - y0) / (x1 - x0) > 1.35 and y1 < 0.985:
                rows.append(
                    [split, r["ImageID"], r["MaskPath"], archive[r["MaskPath"]], x0, x1, y0, y1]
                )
    random.shuffle(rows)
    rows = rows[:900]
    scenes = [(s, i) for s in ids for i in random.sample(sorted(ids[s]), 700)]
    json.dump(dict(people=rows, scenes=[i for _, i in scenes]), open("picked.json", "w"))
    files = {f"{r[0]}/{r[1]}.jpg" for r in rows} | {f"{s}/{i}.jpg" for s, i in scenes}
    open("images.txt", "w").write("\n".join(sorted(files)))
    print(len(files), "images to download")


def shrink(im, size=560):
    s = size / max(im.shape[:2])
    return cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)


def pack():
    picked, archives, cuts = json.load(open("picked.json")), {}, []
    for _, name, mask, archive, x0, x1, y0, y1 in picked["people"]:
        im = cv2.imread(f"raw/{name}.jpg")
        if im is None:
            continue
        z = archives.setdefault(archive, zipfile.ZipFile("masks/" + archive))
        m = cv2.imdecode(np.frombuffer(z.read(mask), np.uint8), 0)
        H, W = im.shape[:2]
        m = cv2.resize(m, (W, H))
        box = slice(int(y0 * H), int(y1 * H) + 1), slice(int(x0 * W), int(x1 * W) + 1)
        cut = np.dstack([im[box], m[box]])
        if cut.shape[0] < 150 or cut[..., 3].mean() < 60:
            continue
        s = 300 / cut.shape[0]
        cut = cv2.resize(cut, (max(8, int(cut.shape[1] * s)), 300), interpolation=cv2.INTER_AREA)
        inside = cv2.erode(cut[..., 3], np.ones((3, 3))) > 100
        cut[..., 3] = np.where(inside, cut[..., 3], 0)
        cuts.append(cut)
    scenes = [cv2.imread(f"raw/{i}.jpg") for i in picked["scenes"]]
    scenes = [shrink(im) for im in scenes if im is not None]
    # The top of the training photos is mostly crowd, walls, and lights
    crowd = [cv2.imread("photos/" + n) for n in sorted(os.listdir("photos"))]
    crowd = [shrink(im[: int(im.shape[0] * 0.38)]) for im in crowd if im is not None]
    pickle.dump(dict(cuts=cuts, bg=scenes, crowd=crowd), open("assets.pkl", "wb"))
    print(len(cuts), "people", len(scenes), "scenes", len(crowd), "crowds")


if __name__ == "__main__":
    dict(pick=pick, pack=pack)[sys.argv[1]]()
