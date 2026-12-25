"""Decode the photographs named in people.json. prepare.py photos/ raw/"""

import json
import os
import sys

import cv2

here = os.path.dirname(os.path.abspath(__file__))
source, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)
sizes = {}
for name in json.load(open(os.path.join(here, "people.json"))):
    image = cv2.imread(os.path.join(source, f"{name}.jpg"))
    assert image is not None, f"{name}.jpg is missing"
    side = max(image.shape[:2])
    if side > 1100:
        image = cv2.resize(image, None, fx=1024 / side, fy=1024 / side, interpolation=cv2.INTER_AREA)
    image[..., ::-1].tofile(os.path.join(out, f"{name}.rgb"))
    sizes[name] = [image.shape[1], image.shape[0]]
json.dump(sizes, open(os.path.join(out, "sizes.json"), "w"))
