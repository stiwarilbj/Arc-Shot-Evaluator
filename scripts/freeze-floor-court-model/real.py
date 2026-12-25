"""Real photographs with a reviewed court view, re-photographed by random camera changes"""

import json
import cv2
import numpy as np
import random
import math
import os
from courts import C, prims, LINES
import synth

T = {
    "nba": "nba",
    "ncaa": "ncaa",
    "ncaa-2008": "ncaa08",
    "high-school": "hs",
    "fiba": "fiba",
    "fiba-2004": "fiba04",
}
P = []
N = []


def load(folder="photos"):
    here = os.path.dirname(os.path.abspath(__file__))
    data = json.load(open(os.path.join(here, "photos.json")))
    for photo in data["courts"]:
        im = cv2.imread(f"{folder}/{photo['id']}.jpg")
        if im is None:
            continue
        s = min(1, 1100 / max(im.shape[:2]))
        im = cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA) if s < 1 else im
        H, W = im.shape[:2]
        # The file maps court feet to photo fractions · Training centres x on the lane
        court = np.diag([W, H, 1.0]) @ np.array(photo["view"], float).reshape(3, 3)
        court = court @ np.array([[1, 0, 25], [0, 1, 0], [0, 0, 1.0]])
        people = [[a * W, b * H, c * W, d * H] for a, b, c, d in photo["people"]]
        P.append((im, court, T[photo["court"]], people))
    for photo in data["withoutCourts"]:
        im = cv2.imread(f"{folder}/{photo['id']}.jpg")
        if im is not None:
            s = min(1, 900 / max(im.shape[:2]))
            N.append(cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA))
    print("photos with a court", len(P), "without", len(N))


def label(kind, Hm, W, H, unk):
    c = C[kind]
    Hi = np.linalg.inv(Hm)
    Hi /= np.linalg.norm(Hi)
    u, v = np.meshgrid(
        np.arange(2, W, 4, dtype=np.float32) + 0.5, np.arange(2, H, 4, dtype=np.float32) + 0.5
    )
    q = [(Hi[i, 0] * u + Hi[i, 1] * v + Hi[i, 2]) for i in range(3)]
    z = np.where(abs(q[2]) < 1e-9, 1e-9, q[2])
    X = np.clip(q[0] / z, -400, 400)
    Y = np.clip(q[1] / z, -400, 400)
    sg = np.sign(Hm[2] @ np.array([0, 20, 1.0]))
    dep = Hm[2, 0] * X + Hm[2, 1] * Y + Hm[2, 2]
    front = dep > 0
    Xu = (Hi[0, 0] - X * Hi[2, 0]) / z
    Xv = (Hi[0, 1] - X * Hi[2, 1]) / z
    Yu = (Hi[1, 0] - Y * Hi[2, 0]) / z
    Yv = (Hi[1, 1] - Y * Hi[2, 1]) / z
    L = c["L"]
    far = Y > L / 2
    x = np.where(far, -X, X)
    y = np.where(far, L - Y, Y)
    foot = np.sqrt(np.maximum(1e-12, (Xu**2 + Xv**2 + Yu**2 + Yv**2) / 2))
    front &= foot < 2.2
    lab = []
    box = lambda s, g: np.clip(s / g + 0.5, 0, 1)
    for cls, k, p in prims(c):
        if k == "seg":
            x0, y0, x1, y1 = p
            l = math.hypot(x1 - x0, y1 - y0)
            tx, ty = (x1 - x0) / l, (y1 - y0) / l
            nx, ny = -ty, tx
            s = nx * (x - x0) + ny * (y - y0)
            g = np.hypot(nx * Xu + ny * Yu, nx * Xv + ny * Yv) + 1e-9
            t = tx * (x - x0) + ty * (y - y0)
            gt = np.hypot(tx * Xu + ty * Yu, tx * Xv + ty * Yv) + 1e-9
            ex = box(t + 0.1, gt) * box(l + 0.1 - t, gt)
        else:
            cx, cy, r, a0, a1 = p
            dx, dy = x - cx, y - cy
            rr = np.sqrt(dx * dx + dy * dy) + 1e-6
            s = rr - r
            g = np.hypot(dx / rr * Xu + dy / rr * Yu, dx / rr * Xv + dy / rr * Yv) + 1e-9
            ex = 1.0
            if a1 - a0 < 6.2:
                an = np.arctan2(dy, dx)
                ex = ((an >= a0 - 0.01) & (an <= a1 + 0.01)).astype(np.float32)
        lab.append((cls, np.exp(-((s / g / 4) ** 2) / (2 * 0.75**2)) * np.clip(ex, 0, 1)))
    out = np.zeros((14, H // 4, W // 4), np.float32)
    near = front & (abs(x) < c["W"] / 2 + 5) & (y > -6)
    court = front & (abs(X) <= c["W"] / 2) & (Y >= 0) & (Y <= L)
    for cls, h in lab:
        k = 1 + LINES.index(cls)
        out[k] = np.maximum(out[k], h * near)
    vis = np.where(unk, 0.5, 1.0)
    out[0] = court
    out[10] = x / 25
    out[11] = y / 25
    out[12] = near * (0.35 + 0.65 * vis)
    out[13] = vis
    return out


def cam(w, h, W, H):
    """random re-photographing: zoom window + perspective + roll"""
    base = max(w / W, h / H)
    z = base * math.exp(random.uniform(math.log(0.38), math.log(1.12)))
    cx = w / 2 + random.uniform(-1, 1) * max(0, (w - z * W) / 2 + 0.08 * w)
    cy = h / 2 + random.uniform(-1, 1) * max(0, (h - z * H) / 2 + 0.08 * h)
    a = math.radians(random.gauss(0, 3.5))
    ca, sa = math.cos(a), math.sin(a)
    j = 0.1
    src = []
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        X = sx * z * W / 2 * (1 + random.uniform(-j, j))
        Y = sy * z * H / 2 * (1 + random.uniform(-j, j))
        src.append([cx + ca * X - sa * Y, cy + sa * X + ca * Y])
    return cv2.getPerspectiveTransform(
        np.float32(src), np.float32([[0, 0], [W, 0], [W, H], [0, H]])
    )


def one(W, H):
    rng = np.random.default_rng(random.getrandbits(32))
    if N and random.random() < 0.13:
        im = random.choice(N)
        A = cam(im.shape[1], im.shape[0], W, H)
        x = cv2.warpPerspective(im, A, (W, H), flags=cv2.INTER_AREA, borderValue=(114,) * 3)
        l = np.zeros((14, H // 4, W // 4), np.float32)
        l[13] = 1
    else:
        im, Hm, kind, bx = random.choice(P)
        for _ in range(12):
            A = cam(im.shape[1], im.shape[0], W, H)
            M = A @ Hm
            unk = np.zeros((H // 4, W // 4), np.uint8)
            for b in bx:
                q = cv2.perspectiveTransform(
                    np.float32([[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]]), A
                )[0]
                cv2.fillConvexPoly(unk, (q / 4).astype(np.int32), 1)
            l = label(kind, M, W, H, unk > 0)
            if l[0].mean() > 0.08:
                break
        s = abs(np.linalg.det(A[:2, :2])) ** 0.5
        src = cv2.GaussianBlur(im, (0, 0), 0.45 / s) if s < 0.7 else im
        x = cv2.warpPerspective(src, A, (W, H), flags=cv2.INTER_LINEAR, borderValue=(114,) * 3)
    if random.random() < 0.5:
        x = x[:, ::-1]
        l = l[:, :, ::-1].copy()
        l[10] *= -1
    x = (
        synth.photometric(np.ascontiguousarray(x), rng)
        if random.random() < 0.85
        else np.ascontiguousarray(x)
    )
    if random.random() < 0.3:
        x = cv2.GaussianBlur(x, (0, 0), random.uniform(0.4, 1.2))
    return (
        x,
        np.concatenate([(l[:10] * 255).clip(0, 255), (l[-2:] * 255).clip(0, 255)]).astype(np.uint8),
        np.clip(l[10:12], -9, 9).astype(np.float16),
    )


def batch(n, por):
    W, H = (320, 448) if por else (448, 320)
    return tuple(np.stack(q) for q in zip(*[one(W, H) for _ in range(n)]))
