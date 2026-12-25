"""Drawn basketball courts seen by random cameras, with exact line and floor labels

Every court is one of six real floor plans, painted, lit, and photographed at
random · People and backgrounds are cut from the licensed photos prepare.py packs
"""

import numpy as np
import cv2
import math
import pickle
import random
import string
from courts import C, prims, LINES

cv2.setNumThreads(1)
A = None


def assets(p="assets.pkl"):
    global A
    if A is None:
        A = pickle.load(open(p, "rb"))
    return A


U = random.uniform


def rc(p):
    return random.random() < p


def hsv(h, s, v):
    return np.array(
        cv2.cvtColor(np.uint8([[[h % 180, s, v]]]), cv2.COLOR_HSV2BGR)[0, 0], np.float32
    )


def color():
    return hsv(random.randrange(180), random.randint(90, 255), random.randint(30, 235))


def wood():
    return hsv(random.randint(8, 21), random.randint(45, 190), random.randint(110, 245))


def camera(c, W, H):
    """full-court frame: x right (centre 0), y from baseline, z up. returns P (3x4) image px"""
    k = random.random()
    L = c["L"]
    tx, ty = U(-22, 22), U(0, L / 2 + 6)
    if k < 0.38:  # stands
        a = U(0, 2 * math.pi)
        d = U(25, 130)
        pos = np.array([tx + d * math.cos(a), ty + d * math.sin(a), U(9, 55) * (0.5 + d / 130)])
        span = U(22, 115)
    elif k < 0.62:  # courtside or bleachers
        side = random.choice([0, 1, 2])
        h = U(2.5, 14)
        pos = (
            np.array([random.choice([-1, 1]) * U(27, 45), U(-6, L / 2 + 20), h])
            if side < 2
            else np.array([U(-30, 30), -U(3, 28), h])
        )
        span = U(14, 70)
    elif k < 0.85:  # on or near the floor, phone height
        pos = np.array([U(-30, 30), U(-8, L / 2 + 20), U(3.5, 8.5)])
        span = U(14, 60)
    else:  # gym balcony
        pos = np.array([U(-50, 50), U(-30, L * 0.8), U(12, 30)])
        span = U(20, 90)
    f = np.array([tx, ty, U(-1, 5)]) - pos
    D = np.linalg.norm(f)
    if D < 9:
        return None
    f /= D
    r = np.cross(f, [0, 0, 1])
    if np.linalg.norm(r) < 0.2:
        return None
    r /= np.linalg.norm(r)
    d = np.cross(f, r)
    roll = np.random.normal(0, 2.5) if rc(0.85) else U(-12, 12)
    q = math.radians(roll)
    r, d = r * math.cos(q) + d * math.sin(q), d * math.cos(q) - r * math.sin(q)
    fov = min(math.radians(98), max(math.radians(10), 2 * math.atan(span / 2 / D)))
    F = max(W, H) / 2 / math.tan(fov / 2)
    K = np.array(
        [
            [F, 0, W / 2 + U(-0.1, 0.1) * W],
            [0, F * U(0.97, 1.03), H / 2 + U(-0.15, 0.15) * H],
            [0, 0, 1],
        ]
    )
    R = np.stack([r, d, f])
    return K @ np.hstack([R, -R @ pos[:, None]]), pos


def noise(h, w, scale, rng):
    g = rng.random((max(2, int(h / scale) + 2), max(2, int(w / scale) + 2)), np.float32)
    return cv2.resize(g, (w, h), interpolation=cv2.INTER_CUBIC)


def logo(sz=256):
    a = assets()
    im = np.zeros((sz, sz, 4), np.float32)
    k = random.random()
    if k < 0.4:
        p = random.choice(a["bg"])
        y = random.randrange(max(1, p.shape[0] - 120))
        x = random.randrange(max(1, p.shape[1] - 120))
        im[..., :3] = cv2.resize(p[y : y + 120, x : x + 120], (sz, sz))
        m = np.zeros((sz, sz), np.uint8)
        if rc(0.5):
            cv2.circle(m, (sz // 2, sz // 2), sz // 2 - 6, 255, -1)
        else:
            n = random.randint(3, 9)
            ang = np.sort(np.random.rand(n)) * 2 * np.pi
            r = np.random.uniform(0.5, 1, n) * sz / 2
            cv2.fillPoly(
                m,
                [
                    np.stack([sz / 2 + r * np.cos(ang), sz / 2 + r * np.sin(ang)], 1).astype(
                        np.int32
                    )
                ],
                255,
            )
        im[..., 3] = m / 255
    else:
        t = "".join(random.choices(string.ascii_uppercase, k=random.randint(2, 9)))
        m = np.zeros((sz, sz), np.uint8)
        fnt = random.choice([0, 2, 3, 4, 7])
        th = random.randint(3, 16)
        s = 1.0
        (tw, hh), _ = cv2.getTextSize(t, fnt, 1, th)
        s = (sz - 20) / tw
        th = max(2, int(th * min(1, s)))
        (tw, hh), _ = cv2.getTextSize(t, fnt, s, th)
        cv2.putText(m, t, ((sz - tw) // 2, (sz + hh) // 2), fnt, s, 255, th, cv2.LINE_AA)
        im[..., 3] = m / 255
        im[..., :3] = color() if rc(0.7) else (random.choice([20, 240]),) * 3
        if rc(0.4):
            m2 = cv2.dilate(m, np.ones((7, 7))) / 255.0
            col = color()
            im[..., :3] = im[..., :3] * im[..., 3:] + col * (1 - im[..., 3:])
            im[..., 3] = m2
    return im


def sample(W, H, want=0.1):
    a = assets()
    rng = np.random.default_rng(random.getrandbits(32))
    kind = random.choices(
        ["nba", "ncaa", "ncaa08", "hs", "fiba", "fiba04"], [30, 10, 14, 24, 13, 9]
    )[0]
    c = dict(C[kind])
    if rc(0.25):
        c["R"] *= U(0.96, 1.04)
        c["cx"] = min(c["R"], c["cx"] * U(0.97, 1.03))
        c["cr"] *= U(0.95, 1.05)
    for _ in range(40):
        cam = camera(c, W, H)
        if cam is None:
            continue
        P, pos = cam
        Hm = P[:, [0, 1, 3]]
        Hi = np.linalg.inv(Hm)
        Hi /= np.linalg.norm(Hi)
        gy, gx = np.mgrid[0:H:8, 0:W:8].astype(np.float32)
        q = Hi @ np.stack([gx.ravel() + 4, gy.ravel() + 4, np.ones(gx.size)])
        s0 = np.sign(
            (Hm @ np.array([0, 20, 1]))[2] * 1.0
        )  # plane points in front have positive depth
        X, Y = q[0] / q[2], q[1] / q[2]
        dep = Hm[2, 0] * X + Hm[2, 1] * Y + Hm[2, 2]
        ok = (dep > 0) & (abs(X) < c["W"] / 2) & (Y > 0) & (Y < c["L"])
        if ok.mean() > want:
            break
    else:
        return None
    u, v = np.meshgrid(np.arange(W, dtype=np.float32) + 0.5, np.arange(H, dtype=np.float32) + 0.5)
    q = [(Hi[i, 0] * u + Hi[i, 1] * v + Hi[i, 2]).astype(np.float32) for i in range(3)]
    z = q[2]
    z = np.where(abs(z) < 1e-9, 1e-9, z)
    X = q[0] / z
    Y = q[1] / z
    dep = Hm[2, 0] * X + Hm[2, 1] * Y + Hm[2, 2]
    front = dep > 0
    X = np.clip(X, -400, 400)
    Y = np.clip(Y, -400, 400)
    Xu = (Hi[0, 0] - X * Hi[2, 0]) / z
    Xv = (Hi[0, 1] - X * Hi[2, 1]) / z
    Yu = (Hi[1, 0] - Y * Hi[2, 0]) / z
    Yv = (Hi[1, 1] - Y * Hi[2, 1]) / z
    L = c["L"]
    far = Y > L / 2
    x = np.where(far, -X, X)
    y = np.where(far, L - Y, Y)  # folded half frame
    # gradient magnitudes are unaffected by the fold sign
    foot = np.sqrt(np.maximum(1e-12, (Xu**2 + Xv**2 + Yu**2 + Yv**2) / 2))

    def lin(nx, ny, d):  # signed distance n.p-d and its image gradient
        s = nx * x + ny * y - d
        sg = np.where(far, -1.0, 1.0)
        g = np.hypot((nx * Xu + ny * Yu), (nx * Xv + ny * Yv))
        return s, g + 1e-9

    box = lambda s, g: np.clip(s / g + 0.5, 0, 1)
    ink = np.zeros((H, W), np.float32)
    lab = []
    lw = 2 / 12 * U(0.85, 1.3) / 2
    cov = {}
    for cls, k, p in prims(c):
        if k == "seg":
            x0, y0, x1, y1 = p
            l = math.hypot(x1 - x0, y1 - y0)
            tx, ty = (x1 - x0) / l, (y1 - y0) / l
            nx, ny = -ty, tx
            s, g = lin(nx, ny, nx * x0 + ny * y0)
            t, gt = lin(tx, ty, tx * x0 + ty * y0)
            ex = box(t + lw, gt) * box(l + lw - t, gt)
        else:
            cx, cy, r, a0, a1 = p
            dx, dy = x - cx, y - cy
            rr = np.sqrt(dx * dx + dy * dy) + 1e-6
            s = rr - r
            nx, ny = dx / rr, dy / rr
            g = np.hypot(nx * Xu + ny * Yu, nx * Xv + ny * Yv) + 1e-9
            if a1 - a0 > 6.2:
                ex = 1.0
            else:
                an = np.arctan2(dy, dx)
                ex = ((an >= a0 - 0.01) & (an <= a1 + 0.01)).astype(np.float32)
        cv = (box(s + lw, g) - box(s - lw, g)) * ex
        cov[cls] = np.maximum(cov.get(cls, 0), cv)
        q4 = (slice(2, None, 4), slice(2, None, 4))
        e4 = ex[q4] if isinstance(ex, np.ndarray) else 1.0
        lab.append((cls, np.exp(-((s[q4] / g[q4] / 4) ** 2) / (2 * 0.75**2)) * np.clip(e4, 0, 1)))
    ay = U(2, 14)
    ax = U(2, 14)
    inplane = front & (abs(X) < c["W"] / 2 + ax) & (Y > -ay) & (Y < L + ay)
    court = front & (abs(X) <= c["W"] / 2) & (Y >= 0) & (Y <= L)
    # --- floor paint
    typ = random.choices(["wood", "paint", "asphalt"], [72, 14, 14])[0]
    base = (
        wood()
        if typ == "wood"
        else (
            color()
            if typ == "paint"
            else hsv(random.randrange(180), random.randint(0, 40), random.randint(60, 190))
        )
    )
    fl = np.empty((H, W, 3), np.float32)
    fl[:] = base
    if typ == "wood" and rc(0.85):
        pw = U(0.19, 0.4) * random.choice([1, 1, 2])
        amp = U(4, 26)
        PX, PY = (x, Y) if rc(0.8) else (Y, x)
        i = np.floor(PX / pw)
        off = (i * 0.7548) % 1
        j = np.floor(PY / U(3, 8) + off * 9)
        hsh = np.sin(i * 12.9898 + j * 78.233) * 43758.5453
        hsh = hsh - np.floor(hsh)
        fl += ((hsh - 0.5) * amp * 2 * np.clip(1.3 - foot / pw, 0, 1))[..., None]
    tex = noise(256, 256, random.choice([8, 20, 50]), rng)
    s = U(1, 6)
    fl *= (
        1
        + U(0.0, 0.22) * (cv2.remap(tex, (X * s) % 255, (Y * s) % 255, cv2.INTER_LINEAR) - 0.5) * 2
    )[..., None]
    white = np.array([U(215, 255)] * 3, np.float32)
    lc = white if rc(0.62) else np.array([U(5, 45)] * 3, np.float32) if rc(0.6) else color()

    def paint(m, col, o=1.0):
        nonlocal fl
        m = np.clip(m, 0, 1)[..., None] * o
        fl = fl * (1 - m) + col * m

    team = color()
    team2 = color() if rc(0.4) else team
    op = 1.0 if typ != "wood" or rc(0.75) else U(0.3, 0.7)
    sm = lambda s: np.clip(s / foot + 0.5, 0, 1)
    half = c["laneB"] / 2 + (c["lane"] - c["laneB"]) / 2 * np.clip(y / c["ft"], 0, 1)
    if rc(0.1):
        paint(sm(c["R"] - np.hypot(x, y - c["by"])), team2, op)
    if rc(0.62):
        paint(sm(half - abs(x)) * sm(c["ft"] - y) * sm(y), team, op)
    if rc(0.3):
        paint(
            sm(c["cr"] - np.hypot(x, y - c["ft"])) * (sm(y - c["ft"]) if rc(0.7) else 1), team2, op
        )
    if rc(0.35):
        paint(sm(c["cr"] - np.hypot(x, y - L / 2)), team, op)
    outs = np.maximum(np.maximum(abs(X) - c["W"] / 2, -Y), Y - L)
    if rc(0.5):
        paint(
            sm(outs) * sm(U(2, 14) - outs) if rc(0.6) else sm(outs), team if rc(0.6) else team2, 1.0
        )

    # logos/text
    def decal(cx, cy, szx, szy, ang, folded=True):
        im = logo()
        XX, YY = (x, y) if folded else (X, Y)
        ca, sa = math.cos(ang), math.sin(ang)
        dx, dy = XX - cx, YY - cy
        uu = (dx * ca + dy * sa) / szx + 0.5
        vv = (-dx * sa + dy * ca) / szy + 0.5
        m = (uu > 0) & (uu < 1) & (vv > 0) & (vv < 1) & front
        if m.sum() < 30:
            return
        lod = float(np.median(foot[m])) * 256 / max(szx, szy)
        if lod > 1.5:
            im = cv2.GaussianBlur(im, (0, 0), min(20, lod * 0.5))
        d = cv2.remap(
            im,
            (uu * 256).astype(np.float32),
            (vv * 256).astype(np.float32),
            cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=0,
        )
        paint(d[..., 3] * m, d[..., :3], op)

    if rc(0.6):
        s = U(10, 34)
        decal(0, L / 2, s, s * U(0.5, 1), random.choice([0, math.pi / 2, -math.pi / 2]), False)
    for sgn in (-1, 1):
        if rc(0.35):
            decal(
                sgn * U(9, 22),
                U(24, 40),
                U(5, 13),
                U(3, 8),
                random.choice([0, math.pi, math.pi / 2, -math.pi / 2]),
            )
    if rc(0.4):
        decal(0, -U(2.5, 5), U(18, 44), U(3, 7), random.choice([0, math.pi]))
    if rc(0.35):
        decal(
            random.choice([-1, 1]) * (c["W"] / 2 + U(2.5, 4.5)),
            U(20, 60),
            U(16, 40),
            U(3, 6),
            math.pi / 2 * random.choice([-1, 1]),
            False,
        )
    # other sports' lines under the basketball lines
    if rc(0.42):
        for _ in range(random.randint(1, 3)):
            oc = color() if rc(0.75) else white
            w = U(12, 40) / 2
            h = U(18, 64) / 2
            cy = random.choice([L / 2, L / 2, U(10, L - 10)])
            cx = random.choice([0, 0, U(-15, 15)])
            lwo = lw * U(0.6, 1.3)
            XX, YY = abs(X - cx), abs(Y - cy)
            gX = np.hypot(Xu, Xv) + 1e-9
            gY = np.hypot(Yu, Yv) + 1e-9
            m = (box(XX - w + lwo, gX) - box(XX - w - lwo, gX)) * (YY < h) + (
                box(YY - h + lwo, gY) - box(YY - h - lwo, gY)
            ) * (XX < w)
            if rc(0.5):
                h2 = h * U(0.15, 0.7)
                m = m + (box(YY - h2 + lwo, gY) - box(YY - h2 - lwo, gY)) * (XX < w)
            paint(m, oc, U(0.6, 1))
        if rc(0.25):
            r = random.choice([19.75, 20.75, 22.1, U(17, 25)])
            s = np.hypot(x, y - c["by"]) - r
            g = foot
            paint((box(s + lw, g) - box(s - lw, g)) * (y > c["by"]), color(), U(0.4, 1))
        if rc(0.2):
            s = abs(x) - (8 if c["lane"] < 14 else 6)
            g = np.hypot(Xu, Xv) + 1e-9
            paint(
                (box(s + lw, g) - box(s - lw, g)) * (y < c["ft"]) * (y > 0),
                random.choice([white, color()]),
                U(0.4, 1),
            )
    lineop = U(0.75, 1.0) if rc(0.8) else U(0.35, 0.75)
    col3 = lc if rc(0.75) else color()
    skip = set()
    if rc(0.12):
        skip.add("ftcircle")
    if rc(0.1):
        skip.add("center")
    if c["ra"] and rc(0.4):
        skip.add("restricted")
    if rc(0.06):
        skip.add("three")
    dash = rc(0.35)
    for cls in LINES:
        if cls in skip or cls not in cov:
            continue
        m = cov[cls]
        if cls == "ftcircle" and dash:
            an = np.arctan2(y - c["ft"], x)
            m = m * np.where(y < c["ft"], (np.floor(an * 8) % 2 == 0), 1)
        paint(m, col3 if cls in ("three", "restricted") else lc, lineop)
    if rc(0.5):  # lane blocks
        s = abs(x) - c["laneB"] / 2
        g = foot
        m = (s > 0) & (s < 0.7)
        mk = np.zeros_like(x)
        for yy in (7, 8, 11, 14.3, 17.6):
            mk = np.maximum(mk, ((abs(y - yy) < (0.5 if yy == 7 else 0.1)) & m).astype(np.float32))
        if foot.min() < 0.4:
            paint(cv2.GaussianBlur(mk, (3, 3), 0), lc, lineop)
    # --- light on the floor
    sh = (
        1
        + U(0, 0.35)
        * (cv2.resize(rng.random((3, 4), np.float32), (W, H), interpolation=cv2.INTER_CUBIC) - 0.5)
        * 2
    )
    fl *= sh[..., None]
    bgp = random.choice(a["crowd"] if rc(0.55) else a["bg"])
    s = max(W / bgp.shape[1], H / bgp.shape[0]) * U(1, 1.8)
    b = cv2.resize(
        bgp, None, fx=s, fy=s, interpolation=cv2.INTER_LINEAR if s > 1 else cv2.INTER_AREA
    )
    yy = random.randint(0, b.shape[0] - H)
    xx = random.randint(0, b.shape[1] - W)
    bg = b[yy : yy + H, xx : xx + W].astype(np.float32) * U(0.35, 1.1)
    if rc(0.45) and typ != "asphalt":  # glossy reflection
        rf = cv2.GaussianBlur(bg[::-1], (0, 0), sigmaX=U(1, 5), sigmaY=U(6, 25))
        k = U(0.05, 0.35)
        fl = fl * (1 - k * 0.6) + rf * k
        if rc(0.6):
            g = np.zeros((H // 4, W // 4), np.float32)
            for _ in range(random.randint(1, 9)):
                cv2.ellipse(
                    g,
                    (random.randrange(W // 4), random.randrange(H // 4)),
                    (random.randint(1, 7), random.randint(3, 24)),
                    0,
                    0,
                    360,
                    1,
                    -1,
                )
            fl += cv2.resize(cv2.GaussianBlur(g, (0, 0), U(1.5, 5)), (W, H))[..., None] * U(30, 150)
    if rc(0.18):  # shadows
        n = (noise(H, W, U(30, 120), rng) > 0.55).astype(np.float32)
        fl *= (1 - cv2.GaussianBlur(n, (0, 0), U(1, 4)) * U(0.2, 0.6))[..., None]
    ground = inplane
    if rc(0.3):
        ground = front & (dep < U(150, 500))
    img = np.where(ground[..., None], fl, bg)
    if rc(0.5):  # wall right behind the floor edge
        edge = ~ground & front
        img = np.where(edge[..., None], bg * 0.5 + color() * 0.5 * U(0.3, 1), img)
    vis = ground.copy()

    # --- 3D things
    def pj(p):
        q = P @ np.array([*p, 1.0])
        return (q[:2] / q[2], q[2])

    things = []
    for side in (0, 1):
        if rc(0.88):
            yb = 4.0 if side == 0 else L - 4.0
            ys = 1 if side == 0 else -1
            things.append((pj((0, yb, 10))[1], "hoop", yb, ys))
    n = random.choice([0, 2, 4, 6, 8, 10, 10, 12, 14, 18])
    team_c = [color(), color(), np.array([235.0] * 3)]
    for _ in range(n):
        if rc(0.75):
            px, py = U(-24, 24), U(0, L * 0.62)
        else:
            px, py = random.choice([-1, 1]) * U(26, 38), U(-4, L)
        things.append((pj((px, py, 0))[1], "man", px, py))
    if rc(0.3):  # nearby observers
        d = np.array([pos[0], pos[1]])
        t = np.array([0, 25.0]) - d
        t /= np.linalg.norm(t) + 1e-6
        for _ in range(random.randint(1, 4)):
            e = d + t * U(4, 14) + np.random.normal(0, 4, 2)
            things.append((pj((*e, 0))[1], "man", *e))
    for dz, k, *p in sorted(things, key=lambda t: -t[0]):
        if dz < 1.5:
            continue
        if k == "hoop":
            yb, ys = p
            pts = [pj((sx * 3, yb, zz)) for sx, zz in ((-1, 9.5), (1, 9.5), (1, 13), (-1, 13))]
            if min(q[1] for q in pts) < 1:
                continue
            pg = np.array([q[0] for q in pts])
            if abs(pg).max() > 4000:
                continue
            unit = np.linalg.norm(pj((0, yb, 11))[0] - pj((0, yb, 10))[0])
            m = np.zeros((H, W), np.uint8)
            cv2.fillPoly(m, [(pg * 8).astype(np.int32)], 255, cv2.LINE_AA, 3)
            gl = rc(0.6)
            o = U(0.15, 0.5) if gl else 1.0
            mf = (m / 255.0)[..., None] * o
            img = img * (1 - mf) + np.array([U(180, 250)] * 3) * mf
            if not gl:
                vis &= m < 128
            th = max(1, int(unit * 0.17))
            cc = tuple(map(float, color() if rc(0.5) else (240, 240, 240)))
            cv2.polylines(img, [(pg * 8).astype(np.int32)], True, cc, th, cv2.LINE_AA, 3)
            if rc(0.9):
                back = pj((U(-1, 1) * 0, yb - ys * U(2, 9), 0))
                mid = pj((0, yb - ys * U(1, 6), 11))
                q = pj((0, yb, 11))
                pc = tuple(map(float, color()))
                if back[1] > 1 and mid[1] > 1 and max(abs(back[0]).max(), abs(mid[0]).max()) < 4000:
                    for A1, B1 in ((back[0], mid[0]), (mid[0], q[0])):
                        tt = max(1, min(60, int(unit * U(0.3, 1.1))))
                        m = np.zeros((H, W), np.uint8)
                        cv2.line(m, tuple(map(int, A1)), tuple(map(int, B1)), 255, tt, cv2.LINE_AA)
                        img = (
                            img * (1 - (m / 255.0)[..., None])
                            + np.array(pc) * (m / 255.0)[..., None]
                        )
                        vis &= m < 128
            rim = [
                pj((0.75 * math.cos(t), yb + ys * (1.25 + 0.75 * math.sin(t)), 10))
                for t in np.linspace(0, 2 * np.pi, 20)
            ]
            if min(r[1] for r in rim) > 1:
                cv2.polylines(
                    img,
                    [(np.array([r[0] for r in rim]) * 8).astype(np.int32)],
                    True,
                    (U(0, 60), U(50, 110), U(190, 255)),
                    max(1, int(unit * 0.08)),
                    cv2.LINE_AA,
                    3,
                )
            continue
        px, py = p
        f0, _ = pj((px, py, U(0, 0.6) if rc(0.8) else U(0.5, 2.5)))
        h0, d2 = pj((px, py, U(5.3, 7)))
        if d2 < 1:
            continue
        hh = np.linalg.norm(f0 - h0)
        if hh < 6 or hh > H * 3.5:
            continue
        cu = random.choice(a["cuts"])
        if rc(0.5):
            cu = cu[:, ::-1]
        s = hh / 300
        w0 = max(3, int(cu.shape[1] * s))
        h1 = max(4, int(300 * s))
        x0 = int(f0[0] - w0 / 2)
        y0 = int(f0[1] - h1)
        X0, Y0, X1, Y1 = max(0, x0), max(0, y0), min(W, x0 + w0), min(H, y0 + h1)
        if X1 - X0 < 2 or Y1 - Y0 < 3:
            continue
        # only sample the visible part
        sx = cu.shape[1] / w0
        M_ = np.float32(
            [
                [sx, 0, (X0 - x0) * sx + 0.5 * sx - 0.5],
                [0, 300 / h1, (Y0 - y0) * 300 / h1 + 0.5 * 300 / h1 - 0.5],
            ]
        )
        src = cu if s > 0.5 else cv2.GaussianBlur(cu, (0, 0), min(8, 0.45 / s))
        cc = cv2.warpAffine(
            src,
            M_,
            (X1 - X0, Y1 - Y0),
            flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=0,
        ).astype(np.float32)
        al = cc[..., 3:] / 255.0
        col = cc[..., :3]
        if rc(0.6):  # jersey-like tint on the torso
            tc = random.choice(team_c)
            yy = (np.arange(Y0, Y1) - y0) / h1
            t = ((yy > 0.17) & (yy < 0.62)).astype(np.float32)[:, None, None]
            g = col.mean(2, keepdims=True) / 140
            col = col * (1 - t * 0.8) + np.clip(tc * g, 0, 255) * t * 0.8
        if rc(0.6):  # contact shadow / reflection
            ys_ = min(H - 1, max(0, int(f0[1])))
            cv2.ellipse(
                img,
                (int(f0[0]), ys_),
                (max(1, int(w0 * 0.45)), max(1, int(hh * 0.03))),
                0,
                0,
                360,
                tuple(float(q) for q in img[ys_, min(W - 1, max(0, int(f0[0])))] * 0.6),
                -1,
                cv2.LINE_AA,
            )
        img[Y0:Y1, X0:X1] = img[Y0:Y1, X0:X1] * (1 - al) + col * al
        vis[Y0:Y1, X0:X1] &= al[..., 0] < 0.5
    if rc(0.2):  # dark foreground row of heads
        for _ in range(random.randint(1, 7)):
            r = U(0.03, 0.12) * W
            cv2.circle(
                img,
                (random.randrange(W), int(H + r * U(-0.6, 0.7))),
                int(r),
                tuple(float(U(5, 50)) for _ in range(3)),
                -1,
                cv2.LINE_AA,
            )
    img = degrade(img, rng)
    return img, label(lab, x, y, ground, court, vis, c, front & (foot < 2.2), H, W), kind, Hm


def label(lab, x, y, ground, court, vis, c, front, H, W):
    h4, w4 = H // 4, W // 4
    out = np.zeros((1 + len(LINES) + 4, h4, w4), np.float32)
    ar = lambda m: cv2.resize(m.astype(np.float32), (w4, h4), interpolation=cv2.INTER_AREA)
    out[0] = ar(court & vis)
    near = front & (abs(x) < c["W"] / 2 + 5) & (y > -6)
    near4 = near[2::4, 2::4][:h4, :w4]
    for cls, hm in lab:
        k = 1 + LINES.index(cls)
        out[k] = np.maximum(out[k], hm[:h4, :w4] * near4)
    out[-4] = x[2::4, 2::4] / 25
    out[-3] = y[2::4, 2::4] / 25
    out[-2] = (near * (0.35 + 0.65 * vis))[2::4, 2::4]
    out[-1] = ar(vis)
    return out


def degrade(img, rng):
    H, W = img.shape[:2]
    if rc(0.35):
        img = cv2.GaussianBlur(img, (0, 0), U(0.4, 1.4))
    if rc(0.12):
        k = random.randint(3, 9)
        ker = np.zeros((k, k), np.float32)
        ker[k // 2] = 1 / k
        img = cv2.filter2D(
            img,
            -1,
            cv2.warpAffine(
                ker, cv2.getRotationMatrix2D((k / 2 - 0.5, k / 2 - 0.5), U(0, 180), 1), (k, k)
            ),
        )
    img = photometric(np.clip(img, 0, 255), rng)
    if rc(0.6):
        img = cv2.imdecode(cv2.imencode(".jpg", img, [1, random.randint(30, 95)])[1], 1)
    return img


def photometric(img, rng):
    img = img.astype(np.float32) / 255
    img = (
        np.clip(img, 0, 1) ** U(0.6, 1.7)
        * np.array([U(0.8, 1.2) for _ in range(3)], np.float32)
        * U(0.55, 1.3)
    )
    if rc(0.08):
        img = np.repeat(img.mean(2, keepdims=True), 3, 2)
    elif rc(0.5):
        g = img.mean(2, keepdims=True)
        img = g + (img - g) * U(0.4, 1.5)
    img = (img - 0.5) * U(0.75, 1.3) + 0.5
    if rc(0.5):
        img = img + rng.normal(0, U(0.005, 0.05), img.shape).astype(np.float32)
    return np.clip(img * 255, 0, 255).astype(np.uint8)
