"""Draw labelled courts into syn/ · generate.py shards courts-per-shard

Every fifth shard is upright · Shards are seeded, so a run can be repeated
"""

import os
import pickle
import random
import sys
from multiprocessing import Pool
import cv2
import numpy as np
import synth


def shard(job):
    k, count = job
    random.seed(1000 + k)
    np.random.seed(1000 + k)
    size = (320, 448) if k % 5 == 4 else (448, 320)
    pictures, lines, places = [], [], []
    while len(pictures) < count:
        made = synth.sample(*size)
        if made is None:
            continue
        im, l, _, _ = made
        l = np.nan_to_num(l)
        # JPEG keeps every court in memory while training
        pictures.append(cv2.imencode(".jpg", im, [1, 96])[1])
        lines.append((np.concatenate([l[:10], l[-2:]]) * 255).clip(0, 255).astype(np.uint8))
        places.append(np.clip(l[-4:-2], -9, 9).astype(np.float16))
    np.save(f"syn/l{k}.npy", np.stack(lines))
    np.save(f"syn/c{k}.npy", np.stack(places))
    with open(f"syn/j{k}.pkl", "wb") as f:
        pickle.dump(pictures, f)
    print("shard", k, flush=True)


if __name__ == "__main__":
    os.makedirs("syn", exist_ok=True)
    synth.assets()
    with Pool() as pool:
        pool.map(shard, [(k, int(sys.argv[2])) for k in range(int(sys.argv[1]))], 1)
